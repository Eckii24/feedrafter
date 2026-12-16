import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Article } from '../../lib/api';
import { bandRange, type ScoreBand, type ScoreThresholds } from '../../../shared/grouping';
import type { Filters } from './filters';
import type { Group, GroupEntry } from './grouped';
import { ChevronIcon } from '../../lib/icons';
import { dotTone } from './score-colors';
import { dayLabel } from '../../lib/format';

const noneText: Record<'category' | 'source' | 'tag', string> = { category: 'Ohne Kategorie', source: 'Ohne Quelle', tag: 'Ohne Schlagwörter' };
// The same colours as the score dots and badges of the rows: the colour of the band's lowest value.
const bandDot = (band: ScoreBand, thresholds: ScoreThresholds, invert: boolean) => band === 'none' ? 'ring-1 ring-inset ring-slate-400' : dotTone(bandRange(band)[0], thresholds, invert);

export function groupLabel(by: Filters['group'], group: Group): string {
  if (by === 'score') {
    if (group.id === 'none') return 'Ohne Wert';
    const [min, max] = bandRange(group.id as Exclude<ScoreBand, 'none'>);
    return `${min}–${max === null ? 100 : max - 1}`;
  }
  if (by === 'day') return group.id ? dayLabel(group.id) : 'Ohne Datum';
  if (group.id === null) return noneText[by as keyof typeof noneText];
  return group.label?.trim() || (by === 'source' ? 'Unbenannte Quelle' : 'Ohne Namen');
}

// Score groups are bands of ten since `score10`; the former colour-band choices do not carry over.
const storageKey = (filters: Filters) => `feedrafter.groups.collapsed.${filters.group === 'score' ? `score10.${filters.groupScoreId}` : filters.group}`;
function readCollapsed(key: string): Set<string> {
  try { const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]'); return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []); }
  catch { return new Set(); }
}

/**
 * Which groups are collapsed, per grouping and device. New groups start open; the choice survives reloads, so a
 * group the reader is not interested in stays closed.
 */
export function useCollapsedGroups(filters: Filters) {
  const key = storageKey(filters);
  const [state, setState] = useState(() => ({ key, collapsed: readCollapsed(key) }));
  // Switching the grouping reads that grouping's choice (adjusted while rendering, so no frame shows the old one).
  if (state.key !== key) setState({ key, collapsed: readCollapsed(key) });
  function set(next: Set<string>) {
    setState({ key, collapsed: next });
    try { localStorage.setItem(key, JSON.stringify([...next].slice(-500))); } catch { /* storage blocked: applies until reload */ }
  }
  return {
    collapsed: state.key === key ? state.collapsed : readCollapsed(key),
    toggle(group: string) { const next = new Set(state.collapsed); if (next.has(group)) next.delete(group); else next.add(group); set(next); },
    setAll(groups: string[], collapsed: boolean) { set(collapsed ? new Set([...state.collapsed, ...groups]) : new Set([...state.collapsed].filter(item => !groups.includes(item)))); },
  };
}

type Props = {
  filters: Filters; thresholds: ScoreThresholds; invert: boolean; groups: Group[]; entries: Record<string, GroupEntry>; collapsed: Set<string>; online: boolean;
  onToggle(key: string): void; onLoad(key: string, more?: boolean): void;
  renderRow(article: Article, groupKey: string): ReactNode;
};

/** The grouped reader list: one collapsible card per group, its header sticky below the app header. */
export function GroupedList({ filters, thresholds, invert, groups, entries, collapsed, online, onToggle, onLoad, renderRow }: Props) {
  return <div className="mt-2 space-y-3">
    {groups.filter(group => group.count > 0).map(group => <GroupSection key={group.key} group={group} label={groupLabel(filters.group, group)} band={filters.group === 'score' ? bandDot(group.id as ScoreBand, thresholds, invert) : null}
      entry={entries[group.key]} open={!collapsed.has(group.key)} online={online} onToggle={() => onToggle(group.key)} onLoad={onLoad} renderRow={renderRow} />)}
  </div>;
}

function GroupSection({ group, label, band, entry, open, online, onToggle, onLoad, renderRow }: {
  group: Group; label: string; band: string | null; entry: GroupEntry | undefined; open: boolean; online: boolean;
  onToggle(): void; onLoad(key: string, more?: boolean): void; renderRow(article: Article, groupKey: string): ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  // Open groups load their articles once they come near the viewport, so many groups cost no requests up front.
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !open) return;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') { setSeen(true); return; }
    const observer = new IntersectionObserver(items => { if (items.some(item => item.isIntersecting)) setSeen(true); }, { rootMargin: '600px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen, open]);
  useEffect(() => { if (seen && open && !entry) onLoad(group.key); }, [seen, open, entry, group.key, onLoad]);

  const id = `group-${group.key.replace(/[^a-zA-Z0-9-]/g, '-')}`;
  const shown = entry?.items.length ?? 0;
  const rest = Math.max(0, group.count - shown);
  return <section ref={ref} aria-labelledby={`${id}-heading`} data-group-key={group.key} className="overflow-clip rounded-xl border border-slate-200 bg-surface shadow-sm">
    <h3 id={`${id}-heading`} className="sticky top-15 z-10 border-b border-slate-200 bg-surface">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}
        className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm font-semibold text-slate-900 hover:bg-slate-50">
        <span aria-hidden="true" className={`text-slate-500 transition-transform ${open ? 'rotate-90' : ''}`}><ChevronIcon /></span>
        {band && <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${band}`} />}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium tabular-nums text-slate-600"><span className="sr-only">, </span>{group.count}<span className="sr-only"> Artikel</span></span>
      </button>
    </h3>
    {open && <div id={id} className="-mt-px">
      {shown > 0 && <ul>{entry!.items.map(item => renderRow(item, group.key))}</ul>}
      {(!entry || (entry.loading && shown === 0)) && <p role="status" className="px-4 py-3 text-sm text-slate-500">Lädt…</p>}
      {entry?.error && <p role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-red-800">
        Nicht geladen: {entry.error}
        <button type="button" disabled={!online} onClick={() => onLoad(group.key, shown > 0)} className="min-h-11 rounded-lg px-2 font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50 sm:min-h-8">Erneut versuchen</button>
      </p>}
      {shown > 0 && entry?.nextCursor && !entry.error && <div className="border-t border-slate-200 p-2">
        <button type="button" disabled={!online || entry.loading} onClick={() => onLoad(group.key, true)}
          className="min-h-11 w-full rounded-lg text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50 sm:min-h-9">
          {entry.loading ? 'Lädt…' : `Weitere laden${rest ? ` (${rest})` : ''}`}
        </button>
      </div>}
    </div>}
  </section>;
}
