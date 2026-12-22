import { describe, it, expect } from 'vitest'
import { parsePreferencesUpdate, readPreferences } from './preferences.js'

describe('parsePreferencesUpdate', () => {
  it('takes the named preferences and leaves out the rest', () => {
    expect(
      parsePreferencesUpdate({
        theme: 'dark',
        wrapLines: false,
        hideWhitespace: true,
        flowSectionOrder: ['decision', 'interface', 'finding'],
        linkInReview: true,
        other: 1,
      }),
    ).toEqual({
      ok: true,
      value: {
        theme: 'dark',
        wrapLines: false,
        hideWhitespace: true,
        flowSectionOrder: ['decision', 'interface', 'finding'],
        linkInReview: true,
      },
    })
    expect(parsePreferencesUpdate({})).toEqual({ ok: true, value: {} })
  })

  it.each([
    ['a theme', { theme: 'sepia' }, 'theme must be one of: light, dark'],
    ['a flag', { hideWhitespace: 'yes' }, 'hideWhitespace must be a boolean'],
    ['a link choice that is not a flag', { linkInReview: 'yes' }, 'linkInReview must be a boolean'],
    [
      'an order that is not a list',
      { flowSectionOrder: 'finding' },
      'flowSectionOrder must be an array',
    ],
    [
      'an unknown section',
      { flowSectionOrder: ['finding', 'decision', 'stop'] },
      'flowSectionOrder[2] must be one of: finding, decision, interface',
    ],
    [
      'a section twice',
      { flowSectionOrder: ['finding', 'finding', 'decision'] },
      'flowSectionOrder must name each of finding, decision, interface once',
    ],
    ['a body that is not an object', [], 'Request body must be an object'],
  ])('refuses %s', (_case, body, error) => {
    expect(parsePreferencesUpdate(body)).toEqual({ ok: false, error })
  })
})

describe('readPreferences', () => {
  it('keeps the valid preferences and drops the rest', () => {
    expect(
      readPreferences({
        theme: 'dark',
        wrapLines: 'true',
        flowSectionOrder: ['finding', 'decision'],
        extra: 1,
      }),
    ).toEqual({ theme: 'dark' })
    expect(readPreferences({ linkInReview: false })).toEqual({ linkInReview: false })
    expect(readPreferences({ linkInReview: 1 })).toEqual({})
    expect(readPreferences(null)).toEqual({})
    expect(readPreferences('dark')).toEqual({})
  })
})
