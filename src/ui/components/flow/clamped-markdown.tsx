import { useEffect, useId, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { clampedHeight, exceedsClamp } from '../../lib/clamp.js'
import { cn } from '../../lib/cn.js'
import { MarkdownContent } from '../layout/markdown-content.js'

/** The last line fades out, so a cut-off comment does not read as one that ends there. */
const FADE = 'linear-gradient(to bottom, black 70%, transparent)'

interface ClampedMarkdownProps {
  content: string
  /** How many lines of plain text show before the rest is cut off; four by default. */
  lines?: number
  /** What the toggle says while the rest is cut off. */
  moreLabel?: string
  className?: string
}

/**
 * Markdown cut to a few lines, with a toggle to show the rest. The toggle is there only when the
 * content is really taller than the clamp, which is measured again whenever its size changes.
 */
export function ClampedMarkdown(props: ClampedMarkdownProps) {
  const { content, lines = 4, moreLabel = 'Show more', className } = props
  const contentRef = useRef<HTMLDivElement>(null)
  const clamped = useExceedsClamp(contentRef, lines)
  const [expanded, setExpanded] = useState(false)
  const regionId = useId()
  const collapsed = clamped && !expanded

  return (
    <div className={cn('flex flex-col gap-1 min-w-0', className)}>
      <div
        id={regionId}
        className="overflow-x-auto overflow-y-hidden"
        style={
          collapsed
            ? { maxHeight: clampedHeight(lines), maskImage: FADE, WebkitMaskImage: FADE }
            : undefined
        }
        // A link in the cut-off part can take keyboard focus, so focus inside shows the whole comment.
        onFocus={() => setExpanded(true)}
        data-testid="post-comment-body"
      >
        <div ref={contentRef}>
          <MarkdownContent content={content} />
        </div>
      </div>
      {clamped && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={() => setExpanded(value => !value)}
          className="self-start text-xs font-medium text-accent hover:text-accent-hover cursor-pointer"
        >
          {expanded ? 'Show less' : moreLabel}
        </button>
      )}
    </div>
  )
}

/** Whether the element's content is taller than the clamp, measured on mount and on every resize. */
function useExceedsClamp(ref: RefObject<HTMLElement | null>, lines: number): boolean {
  const [exceeds, setExceeds] = useState(false)

  useEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    // oxlint-disable-next-line func-style -- an arrow keeps the narrowing of `element` above
    const measure = () => setExceeds(exceedsClamp(element, lines))
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, lines])

  return exceeds
}
