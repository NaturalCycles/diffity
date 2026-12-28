import { useMemo } from 'react'
import type { DiffResponse, RepoInfoResponse } from '../../shared/api/index.js'
import {
  isOwnAgentFinding,
  isToDecide,
  pickActiveTour,
  reviewProgress,
} from '../../shared/review-items.js'
import type { CommentThread } from '../components/comments/types.js'
import type { Tour } from '../lib/api.js'
import { fileCoverage } from '../lib/coverage.js'
import { getFilePath } from '../lib/diff-utils.js'
import { resolveFileGroups } from '../lib/file-groups.js'
import { buildFindings } from '../lib/findings.js'
import { buildFlowItems, threadsOnPr } from '../lib/flow-items.js'
import type { FlowSession } from '../lib/flow-items.js'
import { isReviewOutstanding, isUnreviewed } from '../lib/review-status.js'
import { orderPathsByTour, readingOrderTours, stopsByPath } from '../lib/tour-order.js'
import { useFlowSectionOrder } from './use-flow-section-order.js'

interface ReviewQueueInput {
  diff: DiffResponse
  info: RepoInfoResponse
  threads: CommentThread[]
  /** Undefined until the server has answered. */
  tours: Tour[] | undefined
  /** An agent's review is under way, or done and not taken in by the reader yet. */
  arriving: boolean
  decided: ReadonlySet<string>
  viewedFiles: ReadonlySet<string>
}

export type ReviewQueue = ReturnType<typeof useReviewQueue>

/**
 * What the review has for the reader to decide, how far they are, and which files it did not show them. Held by the
 * page, because the flow and the diff both say it.
 */
export function useReviewQueue(input: ReviewQueueInput) {
  const { diff, info, threads, tours, arriving, decided, viewedFiles } = input
  const { severities } = info
  const diffPaths = useMemo(() => diff.files.map(getFilePath), [diff])
  const findings = useMemo(
    () => buildFindings(threads, severities, diffPaths),
    [threads, severities, diffPaths],
  )
  const toDecide = useMemo(() => findings.filter(isToDecide), [findings])
  const onPr = useMemo(() => threadsOnPr(findings), [findings])
  const dismissed = useMemo(
    () => buildFindings(threads, severities, diffPaths, 'dismissed'),
    [threads, severities, diffPaths],
  )
  /** The findings an agent wrote on this session that left the queue. */
  const findingsGone = useMemo(
    () => ({
      onPr: onPr.filter(finding => isOwnAgentFinding(finding.thread)),
      dismissed: dismissed.filter(finding => isOwnAgentFinding(finding.thread)),
    }),
    [onPr, dismissed],
  )
  const { sectionOrder, setSectionOrder } = useFlowSectionOrder()
  const activeTour = useMemo(() => pickActiveTour(tours), [tours])
  // The agent's update of a carried review counts once it is done; until then the carried findings are as they were.
  const update = info.review?.state === 'done' ? (info.update ?? null) : null
  const session = useMemo<FlowSession>(() => ({ updated: update !== null }), [update])
  const items = useMemo(
    () => buildFlowItems(findings, activeTour, sectionOrder, session),
    [findings, activeTour, sectionOrder, session],
  )
  const progress = useMemo(
    () => reviewProgress(threads, activeTour, decided),
    [threads, activeTour, decided],
  )
  const fileGroups = useMemo(
    () => resolveFileGroups(diffPaths, info.fileGroups),
    [diffPaths, info.fileGroups],
  )
  // Until the reader has the whole review, a file without a step may still get one.
  const reviewed =
    tours !== undefined &&
    !arriving &&
    !isReviewOutstanding(info.review?.state) &&
    !isUnreviewed(info, tours, threads)
  const coverage = useMemo(() => {
    if (!reviewed) {
      return null
    }
    const readingOrder = pickActiveTour(readingOrderTours(tours))
    return fileCoverage({
      paths: orderPathsByTour(diffPaths, readingOrder?.steps.map(step => step.filePath) ?? []),
      items,
      findingsGone: [...findingsGone.onPr, ...findingsGone.dismissed],
      viewedFiles,
      groups: fileGroups,
      stops: stopsByPath(readingOrder, diffPaths),
    })
  }, [reviewed, tours, diffPaths, items, findingsGone, viewedFiles, fileGroups])

  return {
    diffPaths,
    findings,
    toDecide,
    /** The threads on the pull request already, whoever wrote them. */
    onPr,
    /** The findings marked not a problem, also the reader's own comments left out of the review. */
    dismissed,
    findingsGone,
    /** The agent's update of a review carried from an older head, once it is done. */
    update,
    session,
    activeTour,
    items,
    sectionOrder,
    setSectionOrder,
    fileGroups,
    progress,
    /** Null until the reader has a finished review. */
    coverage,
  }
}
