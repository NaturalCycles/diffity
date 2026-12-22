import type { Tour, TourStep } from '../../shared/api/index.js'
import type { Finding } from './findings.js'
import { findingChange } from './flow-items.js'
import type { FlowSession } from './flow-items.js'

/** What the agent's update of a carried review did, as the "What changed" screen lists it. */
export interface FlowChanges {
  /** Carried findings the new commits fixed; they are resolved now. */
  fixed: Finding[]
  /** Carried findings the agent reworded or moved. */
  changed: Finding[]
  /** Findings written at this head. */
  added: Finding[]
  /** Walkthrough steps added or amended at this head. */
  steps: TourStep[]
  /** How many walkthrough steps the agent removed at this head. */
  stepsRemoved: number
  /** Carried findings the agent found to hold as written. */
  kept: number
  /** Carried findings the agent gave no verdict. */
  notRechecked: number
}

/**
 * `open` are the session's open findings and `resolved` its resolved ones, both in the flow's
 * order. Threads brought in from GitHub are not the update's doing, so they are not new here.
 */
export function buildChanges(
  open: Finding[],
  resolved: Finding[],
  tour: Tour | null,
  session: FlowSession,
  stepsRemoved: number,
): FlowChanges {
  const carried = open.filter(finding => finding.thread.carried)
  return {
    fixed: resolved.filter(finding => finding.thread.recheck?.verdict === 'fixed'),
    changed: open.filter(finding => finding.thread.recheck?.verdict === 'changed'),
    added: open.filter(
      finding => finding.origin !== 'github' && findingChange(finding, session) === 'new',
    ),
    steps: tour
      ? [...tour.steps].sort((a, b) => a.sortOrder - b.sortOrder).filter(step => step.change)
      : [],
    stepsRemoved,
    kept: carried.filter(finding => finding.thread.recheck?.verdict === 'kept').length,
    notRechecked: carried.filter(finding => !finding.thread.recheck).length,
  }
}

/**
 * Nothing was fixed, changed, added or removed, and every carried finding has a verdict. A finding
 * without one may have changed, so the review cannot claim that nothing did.
 */
export function isUnchanged(changes: FlowChanges): boolean {
  return (
    changes.fixed.length === 0 &&
    changes.changed.length === 0 &&
    changes.added.length === 0 &&
    changes.steps.length === 0 &&
    changes.stepsRemoved === 0 &&
    changes.notRechecked === 0
  )
}
