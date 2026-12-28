import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { useLoaderData } from 'react-router'
import type { ReviewResult } from '../../../shared/api/index.js'
import { pickActiveTour } from '../../../shared/review-items.js'
import { useAnswerAlerts } from '../../hooks/use-answer-alerts.js'
import { useAutoPull } from '../../hooks/use-auto-pull.js'
import { useCommentActions } from '../../hooks/use-comment-actions.js'
import { useDecisions } from '../../hooks/use-decisions.js'
import { useDiff } from '../../hooks/use-diff.js'
import { useFlowReview } from '../../hooks/use-flow-review.js'
import { useReviewMode, useReviewWaiting } from '../../hooks/use-flow.js'
import type { DiffTarget } from '../../hooks/use-flow.js'
import { useFollowHead } from '../../hooks/use-follow-head.js'
import { useHideWhitespace } from '../../hooks/use-hide-whitespace.js'
import { useInfo, useRequestReview, useRetryRoutineCall } from '../../hooks/use-info.js'
import { useKeyboard } from '../../hooks/use-keyboard.js'
import { shownViewMode, useNarrowScreen } from '../../hooks/use-narrow-screen.js'
import { isReviewPending, useHeld, useReviewArrival } from '../../hooks/use-review-arrival.js'
import { useReviewQueue } from '../../hooks/use-review-queue.js'
import { useReviewThreads } from '../../hooks/use-review-threads.js'
import { useTabBadge } from '../../hooks/use-tab-badge.js'
import { useTheme } from '../../hooks/use-theme.js'
import { useTours } from '../../hooks/use-tours.js'
import { useUnreadAnswers } from '../../hooks/use-unread-answers.js'
import { useViewedFiles } from '../../hooks/use-viewed-files.js'
import { useWrapLines } from '../../hooks/use-wrap-lines.js'
import {
  AgentCallFailedContext,
  AgentCalledContext,
  AgentListeningContext,
  AgentReachableContext,
} from '../../lib/agent-listening.js'
import { isThreadOnScreen } from '../../lib/answer-alerts.js'
import type { AnswerAlert } from '../../lib/answer-alerts.js'
import { fetchGitHubDetails } from '../../lib/api.js'
import type { GitHubDetails, PostedReviewEvent } from '../../lib/api.js'
import {
  buildFirstOpenThreadByFile,
  buildThreadCountsByFile,
} from '../../lib/comment-navigation.js'
import { getFilePath, getAutoCollapsedPaths } from '../../lib/diff-utils.js'
import type { ViewMode } from '../../lib/diff-utils.js'
import { getHunkHeaders, scrollToElement } from '../../lib/dom-utils.js'
import { countOwnAgentFindings } from '../../lib/findings.js'
import { PLAIN_TITLE, pageTitle } from '../../lib/page-title.js'
import { readReadingPosition, writeReadingPosition } from '../../lib/reading-position.js'
import { canAskForReview, canReviewAgain, isUnreviewed } from '../../lib/review-status.js'
import { tourMarks, marksByPath, focusRangesFromMarks } from '../../lib/tour-marks.js'
import type { TourFocusRange } from '../../lib/tour-marks.js'
import { TOUR_NOT_STARTED, clampTourStep } from '../../lib/tour-navigation.js'
import { orderPathsByTour, readingOrderTours, stopsByPath } from '../../lib/tour-order.js'
import { fingerprintFiles } from '../../lib/viewed-storage.js'
import { repoInfoOptions } from '../../queries/info.js'
import { liveStatusOptions } from '../../queries/live.js'
import type { LineSelection } from '../comments/types.js'
import { FlowPage } from '../flow/flow-page.js'
import { ReviewWaiting } from '../flow/review-waiting.js'
import { CheckCircleIcon } from '../icons/check-circle-icon.js'
import { AnswerBubble } from '../layout/answer-bubble.js'
import { MovedOnBanner } from '../layout/moved-on-banner.js'
import { PullRequestPanel } from '../layout/pull-request-panel.js'
import { ReviewBanner } from '../layout/review-banner.js'
import { SharedBanner } from '../layout/shared-banner.js'
import { ShortcutModal } from '../layout/shortcut-modal.js'
import { Sidebar } from '../layout/sidebar.js'
import { PageLoader } from '../layout/skeleton.js'
import { Toolbar } from '../layout/toolbar.js'
import { DiffView } from './diff-view.js'
import type { DiffViewHandle } from './diff-view.js'
import { SessionLimits } from './session-limits.js'
import { TourStepper } from './tour-stepper.js'

// oxlint-disable-next-line complexity -- the page component holds the state its parts share
export function DiffPage() {
  const { theme: initialTheme, view: initialViewMode } = useLoaderData<{
    theme: 'light' | 'dark' | null
    view: 'split' | 'unified' | null
  }>()

  const [viewMode, setViewMode] = useState<ViewMode>(initialViewMode || 'split')
  const narrow = useNarrowScreen()
  // The flow's brief offers the first review itself, so the review bar leaves its button out while it is shown.
  const [briefShown, setBriefShown] = useState(false)
  const { hideWhitespace, setHideWhitespace } = useHideWhitespace()
  const [showHelp, setShowHelp] = useState(false)
  const { theme, toggleTheme } = useTheme(initialTheme)
  const { wrapLines, toggleWrapLines } = useWrapLines()
  const { data: diff, error } = useDiff(hideWhitespace)
  const { data: info } = useInfo()
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(new Set())
  const manuallyToggledRef = useRef<Set<string>>(new Set())
  const [pendingSelection, setPendingSelection] = useState<LineSelection | null>(null)
  const diffViewRef = useRef<DiffViewHandle>(null)
  const currentFileIdx = useRef(0)
  const initializedDiffRef = useRef<typeof diff>(null)

  const sessionId = info?.sessionId ?? null
  const reviewsEnabled = sessionId !== null
  // Asked for with the threads and the walkthroughs, so the flow usually opens with the server's answer.
  const decisions = useDecisions(sessionId, info?.earlierSessions, info?.viewerId)
  // A guest sees another user's session through its link and changes nothing on it.
  const readOnly = info?.access === 'guest'
  const example = info?.example === true
  const [githubDetails, setGithubDetails] = useState<GitHubDetails | null>(null)
  /** False once the request for the details has ended, with or without them. */
  const [githubDetailsLoading, setGithubDetailsLoading] = useState(true)

  useEffect(() => {
    if (!info?.github) {
      return
    }
    fetchGitHubDetails()
      .then(data => setGithubDetails(data))
      .catch(() => {})
      .finally(() => setGithubDetailsLoading(false))
  }, [info?.github])

  const { data: serverThreads, isFetched: threadsFetched } = useReviewThreads(
    reviewsEnabled ? sessionId : null,
  )
  const threads = reviewsEnabled && serverThreads ? serverThreads : []
  const commentActions = useCommentActions(sessionId, reviewsEnabled && !readOnly)
  // The questions on a shared session are its owner's, so their answers alert nobody else.
  const answerAlerts = useAnswerAlerts(
    reviewsEnabled && !readOnly ? serverThreads : undefined,
    isThreadOnScreen,
  )
  useTabBadge(answerAlerts.unseenWhileHidden)
  // The marks are the owner's too.
  const unreadAnswers = useUnreadAnswers(reviewsEnabled && !readOnly ? serverThreads : undefined)
  const liveStatus = useQuery(liveStatusOptions(sessionId)).data
  const agentListening = !!liveStatus?.listening
  const agentCalled = !agentListening && !!liveStatus?.calledAt
  const callFailed = !agentListening && !!liveStatus?.callFailedAt
  const agentReachable = agentListening || !!liveStatus?.routine
  const requestReview = useRequestReview()
  const { mutate: retryCall } = useRetryRoutineCall(sessionId)
  const callFailedContext = useMemo(
    () => ({ failed: callFailed, retry: readOnly ? undefined : () => retryCall() }),
    [callFailed, readOnly, retryCall],
  )

  // A failed refresh keeps the threads loaded before it, and with them the title.
  const title = pageTitle(
    reviewsEnabled && serverThreads === undefined
      ? null
      : {
          reviewState: info?.review?.state,
          reviewStartedAt: info?.review?.startedAt ?? null,
          postedAt: info?.postedReview?.at ?? null,
          prTitle: githubDetails?.prTitle ?? null,
          description: info?.description ?? '',
          github: info?.github ?? null,
          prNumber: githubDetails?.prNumber ?? null,
          repoName: info?.name ?? '',
        },
  )
  // Keeps the unseen-answers count that `useTabBadge` puts in front of the title.
  const unseen = answerAlerts.unseenWhileHidden
  useEffect(() => {
    document.title = unseen > 0 ? `(${unseen}) ${title}` : title
  }, [title, unseen])
  useEffect(
    () => () => {
      document.title = PLAIN_TITLE
    },
    [],
  )

  const commentCountsByFile = useMemo(() => buildThreadCountsByFile(threads), [threads])

  const arrival = useReviewArrival(info?.review?.state ?? 'none')
  const { data: liveTours, isFetched: toursFetched } = useTours(reviewsEnabled ? sessionId : null)
  // A review's reading order arrives while it is written; it is applied when the reader reloads.
  const tours = useHeld(liveTours, arrival.watching)
  const activeTour = useMemo(() => pickActiveTour(readingOrderTours(tours)), [tours])
  const unreviewed = !!info && isUnreviewed(info, tours, threads)
  const reviewAgain =
    !!info?.review &&
    canAskForReview(agentListening, agentReachable) &&
    canReviewAgain(info.review, unreviewed)
  const [reviewOrderEnabled, setReviewOrderEnabled] = useState(true)
  const [tourStepIndex, setTourStepIndex] = useState(TOUR_NOT_STARTED)

  const diffPaths = useMemo(() => (diff ? diff.files.map(file => getFilePath(file)) : []), [diff])
  const tourStops = useMemo(() => stopsByPath(activeTour, diffPaths), [activeTour, diffPaths])
  const activeStepIndex = clampTourStep(tourStepIndex, activeTour?.steps.length ?? 0)

  // A different walkthrough is a different reading order, so the position does not carry over.
  useEffect(() => {
    setTourStepIndex(TOUR_NOT_STARTED)
  }, [activeTour?.id])

  // A filtered diff disagrees with the forge's own counts, so the page names the difference beside the title.
  const whitespaceNote = useMemo(() => {
    if (!hideWhitespace) {
      return null
    }
    const suppressed = diff?.suppressed
    if (!suppressed || (suppressed.files === 0 && suppressed.lines === 0)) {
      return 'Whitespace hidden'
    }
    const parts: string[] = []
    if (suppressed.files > 0) {
      parts.push(`${suppressed.files} file${suppressed.files === 1 ? '' : 's'}`)
    }
    if (suppressed.lines > 0) {
      parts.push(`${suppressed.lines} line${suppressed.lines === 1 ? '' : 's'}`)
    }
    return `Whitespace hidden: ${parts.join(', ')} left out`
  }, [hideWhitespace, diff])

  const tourMarksByFile = useMemo(() => marksByPath(tourMarks(activeTour)), [activeTour])

  const focusRangesByFile = useMemo(() => {
    const ranges = new Map<string, TourFocusRange[]>()
    for (const [path, marks] of tourMarksByFile) {
      ranges.set(path, focusRangesFromMarks(marks))
    }
    return ranges
  }, [tourMarksByFile])

  const orderedDiff = useMemo(() => {
    if (!diff || !activeTour || !reviewOrderEnabled || activeTour.steps.length === 0) {
      return diff
    }
    const order = orderPathsByTour(
      diffPaths,
      activeTour.steps.map(step => step.filePath),
    )
    const byPath = new Map(diff.files.map(file => [getFilePath(file), file]))
    return { ...diff, files: order.map(path => byPath.get(path)!) }
  }, [diff, activeTour, reviewOrderEnabled, diffPaths])

  const filesWithComments = useMemo(() => {
    return new Set(commentCountsByFile.keys())
  }, [commentCountsByFile])

  const firstOpenThreadByFile = useMemo(() => {
    const fileOrder = diff?.files.map(file => getFilePath(file)) ?? []
    return buildFirstOpenThreadByFile(threads, fileOrder)
  }, [diff, threads])

  const handleAddThread = useCallback(
    (...args: Parameters<typeof commentActions.addThread>) => {
      const saved = commentActions.addThread(...args)
      setPendingSelection(null)
      return saved
    },
    [commentActions],
  )

  const repoRoot = info?.root ?? null
  const branch = info?.branch ?? ''
  const fileFingerprints = useMemo(() => (diff ? fingerprintFiles(diff.files) : {}), [diff])
  const {
    viewedFiles: reviewedFiles,
    restore: restoreViewed,
    setViewed,
  } = useViewedFiles({
    sessionId,
    earlierSessions: info?.earlierSessions,
    viewerId: info?.viewerId,
    decisions,
    repoRoot,
    branch,
    fingerprints: fileFingerprints,
  })
  const queue = useReviewQueue({
    diff,
    info,
    threads,
    tours,
    arriving: arrival.watching,
    decided: decisions.decided,
    viewedFiles: reviewedFiles,
  })
  const { coverage } = queue
  const notShownPaths = useMemo(
    () => new Set(coverage?.notShown.map(file => file.path)),
    [coverage],
  )
  /** The files folded for their Viewed mark, so that one the reader opened again since stays open. */
  const foldedForMark = useRef<ReadonlySet<string>>(new Set())

  useEffect(() => {
    if (!diff || diff === initializedDiffRef.current) {
      return
    }
    initializedDiffRef.current = diff

    const restoredViewed = restoreViewed()
    foldedForMark.current = restoredViewed

    const autoCollapsed = getAutoCollapsedPaths(diff.files)
    for (const path of filesWithComments) {
      autoCollapsed.delete(path)
    }
    for (const path of restoredViewed) {
      autoCollapsed.add(path)
    }
    for (const path of manuallyToggledRef.current) {
      if (autoCollapsed.has(path)) {
        autoCollapsed.delete(path)
      } else {
        autoCollapsed.add(path)
      }
    }
    setCollapsedFiles(autoCollapsed)
  }, [diff, restoreViewed])

  useEffect(() => {
    if (filesWithComments.size === 0) {
      return
    }
    setCollapsedFiles(prev => {
      let changed = false
      const next = new Set(prev)
      for (const path of filesWithComments) {
        if (reviewedFiles.has(path)) {
          continue
        }
        if (next.has(path)) {
          next.delete(path)
          changed = true
        }
      }
      return changed ? next : prev
    })
    // Only a comment opens files. A mark that arrives from the server must not open one the reader folded.
  }, [filesWithComments])

  const handleToggleCollapse = useCallback((path: string) => {
    const toggled = manuallyToggledRef.current
    if (toggled.has(path)) {
      toggled.delete(path)
    } else {
      toggled.add(path)
    }
    setCollapsedFiles(prev => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }, [])

  // A restart or a failed poll rebuilds this page from scratch. Without this the reader lands at
  // the top of the diff, which on a long review is worse than the interruption itself.
  const restoredPositionRef = useRef(false)
  useEffect(() => {
    if (restoredPositionRef.current || !orderedDiff || !repoRoot || typeof window === 'undefined') {
      return
    }
    const wasReading = readReadingPosition(globalThis.localStorage, repoRoot, branch)
    if (!wasReading || !orderedDiff.files.some(file => getFilePath(file) === wasReading)) {
      restoredPositionRef.current = true
      return
    }

    // The diff view mounts after this runs, and a single frame was not enough — the scroll went
    // nowhere and the reader was left at the top of the diff, which is where the general comments
    // are. Keep asking until the handle exists, then give up rather than spin.
    let attempts = 0
    let frame = requestAnimationFrame(function restore() {
      if (diffViewRef.current) {
        restoredPositionRef.current = true
        setActiveFile(wasReading)
        diffViewRef.current.scrollToFile(wasReading)
        return
      }
      if (attempts++ > 60) {
        restoredPositionRef.current = true
        return
      }
      frame = requestAnimationFrame(restore)
    })

    return () => cancelAnimationFrame(frame)
  }, [orderedDiff, repoRoot, branch])

  const handleReviewedChange = useCallback(
    (path: string, reviewed: boolean) => {
      setViewed(path, reviewed)
      const folded = new Set(foldedForMark.current)
      if (reviewed) {
        folded.add(path)
        // Measured before the collapse: afterwards the page is shorter, the browser may already have
        // clamped the scroll, and the file no longer looks like the one the reader was inside.
        const wasInsideFile = diffViewRef.current?.isScrolledInsideFile(path) ?? false
        setCollapsedFiles(prev => new Set([...prev, path]))
        // The header is sticky, so it was under the cursor when it was clicked. Put the collapsed
        // file back there rather than letting the page shorten under the reader.
        if (wasInsideFile) {
          requestAnimationFrame(() => diffViewRef.current?.scrollFileToTop(path))
        }
      } else {
        folded.delete(path)
        setCollapsedFiles(prev => {
          const next = new Set(prev)
          next.delete(path)
          return next
        })
      }
      foldedForMark.current = folded
    },
    [setViewed],
  )

  const allFilesFolded =
    !!orderedDiff &&
    orderedDiff.files.length > 0 &&
    orderedDiff.files.every(file => collapsedFiles.has(getFilePath(file)))

  /** Folds every file, or opens them all when every one is folded already. */
  const toggleAllFiles = useCallback(() => {
    if (!orderedDiff) {
      return
    }
    const allPaths = orderedDiff.files.map(f => getFilePath(f))
    const anyExpanded = allPaths.some(p => !collapsedFiles.has(p))
    manuallyToggledRef.current = new Set()
    setCollapsedFiles(anyExpanded ? new Set(allPaths) : new Set())
  }, [orderedDiff, collapsedFiles])

  const getCurrentFilePath = useCallback((): string | null => {
    // The index can point past the files after the diff shrank, such as when whitespace is hidden.
    const file = orderedDiff?.files[currentFileIdx.current]
    return file ? getFilePath(file) : null
  }, [orderedDiff])

  const navigateFile = useCallback(
    (direction: number) => {
      if (!orderedDiff || orderedDiff.files.length === 0) {
        return
      }
      const nextIdx = Math.max(
        0,
        Math.min(orderedDiff.files.length - 1, currentFileIdx.current + direction),
      )
      currentFileIdx.current = nextIdx
      diffViewRef.current?.scrollToFile(getFilePath(orderedDiff.files[nextIdx]))
    },
    [orderedDiff],
  )

  const handleTourStepChange = useCallback(
    (index: number) => {
      const steps = activeTour
        ? [...activeTour.steps].sort((a, b) => a.sortOrder - b.sortOrder)
        : []
      if (steps.length === 0) {
        return
      }
      const clamped = Math.max(0, Math.min(steps.length - 1, index))
      const step = steps[clamped]
      setTourStepIndex(clamped)
      setActiveFile(step.filePath)
      setCollapsedFiles(prev => {
        if (!prev.has(step.filePath)) {
          return prev
        }
        const next = new Set(prev)
        next.delete(step.filePath)
        return next
      })
      diffViewRef.current?.scrollToLine(step.filePath, step.startLine)
    },
    [activeTour],
  )

  const navigateHunk = useCallback((direction: number) => {
    const hunks = getHunkHeaders()
    if (hunks.length === 0) {
      return
    }
    let target = direction > 0 ? hunks[0] : hunks[hunks.length - 1]

    for (const hunk of hunks) {
      const rect = hunk.getBoundingClientRect()
      if (direction > 0 && rect.top > 100) {
        target = hunk
        break
      }
      if (direction < 0 && rect.top < -10) {
        target = hunk
      }
    }

    scrollToElement(target)
  }, [])

  const queryClient = useQueryClient()

  const handleSidebarFileClick = useCallback((path: string) => {
    setActiveFile(path)
    diffViewRef.current?.scrollToFile(path)
  }, [])

  const showFile = useCallback((filePath: string) => {
    setActiveFile(filePath)
    setCollapsedFiles(prev => {
      if (!prev.has(filePath)) {
        return prev
      }
      const next = new Set(prev)
      next.delete(filePath)
      return next
    })
  }, [])

  const handleScrollToThread = useCallback(
    (threadId: string, filePath: string) => {
      showFile(filePath)
      diffViewRef.current?.scrollToThread(threadId, filePath)
    },
    [showFile],
  )

  const revealInDiff = useCallback(
    (target: DiffTarget) => {
      const view = diffViewRef.current
      if (!view) {
        return false
      }
      showFile(target.filePath)
      if (target.threadId) {
        view.scrollToThread(target.threadId, target.filePath)
      } else if (target.line) {
        view.scrollToLine(target.filePath, target.line)
      } else {
        view.scrollToFile(target.filePath)
      }
      return true
    },
    [showFile],
  )

  // The mode does not depend on the threads or the walkthroughs. The page waits for them so that the
  // flow does not show a brief without them first.
  const review = useReviewMode({
    sessionId,
    reveal: revealInDiff,
    ready: !reviewsEnabled || (threadsFetched && toursFetched),
  })
  const threadsLoading = reviewsEnabled && !threadsFetched
  const diffShown = review.mode === 'diff' && !threadsLoading
  // The server's marks can arrive after the diff. Their files fold only where the reader does not see it happen.
  useEffect(() => {
    if (diffShown) {
      return
    }
    const late = [...reviewedFiles].filter(path => !foldedForMark.current.has(path))
    if (late.length > 0) {
      foldedForMark.current = new Set([...foldedForMark.current, ...late])
      setCollapsedFiles(prev => new Set([...prev, ...late]))
    }
  }, [diffShown, reviewedFiles])
  const waitingFor = useReviewWaiting({ mode: review.mode, review: info?.review, arrival })
  // The brief's link opens the diff with the file list at the files the steps do not show, that one time.
  const [startAtNotShown, setStartAtNotShown] = useState(false)
  useEffect(() => {
    if (review.mode === 'flow') {
      setStartAtNotShown(false)
    }
  }, [review.mode])

  function openNotShown() {
    const first = orderedDiff?.files.map(getFilePath).find(path => notShownPaths.has(path))
    if (first) {
      setStartAtNotShown(true)
      review.openInDiff({ filePath: first })
    }
  }

  const refreshThreads = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['threads'] }),
    [queryClient],
  )
  /** A post changes the threads and the session's posted review, which the info carries. */
  const refreshSession = useCallback(() => {
    void refreshThreads()
    void queryClient.invalidateQueries({ queryKey: repoInfoOptions().queryKey })
  }, [queryClient, refreshThreads])
  /** A post also changes the comments and reviews GitHub holds. A failed request keeps the details shown. */
  const refreshAfterPost = useCallback(() => {
    refreshSession()
    fetchGitHubDetails()
      .then(data => setGithubDetails(shown => data ?? shown))
      .catch(() => {})
  }, [refreshSession])
  // Comments sent to a review still pending on GitHub may be discarded or deleted there; coming back to
  // the tab asks again, and the server frees those comments so they can be chosen again.
  const pendingOnGitHub = !readOnly && !!info?.github && info.postedReview?.event === 'PENDING'
  useEffect(() => {
    if (!pendingOnGitHub) {
      return
    }

    function onVisible() {
      if (document.visibilityState !== 'visible') {
        return
      }
      fetchGitHubDetails()
        .then(data => {
          setGithubDetails(shown => data ?? shown)
          refreshSession()
        })
        .catch(() => {})
    }

    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [pendingOnGitHub, refreshSession])
  /** The title and the post screen show the posted review at once, before the info query refetches it. */
  const onPosted = useCallback(
    (result: ReviewResult, event: PostedReviewEvent) => {
      if (result.accepted) {
        const postedReview = { url: result.reviewUrl, event, at: new Date().toISOString() }
        queryClient.setQueryData(repoInfoOptions().queryKey, current =>
          current ? { ...current, postedReview } : current,
        )
      }
      refreshAfterPost()
    },
    [queryClient, refreshAfterPost],
  )
  const pullNote = useAutoPull(
    sessionId,
    !readOnly && !example && !!info?.github && !!githubDetails,
    refreshThreads,
  )
  const flowReview = useFlowReview({
    details: githubDetails,
    threads,
    sessionId,
    reviewInProgress: info?.review?.state === 'reviewing',
    mode: review.mode,
    onPosted,
  })
  const head = useFollowHead(
    readOnly ? null : sessionId,
    info?.movedOn,
    isReviewPending(info?.review?.state),
    flowReview.review,
  )

  useKeyboard(
    {
      onNextFile: () => navigateFile(1),
      onPrevFile: () => navigateFile(-1),
      onNextHunk: () => navigateHunk(1),
      onPrevHunk: () => navigateHunk(-1),
      onToggleCollapse: () => {
        const path = getCurrentFilePath()
        if (path) {
          handleToggleCollapse(path)
        }
      },
      onCollapseAll: toggleAllFiles,
      onToggleReviewed: () => {
        const path = getCurrentFilePath()
        if (!path) {
          return
        }
        const wasReviewed = reviewedFiles.has(path)
        handleReviewedChange(path, !wasReviewed)
        if (!wasReviewed) {
          navigateFile(1)
        }
      },
      onUnifiedView: () => setViewMode('unified'),
      onSplitView: () => setViewMode('split'),
      onShowHelp: () => setShowHelp(true),
      onFocusSearch: () => {
        const input = document.querySelector<HTMLInputElement>(
          'input[placeholder="Filter files..."]',
        )
        if (input) {
          input.focus()
        }
      },
      onEscape: () => setShowHelp(false),
    },
    review.mode !== 'flow',
  )

  const { clear: clearAnswerAlert } = answerAlerts
  const handleGoToAnswer = useCallback(
    (alert: AnswerAlert) => {
      clearAnswerAlert(alert.threadId)
      handleScrollToThread(alert.threadId, alert.filePath)
    },
    [clearAnswerAlert, handleScrollToThread],
  )

  const handleSidebarCommentedFileClick = useCallback(
    (path: string) => {
      const threadId = firstOpenThreadByFile.get(path)
      if (!threadId) {
        handleSidebarFileClick(path)
        return
      }
      handleScrollToThread(threadId, path)
    },
    [firstOpenThreadByFile, handleSidebarFileClick, handleScrollToThread],
  )

  const handleActiveFileFromScroll = useCallback(
    (path: string) => {
      setActiveFile(path)
      if (repoRoot && typeof window !== 'undefined') {
        writeReadingPosition(globalThis.localStorage, repoRoot, branch, path)
      }
    },
    [repoRoot, branch],
  )

  if (error) {
    return (
      <div className="flex flex-col min-h-screen bg-bg text-text font-sans">
        <div className="flex flex-col items-center justify-center p-12 text-deleted text-center">
          <h2 className="text-xl mb-2">Failed to load diff</h2>
          <p className="text-text-secondary">{error}</p>
        </div>
      </div>
    )
  }

  if (threadsLoading || review.mode === null) {
    return <PageLoader />
  }

  const hasFiles = diff.files.length > 0
  // With no changes there is nothing to read in either mode, so the toolbar shows the session as in the diff.
  const toolbar = (
    <Toolbar
      viewMode={viewMode}
      onViewModeChange={setViewMode}
      hideWhitespace={hideWhitespace}
      onHideWhitespaceChange={setHideWhitespace}
      theme={theme}
      onToggleTheme={toggleTheme}
      wrapLines={wrapLines}
      onToggleWrapLines={toggleWrapLines}
      onShowHelp={() => setShowHelp(true)}
      diff={diff || undefined}
      threads={threads}
      onDeleteAllComments={commentActions.deleteAllThreads}
      onScrollToThread={
        review.mode === 'flow'
          ? (threadId, filePath) => review.openInDiff({ filePath, threadId })
          : handleScrollToThread
      }
      repoName={info?.name || null}
      branch={info?.branch || null}
      description={info?.description ?? null}
      whitespaceNote={whitespaceNote}
      allFilesFolded={allFilesFolded}
      onToggleAllFiles={toggleAllFiles}
      githubDetails={githubDetails}
      reviewInProgress={info?.review?.state === 'reviewing'}
      agentListening={agentListening}
      agentWorking={liveStatus?.working ?? 0}
      sessionId={sessionId}
      earlierSessions={info?.earlierSessions}
      viewerId={info?.viewerId}
      progress={queue.progress}
      filesNotShown={notShownPaths.size}
      onGitHubPulled={refreshAfterPost}
      mode={hasFiles ? review.mode : 'diff'}
      onModeChange={hasFiles ? review.setMode : undefined}
      onReviewAgain={reviewAgain ? () => requestReview.mutate() : undefined}
    />
  )
  const shortcuts = showHelp && (
    <ShortcutModal mode={review.mode} onClose={() => setShowHelp(false)} />
  )

  if (!hasFiles) {
    return (
      <SessionLimits readOnly={readOnly} example={example}>
        <div className="flex flex-col h-screen bg-bg text-text font-sans">
          {toolbar}
          {readOnly && <SharedBanner sharedBy={info?.sharedBy ?? 'another user'} />}
          <div
            className="flex flex-1 flex-col items-center justify-center gap-2"
            data-testid="no-changes"
          >
            <div className="text-added opacity-40 mb-1">
              <CheckCircleIcon />
            </div>
            <h2 className="text-base font-medium text-text-secondary">No changes found</h2>
            <p className="text-xs text-text-muted">There are no differences to display.</p>
          </div>
          {shortcuts}
        </div>
      </SessionLimits>
    )
  }

  return (
    <SessionLimits readOnly={readOnly} example={example}>
      <AgentListeningContext.Provider value={agentListening}>
        <AgentCalledContext.Provider value={agentCalled}>
          <AgentReachableContext.Provider value={agentReachable}>
            <AgentCallFailedContext.Provider value={callFailedContext}>
              <div className="flex flex-col h-screen bg-bg text-text font-sans">
                {toolbar}
                {readOnly && <SharedBanner sharedBy={info?.sharedBy ?? 'another user'} />}
                {review.mode !== 'flow' && (
                  <PullRequestPanel
                    details={githubDetails}
                    hasPullRequest={!!info?.github}
                    repoRoot={repoRoot}
                  />
                )}
                {head.movedOn && (
                  <MovedOnBanner
                    headSha={head.movedOn.headSha}
                    updating={head.updating}
                    onUpdate={head.update}
                  />
                )}
                {info?.review && !waitingFor && (
                  <ReviewBanner
                    review={info.review}
                    findings={threads.length}
                    ready={arrival.ready}
                    unreviewed={unreviewed}
                    briefOffersReview={review.mode === 'flow' && briefShown && unreviewed}
                    onOpenReview={() => {
                      arrival.reload()
                      review.setMode('flow', { brief: true })
                    }}
                    agentListening={agentListening}
                    agentCalled={agentCalled}
                    agentReachable={agentReachable}
                    callFailed={callFailed}
                    onRequestReview={readOnly ? undefined : () => requestReview.mutate()}
                    prUrl={githubDetails?.prUrl ?? null}
                  />
                )}
                {review.mode === 'flow' && sessionId && info ? (
                  <>
                    {waitingFor && (
                      <ReviewWaiting
                        review={waitingFor}
                        findings={countOwnAgentFindings(threads)}
                        agentListening={agentListening}
                        agentCalled={agentCalled}
                        agentReachable={agentReachable}
                        callFailed={callFailed}
                        onRequestReview={() => requestReview.mutate()}
                        prUrl={githubDetails?.prUrl ?? null}
                        onOpenDiff={() => review.setMode('diff')}
                      />
                    )}
                    {!waitingFor && (
                      <FlowPage
                        diff={diff}
                        info={info}
                        sessionId={sessionId}
                        threads={threads}
                        unreadAnswers={unreadAnswers}
                        tours={tours}
                        queue={queue}
                        viewedFiles={reviewedFiles}
                        githubDetails={githubDetails}
                        githubDetailsLoading={githubDetailsLoading}
                        theme={theme}
                        commentActions={commentActions}
                        reviewInProgress={info.review?.state === 'reviewing'}
                        pullNote={pullNote}
                        onOpenInDiff={review.openInDiff}
                        flowReview={flowReview}
                        leaving={head.updating}
                        onOpenDiff={() => review.setMode('diff')}
                        onOpenNotShown={openNotShown}
                        onRequestReview={readOnly ? undefined : () => requestReview.mutate()}
                        onBriefShown={setBriefShown}
                      />
                    )}
                  </>
                ) : (
                  <>
                    {activeTour && (
                      <TourStepper
                        tour={activeTour}
                        stepIndex={activeStepIndex}
                        onStepChange={handleTourStepChange}
                      />
                    )}
                    <div className="relative flex flex-1 overflow-hidden">
                      <Sidebar
                        files={orderedDiff?.files || []}
                        activeFile={activeFile}
                        reviewedFiles={reviewedFiles}
                        commentCountsByFile={commentCountsByFile}
                        notShownPaths={notShownPaths}
                        startAtNotShown={startAtNotShown}
                        onFileClick={handleSidebarFileClick}
                        onCommentedFileClick={handleSidebarCommentedFileClick}
                        reviewOrder={
                          activeTour && activeTour.steps.length > 0
                            ? {
                                stops: tourStops,
                                enabled: reviewOrderEnabled,
                                onToggle: () => setReviewOrderEnabled(prev => !prev),
                              }
                            : undefined
                        }
                      />
                      <div className="relative flex flex-1 min-w-0">
                        {orderedDiff ? (
                          <DiffView
                            diff={orderedDiff}
                            viewMode={shownViewMode(viewMode, narrow)}
                            theme={theme}
                            collapsedFiles={collapsedFiles}
                            onToggleCollapse={handleToggleCollapse}
                            reviewedFiles={reviewedFiles}
                            onReviewedChange={handleReviewedChange}
                            onActiveFileChange={handleActiveFileFromScroll}
                            handle={diffViewRef}
                            threads={threads}
                            commentsEnabled={reviewsEnabled}
                            commentActions={commentActions}
                            onAddThread={handleAddThread}
                            pendingSelection={pendingSelection}
                            onPendingSelectionChange={setPendingSelection}
                            focusRangesByFile={focusRangesByFile}
                            tourMarksByFile={tourMarksByFile}
                            activeStepIndex={activeStepIndex}
                            onTourMarkClick={handleTourStepChange}
                          />
                        ) : null}
                        <AnswerBubble
                          alerts={answerAlerts.alerts}
                          onGo={handleGoToAnswer}
                          onDismiss={answerAlerts.dismiss}
                        />
                      </div>
                    </div>
                  </>
                )}
                {shortcuts}
              </div>
            </AgentCallFailedContext.Provider>
          </AgentReachableContext.Provider>
        </AgentCalledContext.Provider>
      </AgentListeningContext.Provider>
    </SessionLimits>
  )
}
