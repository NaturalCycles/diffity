/** Four lines of a comment at the size the post screen sets it in (`text-sm`, 20px lines), in pixels. */
export const CLAMPED_HEIGHT = 80;

/** Whether the content is taller than the clamp, so that part of it is cut off while collapsed. */
export function exceedsClamp(content: HTMLElement): boolean {
  return content.scrollHeight > CLAMPED_HEIGHT + 1;
}
