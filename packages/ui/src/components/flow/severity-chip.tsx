import { cn } from '../../lib/cn';

interface SeverityChipProps {
  severity: string | null;
  /** The label's position among the session's severities, most severe first. */
  rank: number;
  children?: React.ReactNode;
  className?: string;
}

/** Nothing for a finding without a label: it shows no chip. */
export function SeverityChip(props: SeverityChipProps) {
  const { severity, rank, children, className } = props;
  if (severity === null) {
    return null;
  }
  return (
    <span className={cn('inline-flex items-center text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap shrink-0', severityClass(rank), className)}>
      {children ?? severity}
    </span>
  );
}

function severityClass(rank: number): string {
  if (rank === 0) {
    return 'bg-deleted/15 text-deleted';
  }
  if (rank === 1) {
    return 'bg-modified/15 text-modified';
  }
  return 'bg-bg-tertiary text-text-secondary';
}
