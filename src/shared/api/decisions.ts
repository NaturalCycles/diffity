import { FieldError, parseWith, str } from './parse.js'
import type { ParseResult } from './parse.js'

/** How many keys one `PATCH /api/decisions` may name, `add` and `remove` together. */
export const MAX_DECISION_KEYS_PER_REQUEST = 500

/** How many decided keys are kept per user and session. */
export const MAX_DECISION_KEYS = 2000

export const MAX_DECISION_KEY_LENGTH = 200

/** What `GET /api/decisions` answers: the keys the signed-in user has decided, null when none were ever stored. */
export interface DecisionsResponse {
  decided: string[] | null
}

/** What `PATCH /api/decisions` accepts. A key named in both lists is removed. */
export interface DecisionsUpdate {
  add?: string[]
  remove?: string[]
}

/** What `PATCH /api/decisions` answers: the keys stored after the change. */
export interface DecisionsUpdateResponse {
  decided: string[]
}

export function parseDecisionsUpdate(body: unknown): ParseResult<Required<DecisionsUpdate>> {
  return parseWith(body, obj => {
    const add = decisionKeys(obj['add'], 'add')
    const remove = decisionKeys(obj['remove'], 'remove')
    if (add.length + remove.length > MAX_DECISION_KEYS_PER_REQUEST) {
      throw new FieldError(
        `add and remove must name at most ${MAX_DECISION_KEYS_PER_REQUEST} keys together`,
      )
    }
    return { add, remove }
  })
}

function decisionKeys(value: unknown, label: string): string[] {
  if (value == null) {
    return []
  }
  if (!Array.isArray(value)) {
    throw new FieldError(`${label} must be an array`)
  }
  return value.map((entry, index) => {
    const key = str(entry, `${label}[${index}]`)
    if (key.length > MAX_DECISION_KEY_LENGTH) {
      throw new FieldError(
        `${label}[${index}] must be at most ${MAX_DECISION_KEY_LENGTH} characters`,
      )
    }
    return key
  })
}
