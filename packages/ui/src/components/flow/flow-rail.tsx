import type { FlowItem, FlowItemKind } from '../../lib/flow-items';
import type { FlowScreen } from '../../hooks/use-flow';
import { cn } from '../../lib/cn';
import { ChangeBadge } from './change-badge';
import { SeverityChip } from './severity-chip';

interface FlowRailProps {
  items: FlowItem[];
  screen: FlowScreen;
  currentKey: string | null;
  decided: Set<string>;
  /** The threads already on the pull request: how many, and whether their screen has been opened. */
  onPr: { count: number; read: boolean };
  /** The review was updated for a newer head, so its "What changed" screen leads the flow. */
  changes: boolean;
  onSelect: (screen: FlowScreen) => void;
}

const SECTIONS: { kind: FlowItemKind; title: string }[] = [
  { kind: 'finding', title: 'Findings' },
  { kind: 'decision', title: 'Decisions' },
  { kind: 'interface', title: 'Interface changes' },
];

const entryClass = 'flex items-start gap-2.5 w-full text-left px-2.5 py-2 rounded-lg text-sm text-text-secondary hover:bg-hover hover:text-text cursor-pointer';
const currentClass = 'bg-accent/10 text-text';
const headingClass = 'px-2.5 pt-4 pb-2 text-xs font-semibold uppercase tracking-wider text-text-secondary';

/** The flow's parts and items; on a narrow screen it sits above the item rather than beside it. */
export function FlowRail(props: FlowRailProps) {
  const { items, screen, currentKey, decided, onPr, changes, onSelect } = props;

  return (
    <nav aria-label="Review steps" className="flex flex-col gap-0.5 w-full lg:w-64 shrink-0">
      {changes && (
        <button
          type="button"
          className={cn(entryClass, screen.kind === 'changes' && currentClass)}
          aria-current={screen.kind === 'changes' ? 'step' : undefined}
          onClick={() => onSelect({ kind: 'changes' })}
        >
          What changed
        </button>
      )}
      <button
        type="button"
        className={cn(entryClass, screen.kind === 'brief' && currentClass)}
        aria-current={screen.kind === 'brief' ? 'step' : undefined}
        onClick={() => onSelect({ kind: 'brief' })}
      >
        Brief
      </button>
      {SECTIONS.map(section => {
        const inSection = items.filter(item => item.kind === section.kind);
        if (inSection.length === 0) {
          return null;
        }
        return (
          <div key={section.kind} className="flex flex-col gap-0.5">
            <div className={headingClass}>{section.title}</div>
            {inSection.map((item, index) => {
              const current = item.key === currentKey;
              const done = decided.has(item.decidedKey);
              return (
                <button
                  key={item.key}
                  type="button"
                  className={cn(entryClass, current && currentClass)}
                  aria-current={current ? 'step' : undefined}
                  onClick={() => onSelect({ kind: 'item', key: item.key })}
                >
                  {item.finding ? (
                    <SeverityChip severity={item.finding.severity} rank={item.finding.rank} />
                  ) : (
                    <span
                      aria-hidden="true"
                      className={cn(
                        'inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full text-[11px] font-semibold shrink-0',
                        done ? 'bg-added/15 text-added' : 'bg-bg-tertiary text-text-secondary',
                      )}
                    >
                      {index + 1}
                    </span>
                  )}
                  <span className="min-w-0 break-words">
                    <span className="line-clamp-2">{item.title}</span>
                    {(done || item.change) && (
                      <span className="flex flex-wrap items-center gap-1.5 mt-0.5">
                        {item.change && <ChangeBadge change={item.change} />}
                        {done && <span className="text-xs text-added">decided</span>}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
      {onPr.count > 0 && (
        <button
          type="button"
          className={cn(entryClass, 'mt-3', screen.kind === 'onPr' && currentClass)}
          aria-current={screen.kind === 'onPr' ? 'step' : undefined}
          onClick={() => onSelect({ kind: 'onPr' })}
        >
          <span className="min-w-0 break-words">
            Already on the PR · {onPr.count}
            {onPr.read && <span className="block text-xs text-added">read</span>}
          </span>
        </button>
      )}
      <div className={headingClass}>Then</div>
      <button
        type="button"
        className={cn(entryClass, screen.kind === 'post' && currentClass)}
        aria-current={screen.kind === 'post' ? 'step' : undefined}
        onClick={() => onSelect({ kind: 'post' })}
      >
        Post
      </button>
    </nav>
  );
}
