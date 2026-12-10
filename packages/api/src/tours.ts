import { memberOf } from './member.js';

export const TOUR_STATUSES = ['building', 'ready'] as const;
export type TourStatus = (typeof TOUR_STATUSES)[number];
export const isTourStatus = memberOf(TOUR_STATUSES);

/**
 * What a tour step is. A `stop` is a place in the reading order; a `decision` is a choice in the
 * change that alters behaviour; an `interface` is a changed signature, route or shared type. For a
 * decision or interface step the annotation is its title and the body is markdown.
 */
export const TOUR_STEP_KINDS = ['stop', 'decision', 'interface'] as const;
export type TourStepKind = (typeof TOUR_STEP_KINDS)[number];
export const isTourStepKind = memberOf(TOUR_STEP_KINDS);

/** How a step differs at the session's head: added to the carried walkthrough, or amended in it. */
export type TourStepChange = 'new' | 'changed';

export interface TourStep {
  id: string;
  tourId: string;
  sortOrder: number;
  filePath: string;
  startLine: number;
  endLine: number;
  body: string;
  annotation: string;
  kind: TourStepKind;
  createdAt: string;
  /** Set when the step was added or amended at the session's head while the review was updated. */
  change?: TourStepChange | null;
  /**
   * The head at which the step was last amended, at this head or an older one; null when it never
   * was. A decision made on an earlier version does not count for this one.
   */
  revision?: string | null;
}

export interface Tour {
  id: string;
  sessionId: string;
  topic: string;
  body: string;
  status: TourStatus;
  createdAt: string;
  steps: TourStep[];
}
