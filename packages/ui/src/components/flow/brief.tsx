import { useState } from 'react';
import type { FlowItemKind } from '../../lib/flow-items';
import type { GroupSummary } from '../../lib/file-groups';
import { cn } from '../../lib/cn';
import { ChevronIcon } from '../icons/chevron-icon';
import { SeverityChip } from './severity-chip';

interface BriefProps {
  title: string;
  /** The first paragraph of the pull request's description; empty without one. */
  summary: string;
  files: number;
  linesChanged: number;
  severityCounts: { severity: string | null; count: number }[];
  severities: string[];
  findings: number;
  decisions: number;
  interfaces: number;
  groups: GroupSummary[];
  onStart: (kind: FlowItemKind) => void;
  onOpenFile: (path: string) => void;
}

const PREVIEW_FILES = 3;

export function Brief(props: BriefProps) {
  const {
    title, summary, files, linesChanged, severityCounts, severities, findings, decisions, interfaces, groups, onStart, onOpenFile,
  } = props;
  const rankOf = (severity: string | null) => (severity === null ? severities.length : severities.indexOf(severity));

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-text-secondary">Brief</div>
        <h1 className="text-3xl font-bold leading-tight text-text break-words">{title}</h1>
        {summary && <p className="max-w-[64ch] text-base text-text-secondary">{summary}</p>}
        <div className="text-sm text-text-secondary">
          {plural(files, 'file')} · {linesChanged.toLocaleString('en-US')} line{linesChanged === 1 ? '' : 's'} changed
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold text-text-secondary">Look at these first</h2>
        <div className="flex flex-wrap gap-3">
          <EntryCard
            step={1}
            title={plural(findings, 'finding')}
            text="Each with the code it is about. Keep it for the PR or dismiss it."
            onStart={findings > 0 ? () => onStart('finding') : undefined}
          >
            {severityCounts.some(entry => entry.severity !== null) && (
              <span className="flex flex-wrap gap-1.5">
                {severityCounts.map(entry => (
                  <SeverityChip key={entry.severity ?? ''} severity={entry.severity} rank={rankOf(entry.severity)}>
                    {entry.count} {entry.severity}
                  </SeverityChip>
                ))}
              </span>
            )}
          </EntryCard>
          <EntryCard
            step={2}
            title={plural(decisions, 'decision')}
            text="Choices in the control flow that change behaviour. Agree, or question the author."
            onStart={decisions > 0 ? () => onStart('decision') : undefined}
          />
          <EntryCard
            step={3}
            title={plural(interfaces, 'interface change')}
            text="Exported signatures, API routes and shared types, shown before and after."
            onStart={interfaces > 0 ? () => onStart('interface') : undefined}
          />
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
          <h2 className="grow text-sm font-semibold text-text-secondary">Everything in the change, by purpose</h2>
          <span className="text-xs text-text-secondary">Open a group only when you want the diff</span>
        </div>
        <ul className="border border-border rounded-lg bg-bg-secondary overflow-hidden divide-y divide-border" aria-label="Groups">
          {groups.map(group => (
            <GroupRow key={group.title} group={group} rankOf={rankOf} onOpenFile={onOpenFile} />
          ))}
        </ul>
      </section>
    </div>
  );
}

interface EntryCardProps {
  step: number;
  title: string;
  text: string;
  /** Absent when there is nothing to start: the card is then muted and does nothing. */
  onStart?: () => void;
  children?: React.ReactNode;
}

function EntryCard(props: EntryCardProps) {
  const { step, title, text, onStart, children } = props;
  const content = (
    <>
      <span className="text-xs text-text-secondary">Step {step}</span>
      <span className="text-xl font-bold">{title}</span>
      {children}
      <span className="text-sm text-text-secondary">{text}</span>
    </>
  );
  const cardClass = 'flex flex-col gap-2 p-5 min-h-11 grow basis-60 rounded-lg border text-left';
  if (!onStart) {
    return (
      <div className={cn(cardClass, 'border-border bg-bg text-text-muted opacity-60')} aria-disabled="true">
        {content}
      </div>
    );
  }
  return (
    <button type="button" className={cn(cardClass, 'border-accent bg-accent/5 text-text hover:bg-accent/10 cursor-pointer')} onClick={onStart}>
      {content}
      <span className="mt-1 font-semibold text-accent">Start here →</span>
    </button>
  );
}

interface GroupRowProps {
  group: GroupSummary;
  rankOf: (severity: string | null) => number;
  onOpenFile: (path: string) => void;
}

function GroupRow(props: GroupRowProps) {
  const { group, rankOf, onOpenFile } = props;
  const [expanded, setExpanded] = useState(group.hasFinding);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? group.files : group.files.slice(0, PREVIEW_FILES);

  return (
    <li className="flex flex-col">
      <button
        type="button"
        className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 text-left hover:bg-hover cursor-pointer"
        aria-expanded={expanded}
        onClick={() => setExpanded(prev => !prev)}
      >
        <ChevronIcon expanded={expanded} />
        <span className="grow font-semibold text-text break-words">{group.title}</span>
        {group.hasFinding ? (
          group.severities.map(severity => (
            <SeverityChip key={severity ?? ''} severity={severity} rank={rankOf(severity)} />
          ))
        ) : (
          <span className="text-xs text-added">No findings</span>
        )}
        <span className="text-xs text-text-secondary">
          {plural(group.lines, 'line')} · {plural(group.files.length, 'file')}
        </span>
      </button>
      {expanded && (
        <ul className="flex flex-col pb-3 pl-12 pr-5 font-mono text-xs leading-7 text-text-secondary">
          {shown.map(path => (
            <li key={path} className="min-w-0">
              <button
                type="button"
                className="text-left break-all hover:text-accent cursor-pointer"
                onClick={() => onOpenFile(path)}
              >
                {dirname(path)}<span className="text-text">{basename(path)}</span>
              </button>
            </li>
          ))}
          {!showAll && group.files.length > PREVIEW_FILES && (
            <li>
              <button type="button" className="font-sans text-accent hover:text-accent-hover cursor-pointer" onClick={() => setShowAll(true)}>
                … {plural(group.files.length - PREVIEW_FILES, 'more file')}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;
}

function dirname(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash + 1);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}
