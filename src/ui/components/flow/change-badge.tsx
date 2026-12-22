import type { FlowItemChange } from '../../lib/flow-items.js';
import { cn } from '../../lib/cn.js';
import { Badge } from '../ui/badge.js';

const STYLES: Record<FlowItemChange, string> = {
  new: 'bg-accent/15 text-accent',
  changed: 'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-200',
};

/** Marks an item that is new or changed since the review was updated for a newer head. */
export function ChangeBadge(props: { change: FlowItemChange; className?: string }) {
  return (
    <Badge className={cn('font-medium', STYLES[props.change], props.className)}>
      <span data-testid="change-badge">{props.change}</span>
    </Badge>
  );
}
