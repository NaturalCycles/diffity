import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  MAX_DECISION_KEYS,
  MAX_DECISION_KEY_LENGTH,
  MAX_DECISION_KEYS_PER_REQUEST,
} from '../shared/api/index.js'
import type { DecisionsUpdate, RepoInfoResponse } from '../shared/api/index.js'
import { MIGRATIONS, migrate, openPglite, schemaVersion } from './db.js'
import { login, makeFixture, removeDir, startFakeGitHub, startTestServer } from './test/helpers.js'
import type { FakeGitHub, Fixture, TestServer } from './test/helpers.js'

let fixture: Fixture
let github: FakeGitHub
let server: TestServer
let pulls: Record<number, { title: string; baseSha: string; headSha: string }>
let alice: Person
let bob: Person
let carol: Person
/** Alice's sessions of one pull request, at its first and its second head. */
let older: string
let newer: string

interface Person {
  id: string
  cookie: string
}

beforeAll(async () => {
  fixture = makeFixture()
  pulls = { 1: { title: 'Change line ten', baseSha: fixture.mainTip, headSha: fixture.head1 } }
  github = await startFakeGitHub([
    {
      owner: 'acme',
      name: 'widgets',
      private: true,
      tokens: ['alice-token', 'bob-token'],
      pulls,
    },
  ])
  server = await startTestServer(fixture.root, github.url, { remoteUrl: fixture.remoteUrl })
  alice = await person('alice')
  bob = await person('bob')
  carol = await person('carol')
  older = await createSession()
  pulls[1].headSha = fixture.head2
  fixture.pushPull(fixture.head2)
  newer = await createSession()
})

beforeEach(async () => {
  await server.db.query('DELETE FROM flow_decisions')
})

afterAll(async () => {
  await server.close()
  await github.close()
  removeDir(fixture.root)
})

describe('the decisions of a session', () => {
  it('should answer null before the first decision, and keep an emptied row after the last is taken back', async () => {
    expect(await decided(alice, older)).toBeNull()
    expect(await change(alice, older, { add: ['finding:a', 'step:b'] })).toEqual([
      'finding:a',
      'step:b',
    ])
    expect(await change(alice, older, { remove: ['finding:a', 'step:b', 'never'] })).toEqual([])
    expect(await decided(alice, older)).toEqual([])
  })

  it('should keep the decisions of the owner and of a guest apart', async () => {
    await change(alice, older, { add: ['finding:a'] })
    expect(await decided(bob, older)).toBeNull()

    expect(await change(bob, older, { add: ['finding:b'] })).toEqual(['finding:b'])

    expect(await decided(bob, older)).toEqual(['finding:b'])
    expect(await decided(alice, older)).toEqual(['finding:a'])
  })

  it('should answer 404 to a user who may not open the session, and 401 to a visitor', async () => {
    for (const init of [{}, patch({ add: ['finding:a'] })]) {
      expect((await request(carol.cookie, older, init)).status).toBe(404)
      expect((await request('', older, init)).status).toBe(401)
    }
    expect(await server.db.query('SELECT 1 FROM flow_decisions')).toEqual([])
  })

  it('should start as those of the newest earlier session of the pull request, and then go their own way', async () => {
    const res = await fetch(`${server.base}/s/${newer}/api/info`, {
      headers: { cookie: alice.cookie },
    })
    expect(((await res.json()) as RepoInfoResponse).earlierSessions).toEqual([older])
    await change(alice, older, { add: ['finding:a'] })

    expect(await decided(alice, newer)).toEqual(['finding:a'])

    await change(alice, older, { add: ['finding:late'] })
    expect(await decided(alice, newer)).toEqual(['finding:a'])
  })

  it('should start from the earlier session too when a change comes before the first read', async () => {
    await change(alice, older, { add: ['finding:a'] })
    expect(await change(alice, newer, { add: ['finding:b'] })).toEqual(['finding:a', 'finding:b'])
  })

  it('should not give a guest the decisions of the owner’s earlier session', async () => {
    await change(alice, older, { add: ['finding:a'] })
    expect(await decided(bob, newer)).toBeNull()
  })

  it('should keep every key of changes made at the same time', async () => {
    const keys = Array.from({ length: 20 }, (_, index) => `finding:${index}`)
    await Promise.all(keys.map(key => change(alice, older, { add: [key] })))
    expect((await decided(alice, older))?.toSorted()).toEqual(keys.toSorted())

    await Promise.all(keys.slice(5).map(key => change(alice, older, { remove: [key] })))
    expect((await decided(alice, older))?.toSorted()).toEqual(keys.slice(0, 5).toSorted())
  })

  it.each([
    [{ add: 'finding:a' }, 'add must be an array'],
    [{ add: [''] }, 'add[0] must be a non-empty string'],
    [{ remove: [7] }, 'remove[0] must be a non-empty string'],
    [
      { add: ['x'.repeat(MAX_DECISION_KEY_LENGTH + 1)] },
      `add[0] must be at most ${MAX_DECISION_KEY_LENGTH} characters`,
    ],
    [
      { add: many('a', MAX_DECISION_KEYS_PER_REQUEST), remove: ['b'] },
      `add and remove must name at most ${MAX_DECISION_KEYS_PER_REQUEST} keys together`,
    ],
  ])('should refuse a malformed or oversized change with 400 (%#)', async (body, error) => {
    const res = await request(alice.cookie, older, patch(body))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error })
    expect(await decided(alice, older)).toBeNull()
  })

  it('should refuse a change past the most decisions a session keeps, and leave the stored ones', async () => {
    for (let start = 0; start < MAX_DECISION_KEYS; start += MAX_DECISION_KEYS_PER_REQUEST) {
      await change(alice, older, { add: many(`${start}-`, MAX_DECISION_KEYS_PER_REQUEST) })
    }
    const res = await request(alice.cookie, older, patch({ add: ['one too many'] }))
    expect(res.status).toBe(400)
    const stored = await decided(alice, older)
    expect(stored).toHaveLength(MAX_DECISION_KEYS)
    expect(stored).not.toContain('one too many')
  })

  it('should be deleted with their session and with their user', async () => {
    const pullHead = pulls[1].headSha
    pulls[1].headSha = fixture.orphan
    fixture.pushPull(fixture.orphan)
    const session = await createSession()
    pulls[1].headSha = pullHead
    fixture.pushPull(pullHead)
    const dave = await person('dave', 'bob-token')
    for (const who of [alice, bob, dave]) {
      await change(who, session, { add: ['finding:a'] })
    }

    await server.db.query('DELETE FROM users WHERE id = $1', [dave.id])
    expect(await server.db.query('SELECT 1 FROM flow_decisions')).toHaveLength(2)

    await server.service.reviews.deleteSession(alice.id, session)
    expect(await server.db.query('SELECT 1 FROM flow_decisions')).toEqual([])
  })
})

describe('the decisions migration', () => {
  it('should apply to a database that has users and sessions already', async () => {
    const db = await openPglite()
    try {
      await migrate(
        db,
        MIGRATIONS.filter(migration => migration.version < 17),
      )
      expect(await schemaVersion(db)).toBe(16)
      await db.exec(`
        INSERT INTO users (id, email, name, created_at) VALUES ('u', 'u@example.com', 'U', 'now');
        INSERT INTO repos (owner, name) VALUES ('acme', 'widgets');
        INSERT INTO sessions (id, user_id, repo_id, kind, base_sha, head_sha, created_at)
          SELECT 's', 'u', id, 'shas', 'a', 'b', 'now' FROM repos;
      `)

      await migrate(db)

      await db.query("INSERT INTO flow_decisions VALUES ('u', 's', '[]', 'now')")
      expect(await db.query('SELECT id FROM sessions')).toEqual([{ id: 's' }])
      await expect(
        db.query("INSERT INTO flow_decisions VALUES ('u', 's', '[]', 'now')"),
      ).rejects.toThrow(/flow_decisions_pkey/)
    } finally {
      await db.close()
    }
  })
})

async function decided(who: Person, session: string): Promise<string[] | null> {
  const res = await request(who.cookie, session)
  expect(res.status).toBe(200)
  return ((await res.json()) as { decided: string[] | null }).decided
}

async function change(who: Person, session: string, update: DecisionsUpdate): Promise<string[]> {
  const res = await request(who.cookie, session, patch(update))
  expect(res.status).toBe(200)
  return ((await res.json()) as { decided: string[] }).decided
}

function patch(body: unknown): RequestInit {
  return { method: 'PATCH', body: JSON.stringify(body) }
}

async function request(cookie: string, session: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${server.base}/s/${session}/api/decisions`, {
    ...init,
    headers: { cookie, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
  })
}

async function person(name: string, token = `${name}-token`): Promise<Person> {
  const cookie = await login(server.base, `${name}@example.com`)
  const { id } = await server.users.findOrCreate(`${name}@example.com`)
  await server.users.setGitHubToken(id, token, `${name}-gh`)
  return { id, cookie }
}

/** Alice's session at the pull request's current head. */
async function createSession(): Promise<string> {
  const { session } = await server.service.createSession(alice.id, { repo: 'acme/widgets', pr: 1 })
  return session.id
}

function many(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${index}`)
}
