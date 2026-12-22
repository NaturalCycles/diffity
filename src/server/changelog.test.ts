import { describe, expect, it } from 'vitest'
import { CHANGELOG, firstVisitSeenId, newestId, unreadCount } from './changelog.js'
import type { ChangelogEntry } from './changelog.js'

describe('the changelog', () => {
  it('lists unique ids, newest first, with dates that never go forward', () => {
    expect(CHANGELOG.length).toBeGreaterThan(0)
    expect(new Set(CHANGELOG.map(entry => entry.id)).size).toBe(CHANGELOG.length)
    for (let i = 1; i < CHANGELOG.length; i++) {
      expect(CHANGELOG[i].id).toBeLessThan(CHANGELOG[i - 1].id)
      expect(CHANGELOG[i].date <= CHANGELOG[i - 1].date).toBe(true)
    }
  })

  it('has a real date, a short title and plain text on every entry', () => {
    for (const entry of CHANGELOG) {
      expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(new Date(`${entry.date}T00:00:00Z`).toISOString().slice(0, 10)).toBe(entry.date)
      expect(Number.isSafeInteger(entry.id) && entry.id > 0).toBe(true)
      expect(entry.title.trim()).not.toBe('')
      expect(entry.title.length).toBeLessThanOrEqual(60)
      expect(entry.text.trim()).not.toBe('')
      expect(entry.text).not.toMatch(/[*`#]|\]\(|#\d+/)
    }
  })
})

describe('counting unread entries', () => {
  const now = Date.parse('2026-12-17T12:00:00Z')
  const entries: ChangelogEntry[] = [
    { id: 4, date: '2026-12-17', title: 'd', text: 'd' },
    { id: 3, date: '2026-12-04', title: 'c', text: 'c' },
    { id: 2, date: '2026-12-02', title: 'b', text: 'b' },
    { id: 1, date: '2026-11-01', title: 'a', text: 'a' },
  ]

  it('counts entries newer than the one seen', () => {
    expect(unreadCount(entries, 0)).toBe(4)
    expect(unreadCount(entries, 2)).toBe(2)
    expect(unreadCount(entries, 4)).toBe(0)
    expect(newestId(entries)).toBe(4)
    expect(newestId([])).toBe(0)
  })

  it('shows a first visit at most the last two weeks as new', () => {
    expect(firstVisitSeenId(entries, now)).toBe(2)
    expect(firstVisitSeenId(entries.slice(0, 2), now)).toBe(0)
    expect(firstVisitSeenId(entries, Date.parse('2027-02-01T00:00:00Z'))).toBe(4)
    expect(firstVisitSeenId([], now)).toBe(0)
  })

  it('should count every entry dated on or before the day the user joined as seen', () => {
    expect(firstVisitSeenId(entries, now, '2026-12-17T11:00:00.000Z')).toBe(4)
    expect(firstVisitSeenId(entries, now, '2026-12-05T08:00:00.000Z')).toBe(3)
    expect(firstVisitSeenId(entries, now, '2020-01-01T00:00:00.000Z')).toBe(2)
  })
})
