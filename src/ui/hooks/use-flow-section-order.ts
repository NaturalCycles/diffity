import type { FlowItemKind } from '../lib/flow-items.js';
import { DEFAULT_SECTION_ORDER } from '../lib/flow-section-order.js';
import { usePreference } from './use-preference.js';

/** The order of the flow's findings, decisions and interface changes, the same in every review. */
export function useFlowSectionOrder(): { sectionOrder: readonly FlowItemKind[]; setSectionOrder: (order: FlowItemKind[]) => void } {
  const [stored, setSectionOrder] = usePreference('flowSectionOrder');
  return { sectionOrder: stored ?? DEFAULT_SECTION_ORDER, setSectionOrder };
}
