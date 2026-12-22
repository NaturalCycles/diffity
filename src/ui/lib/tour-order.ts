import type { Tour } from './api.js'

export interface TourFileStop {
  /** 1-based position of the file in the reading order. */
  position: number
  /** How many stops the walkthrough makes in this file. */
  count: number
  annotation: string
  body: string
}

/**
 * The walkthroughs as the diff reads them: only their reading stops. Decisions and interface
 * changes belong to the review flow. A walkthrough left with no stops is dropped, unless it had
 * no steps of any kind yet.
 */
export function readingOrderTours(tours: Tour[] | undefined | null): Tour[] {
  return (tours ?? [])
    .map(tour => ({
      tour,
      stops: tour.steps.filter(step => step.kind !== 'decision' && step.kind !== 'interface'),
    }))
    .filter(({ tour, stops }) => stops.length > 0 || tour.steps.length === 0)
    .map(({ tour, stops }) =>
      stops.length === tour.steps.length ? tour : { ...tour, steps: stops },
    )
}

export function pickActiveTour(tours: Tour[] | undefined | null): Tour | null {
  if (!tours || tours.length === 0) {
    return null
  }
  let latest = tours[0]
  for (const tour of tours) {
    if (tour.createdAt > latest.createdAt) {
      latest = tour
    }
  }
  return latest
}

/**
 * Files the walkthrough visits come first, in the order it visits them; everything else keeps
 * the order the diff already had. A file the walkthrough mentions but the diff does not contain
 * is dropped rather than inventing a row for it.
 */
export function orderPathsByTour(paths: string[], tourPaths: string[]): string[] {
  const available = new Set(paths)
  const ordered: string[] = []
  const placed = new Set<string>()

  for (const path of tourPaths) {
    if (available.has(path) && !placed.has(path)) {
      ordered.push(path)
      placed.add(path)
    }
  }

  for (const path of paths) {
    if (!placed.has(path)) {
      ordered.push(path)
    }
  }

  return ordered
}

/**
 * The first stop at each file, keyed by path. A walkthrough that returns to a file later still
 * numbers it by where it was first read.
 */
export function stopsByPath(
  tour: Tour | null,
  availablePaths: string[],
): Map<string, TourFileStop> {
  const stops = new Map<string, TourFileStop>()
  if (!tour) {
    return stops
  }

  const available = new Set(availablePaths)
  const steps = [...tour.steps].sort((a, b) => a.sortOrder - b.sortOrder)

  for (const step of steps) {
    if (!available.has(step.filePath)) {
      continue
    }
    const existing = stops.get(step.filePath)
    if (existing) {
      existing.count += 1
      continue
    }
    stops.set(step.filePath, {
      position: stops.size + 1,
      count: 1,
      annotation: step.annotation,
      body: step.body,
    })
  }

  return stops
}
