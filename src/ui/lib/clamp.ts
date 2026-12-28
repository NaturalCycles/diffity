/** The height of a line of clamped Markdown, which is set in `text-sm`, in pixels. */
const LINE_HEIGHT = 20

export function clampedHeight(lines: number): number {
  return lines * LINE_HEIGHT
}

/** Whether the content is taller than the clamp, so that part of it is cut off while collapsed. */
export function exceedsClamp(content: HTMLElement, lines: number): boolean {
  return content.scrollHeight > clampedHeight(lines) + 1
}
