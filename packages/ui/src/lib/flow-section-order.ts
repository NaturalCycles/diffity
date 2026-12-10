import { FLOW_SECTIONS } from '@diffity/api';
import type { FlowItemKind } from './flow-items';

/** The order of the flow's sections until the reader chooses another. */
export const DEFAULT_SECTION_ORDER: readonly FlowItemKind[] = FLOW_SECTIONS;

/**
 * Moves `kind` to index `to` among the `shown` sections. A section that is not shown keeps its
 * index in the full order, and the shown ones fill the other indexes in their new order.
 */
export function moveSection(
  order: readonly FlowItemKind[],
  shown: readonly FlowItemKind[],
  kind: FlowItemKind,
  to: number,
): FlowItemKind[] {
  if (!shown.includes(kind)) {
    return [...order];
  }
  const visible = order.filter(candidate => shown.includes(candidate) && candidate !== kind);
  visible.splice(Math.max(0, Math.min(to, visible.length)), 0, kind);
  let next = 0;
  return order.map(candidate => (shown.includes(candidate) ? visible[next++] ?? candidate : candidate));
}
