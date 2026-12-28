import { useEffect } from 'react'

/**
 * How often the screen is looked at without a scroll. The reader can reach an answer by opening
 * another screen of the flow or a collapsed file, and no event tells of that.
 */
const CHECK_MS = 1000

export function tabHidden(): boolean {
  return document.visibilityState === 'hidden'
}

/** While `active`, calls `check` whenever what the reader sees may have changed, and never while the tab is hidden. */
export function useScreenCheck(active: boolean, check: () => void): void {
  useEffect(() => {
    if (!active) {
      return
    }

    let frame = 0

    function look() {
      frame = 0
      if (!tabHidden()) {
        check()
      }
    }

    function schedule() {
      frame ||= requestAnimationFrame(look)
    }

    document.addEventListener('scroll', schedule, { capture: true, passive: true })
    document.addEventListener('visibilitychange', schedule)
    const timer = setInterval(schedule, CHECK_MS)
    return () => {
      clearInterval(timer)
      document.removeEventListener('scroll', schedule, { capture: true })
      document.removeEventListener('visibilitychange', schedule)
      if (frame) {
        cancelAnimationFrame(frame)
      }
    }
  }, [active, check])
}
