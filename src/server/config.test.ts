import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ConfigError, isAllowedEmail, loadConfig } from './config.js'
import { decrypt, encrypt, randomToken, safeEqual, sha256 } from './crypto.js'

const key = randomBytes(32).toString('base64')
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs1',
  format: 'pem',
})
const app = {
  DIFFITY_DATA_DIR: '/d',
  DIFFITY_GITHUB_APP_CLIENT_ID: 'Iv1.x',
  DIFFITY_GITHUB_APP_CLIENT_SECRET: 's',
}

describe('loadConfig', () => {
  it('fills in the localhost defaults', () => {
    const config = loadConfig({ DIFFITY_DATA_DIR: '/data' })
    expect(config.publicUrl.href).toBe('http://localhost:5390/')
    expect(config.port).toBe(5390)
    expect(config.bindHost).toBe('127.0.0.1')
    expect(config.dataDir).toBe('/data')
    expect(config.allowedDomain).toBe('naturalcycles.com')
    expect(config.allowedEmails).toEqual([])
    expect(config.devLogin).toBe(false)
    expect(config.devGitHubToken).toBeNull()
    expect(config.githubApiUrl).toBe('https://api.github.com')
    expect(config.githubUrl).toBe('https://github.com')
    expect(config.githubApp).toBeNull()
    expect(config.databaseUrl).toBeNull()
    expect(config.pgCa).toBeNull()
    expect(config.iapAudience).toBeNull()
    expect(config.trustProxy).toBe(false)
    expect(config.secretKeyGenerated).toBe(true)
    expect(config.secretKey).toHaveLength(32)
  })

  it('reads every variable', () => {
    const config = loadConfig({
      DIFFITY_DATA_DIR: '/data',
      DIFFITY_PUBLIC_URL: 'http://127.0.0.1:8080',
      PORT: '8080',
      DIFFITY_SECRET_KEY: key,
      DIFFITY_DEV_LOGIN: 'true',
      DIFFITY_ALLOWED_DOMAIN: 'Example.COM',
      DIFFITY_ALLOWED_EMAILS: ' A@x.io, b@y.io ,',
      DIFFITY_DEV_GITHUB_TOKEN: 'ghp_x',
      GITHUB_API_URL: 'http://127.0.0.1:1/',
      GITHUB_URL: 'http://127.0.0.1:2/',
      DIFFITY_GITHUB_APP_CLIENT_ID: 'Iv1.x',
      DIFFITY_GITHUB_APP_CLIENT_SECRET: 's3cret',
      DIFFITY_GITHUB_APP_SLUG: 'diffity-nc',
      DIFFITY_GITHUB_APP_ID: '5312078',
      DIFFITY_GITHUB_APP_PRIVATE_KEY: pem,
      DATABASE_URL: 'postgresql://u:p@10.0.0.3/diffity',
      DIFFITY_PG_CA: '-----BEGIN CERTIFICATE-----',
      DIFFITY_TRUST_PROXY: '1',
    })
    expect(config.port).toBe(8080)
    expect(config.bindHost).toBe('127.0.0.1')
    expect(config.secretKeyGenerated).toBe(false)
    expect(config.secretKey.toString('base64')).toBe(key)
    expect(config.devLogin).toBe(true)
    expect(config.allowedDomain).toBe('example.com')
    expect(config.allowedEmails).toEqual(['a@x.io', 'b@y.io'])
    expect(config.devGitHubToken).toBe('ghp_x')
    expect(config.githubApiUrl).toBe('http://127.0.0.1:1')
    expect(config.githubUrl).toBe('http://127.0.0.1:2')
    expect(config.githubApp).toEqual({
      clientId: 'Iv1.x',
      clientSecret: 's3cret',
      slug: 'diffity-nc',
      bot: { appId: 5312078, privateKey: pem.trim() },
    })
    expect(config.databaseUrl).toBe('postgresql://u:p@10.0.0.3/diffity')
    expect(config.pgCa).toBe('-----BEGIN CERTIFICATE-----')
    expect(config.trustProxy).toBe(1)
  })

  it('reads the IAP audience and every form of trust proxy', () => {
    const behindIap = loadConfig({
      DIFFITY_DATA_DIR: '/d',
      DIFFITY_PUBLIC_URL: 'https://d.example.com',
      DIFFITY_SECRET_KEY: key,
      DIFFITY_IAP_AUDIENCE: '/projects/1/global/backendServices/2',
    })
    expect(behindIap.iapAudience).toBe('/projects/1/global/backendServices/2')
    expect(behindIap.githubApp).toBeNull()

    function proxy(value: string): string | number | boolean {
      return loadConfig({ DIFFITY_DATA_DIR: '/d', DIFFITY_TRUST_PROXY: value }).trustProxy
    }

    expect(proxy('true')).toBe(true)
    expect(proxy('false')).toBe(false)
    expect(proxy('0')).toBe(false)
    expect(proxy('2')).toBe(2)
    expect(proxy('loopback, 10.0.0.0/8')).toBe('loopback, 10.0.0.0/8')
  })

  it(
    String.raw`takes the App private key as one line with literal \n, and leaves bot posting off without it`,
    () => {
      const oneLine = pem.trim().replaceAll('\n', String.raw`\n`)
      expect(oneLine).not.toContain('\n')
      expect(
        loadConfig({ ...app, DIFFITY_GITHUB_APP_ID: '1', DIFFITY_GITHUB_APP_PRIVATE_KEY: oneLine })
          .githubApp?.bot,
      ).toEqual({ appId: 1, privateKey: pem.trim() })
      expect(loadConfig(app).githubApp?.bot).toBeNull()
    },
  )

  it('should read the repository limits and the known redirect hosts, with their defaults', () => {
    const defaults = loadConfig({ DIFFITY_DATA_DIR: '/d' })
    expect(defaults.allowedOwners).toEqual([])
    expect(defaults.maxRepoMb).toBe(1024)
    expect(defaults.knownRedirectHosts).toEqual(['claude.ai', 'claude.com', 'vscode.dev'])
    const set = loadConfig({
      DIFFITY_DATA_DIR: '/d',
      DIFFITY_ALLOWED_OWNERS: ' NaturalCycles, acme ,',
      DIFFITY_MAX_REPO_MB: '200',
      DIFFITY_KNOWN_REDIRECT_HOSTS: 'Agent.Example',
    })
    expect(set.allowedOwners).toEqual(['naturalcycles', 'acme'])
    expect(set.maxRepoMb).toBe(200)
    expect(set.knownRedirectHosts).toEqual(['agent.example'])
    for (const value of ['0', '-5', '1.5', 'lots']) {
      expect(
        () => loadConfig({ DIFFITY_DATA_DIR: '/d', DIFFITY_MAX_REPO_MB: value }),
        value,
      ).toThrow('DIFFITY_MAX_REPO_MB must be a whole number')
    }
  })

  it('binds every interface for a public URL, or where told to', () => {
    expect(
      loadConfig({
        DIFFITY_DATA_DIR: '/d',
        DIFFITY_PUBLIC_URL: 'https://d.example.com',
        DIFFITY_SECRET_KEY: key,
      }).bindHost,
    ).toBe('0.0.0.0')
    expect(loadConfig({ DIFFITY_DATA_DIR: '/d', DIFFITY_BIND: '0.0.0.0' }).bindHost).toBe('0.0.0.0')
    expect(loadConfig({ DIFFITY_DATA_DIR: '/d', K_SERVICE: 'diffity' }).bindHost).toBe('0.0.0.0')
  })

  it.each([
    [{}, 'DIFFITY_DATA_DIR is required'],
    [{ DIFFITY_DATA_DIR: '/d', DIFFITY_PUBLIC_URL: 'not a url' }, 'not a URL'],
    [{ DIFFITY_DATA_DIR: '/d', DIFFITY_PUBLIC_URL: 'ftp://x' }, 'http or https'],
    [{ DIFFITY_DATA_DIR: '/d', DIFFITY_PUBLIC_URL: 'https://x.io/sub' }, 'must be an origin'],
    [{ DIFFITY_DATA_DIR: '/d', PORT: 'abc' }, 'PORT must be'],
    [{ DIFFITY_DATA_DIR: '/d', DIFFITY_SECRET_KEY: 'c2hvcnQ=' }, '32 bytes'],
    [
      { DIFFITY_DATA_DIR: '/d', DIFFITY_PUBLIC_URL: 'https://diffity.example.com' },
      'DIFFITY_SECRET_KEY is required',
    ],
    [
      {
        DIFFITY_DATA_DIR: '/d',
        DIFFITY_PUBLIC_URL: 'https://diffity.example.com',
        DIFFITY_SECRET_KEY: key,
        DIFFITY_DEV_LOGIN: '1',
      },
      'DIFFITY_DEV_LOGIN is only allowed',
    ],
    [
      {
        DIFFITY_DATA_DIR: '/d',
        DIFFITY_PUBLIC_URL: 'https://diffity.example.com',
        DIFFITY_SECRET_KEY: key,
        DIFFITY_DEV_GITHUB_TOKEN: 't',
      },
      'DIFFITY_DEV_GITHUB_TOKEN is only allowed',
    ],
    [{ DIFFITY_DATA_DIR: '/d', DIFFITY_GITHUB_APP_CLIENT_ID: 'Iv1.x' }, 'go together'],
    [{ DIFFITY_DATA_DIR: '/d', DIFFITY_GITHUB_APP_CLIENT_SECRET: 's' }, 'go together'],
    [
      { ...app, DIFFITY_GITHUB_APP_ID: '1' },
      'DIFFITY_GITHUB_APP_ID and DIFFITY_GITHUB_APP_PRIVATE_KEY go together',
    ],
    [{ ...app, DIFFITY_GITHUB_APP_PRIVATE_KEY: pem }, 'go together'],
    [
      { ...app, DIFFITY_GITHUB_APP_ID: 'diffity', DIFFITY_GITHUB_APP_PRIVATE_KEY: pem },
      'numeric id',
    ],
    [
      { ...app, DIFFITY_GITHUB_APP_ID: '1', DIFFITY_GITHUB_APP_PRIVATE_KEY: 'not a key' },
      'not a PEM private key',
    ],
    [
      { DIFFITY_DATA_DIR: '/d', DIFFITY_GITHUB_APP_ID: '1', DIFFITY_GITHUB_APP_PRIVATE_KEY: pem },
      'needs the App configured',
    ],
    [
      {
        DIFFITY_DATA_DIR: '/d',
        DIFFITY_DEV_LOGIN: '1',
        DIFFITY_IAP_AUDIENCE: '/projects/1/global/backendServices/2',
      },
      'set one',
    ],
  ])('rejects %j', (env, message) => {
    expect(() => loadConfig(env)).toThrow(ConfigError)
    expect(() => loadConfig(env)).toThrow(message)
  })
})

describe('isAllowedEmail', () => {
  it('takes the domain rule when no list is given', () => {
    const config = { allowedDomain: 'naturalcycles.com', allowedEmails: [] }
    expect(isAllowedEmail(config, 'Fredrik@NaturalCycles.com')).toBe(true)
    expect(isAllowedEmail(config, 'someone@naturalcycles.com.evil.io')).toBe(false)
    expect(isAllowedEmail(config, 'someone@evilnaturalcycles.com')).toBe(false)
    expect(isAllowedEmail(config, 'not an email')).toBe(false)
  })

  it('lets an explicit list replace the domain', () => {
    const config = { allowedDomain: 'naturalcycles.com', allowedEmails: ['guest@x.io'] }
    expect(isAllowedEmail(config, 'guest@x.io')).toBe(true)
    expect(isAllowedEmail(config, 'fredrik@naturalcycles.com')).toBe(false)
  })
})

describe('crypto', () => {
  it('round-trips a sealed value and refuses another key or a tampered one', () => {
    const k = randomBytes(32)
    const sealed = encrypt(k, 'ghp_secret')
    expect(sealed).not.toContain('ghp_secret')
    expect(decrypt(k, sealed)).toBe('ghp_secret')
    expect(decrypt(randomBytes(32), sealed)).toBeNull()
    const raw = Buffer.from(sealed, 'base64')
    // Flips one bit of the authentication tag
    // oxlint-disable-next-line no-bitwise
    raw[raw.length - 1] ^= 1
    expect(decrypt(k, raw.toString('base64'))).toBeNull()
  })

  it('makes opaque tokens and stable hashes', () => {
    expect(randomToken()).not.toBe(randomToken())
    expect(sha256('a')).toBe(sha256('a'))
    expect(sha256('a')).toHaveLength(64)
    expect(safeEqual('abc', 'abc')).toBe(true)
    expect(safeEqual('abc', 'abd')).toBe(false)
    expect(safeEqual('abc', 'abcd')).toBe(false)
  })
})
