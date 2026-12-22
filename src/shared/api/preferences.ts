import { FieldError, member, optBool, optMember, parseWith, record } from './parse.js'
import type { ParseResult } from './parse.js'

export const THEMES = ['light', 'dark'] as const
export type Theme = (typeof THEMES)[number]

/** The flow's three sections. The UI sets their default order; this list only names them. */
export const FLOW_SECTIONS = ['finding', 'decision', 'interface'] as const
export type FlowSection = (typeof FLOW_SECTIONS)[number]

/**
 * The reader's choices in the review UI, kept per user on the server. A preference is absent until
 * the reader first sets it, and the UI then uses its own default.
 */
export interface UserPreferences {
  theme?: Theme
  wrapLines?: boolean
  hideWhitespace?: boolean
  /** A permutation of `FLOW_SECTIONS`. */
  flowSectionOrder?: FlowSection[]
  /** Whether a review posted from the hosted server carries a link to its diffity session. */
  linkInReview?: boolean
}

/**
 * What `PATCH /api/preferences` accepts: the preferences to change. A field that is present must be
 * valid, or the whole update is refused; fields this type does not name are left out.
 */
export function parsePreferencesUpdate(body: unknown): ParseResult<UserPreferences> {
  return parseWith(body, obj =>
    withoutUndefined({
      theme: optMember(obj['theme'], 'theme', THEMES),
      wrapLines: optBool(obj['wrapLines'], 'wrapLines'),
      hideWhitespace: optBool(obj['hideWhitespace'], 'hideWhitespace'),
      flowSectionOrder:
        obj['flowSectionOrder'] == null ? undefined : sectionOrder(obj['flowSectionOrder']),
      linkInReview: optBool(obj['linkInReview'], 'linkInReview'),
    }),
  )
}

/** The valid preferences in what storage holds; anything else in it is dropped. */
export function readPreferences(stored: unknown): UserPreferences {
  let obj: Record<string, unknown>
  try {
    obj = record(stored, 'preferences')
  } catch {
    return {}
  }
  return withoutUndefined({
    theme: (THEMES as readonly unknown[]).includes(obj['theme'])
      ? (obj['theme'] as Theme)
      : undefined,
    wrapLines: typeof obj['wrapLines'] === 'boolean' ? obj['wrapLines'] : undefined,
    hideWhitespace: typeof obj['hideWhitespace'] === 'boolean' ? obj['hideWhitespace'] : undefined,
    flowSectionOrder: isFlowSectionOrder(obj['flowSectionOrder'])
      ? obj['flowSectionOrder']
      : undefined,
    linkInReview: typeof obj['linkInReview'] === 'boolean' ? obj['linkInReview'] : undefined,
  })
}

function sectionOrder(value: unknown): FlowSection[] {
  if (!Array.isArray(value)) {
    throw new FieldError('flowSectionOrder must be an array')
  }
  const order = value.map((entry, index) =>
    member(entry, `flowSectionOrder[${index}]`, FLOW_SECTIONS),
  )
  if (!isFlowSectionOrder(order)) {
    throw new FieldError(`flowSectionOrder must name each of ${FLOW_SECTIONS.join(', ')} once`)
  }
  return order
}

export function isFlowSectionOrder(value: unknown): value is FlowSection[] {
  return (
    Array.isArray(value) &&
    value.length === FLOW_SECTIONS.length &&
    FLOW_SECTIONS.every(section => value.includes(section))
  )
}

function withoutUndefined(preferences: UserPreferences): UserPreferences {
  return Object.fromEntries(
    Object.entries(preferences).filter(([, value]) => value !== undefined),
  ) as UserPreferences
}
