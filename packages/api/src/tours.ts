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
