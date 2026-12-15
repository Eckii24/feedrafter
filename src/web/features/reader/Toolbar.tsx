import { useEffect, useRef, useState } from 'react';
import { sameFilters, type Filters, type ReaderView, type ScoreOption, type Source } from './data';
import { MailIcon, MailOpenIcon } from '../../lib/icons';
import { FilterConditions, readText } from './FilterConditions';
import { sinceText } from './filters';
import { ViewSettings } from './ViewSettings';
import type { TagRef } from '../../lib/TagPicker';
import type { ListLayout } from '../../../shared/list-layout';

type Props = {
  filters: Filters; views: ReaderView[]; viewId: string | null; online: boolean;
  sources: Source[]; tags: TagRef[]; categories: TagRef[]; scores: ScoreOption[]; status: string;
  onChange(next: Partial<Filters>): void;
  /** A view was created or overwritten; `id` is the view now in use. */
  onViewsChanged(id: string | null): void;
  /** Bumped from outside (the sidebar) to open the panel and focus a field: the view name or the new view's name. */
  editRequest: { n: number; focus: 'view-name' | 'new-view-name' | 'filter-sort' };
  /** The filter panel is opened and closed from the sidebar. */
  open: boolean; onOpenChange(open: boolean): void;
  /** Reports how many filters are active (the sidebar's badge). */
  onActiveCount(count: number): void;
  /** Default row layout, the start of a view's own one. */
  defaultLayout: ListLayout;
};

const field = 'min-h-11 sm:min-h-9 w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-2.5 text-sm text-slate-900';
const label = 'flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-600';

/** Search and a disclosure with the view settings, sorting, grouping and the conditions; active filters as chips. Saved views live in the sidebar. */
export function Toolbar({ filters, views, viewId, online, sources, tags, categories, scores, status, onChange, onViewsChanged, editRequest, open, onOpenChange, onActiveCount, defaultLayout }: Props) {
  const [titleDraft, setTitleDraft] = useState(filters.q);
  // Focused after the panel has rendered, also when it was closed before the request.
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  // The filters when the panel opened: "Abbrechen" returns to them (unsaved view edits are dropped with the panel).
  const snapshot = useRef(filters);
  useEffect(() => { if (open) snapshot.current = filters; }, [open]);
  // Only requests made while mounted count; a remount (back from the settings) must not replay an old one.
  const handled = useRef(editRequest.n);
  useEffect(() => {
    if (editRequest.n === handled.current) return;
    handled.current = editRequest.n;
    onOpenChange(true);
    setFocusTarget(editRequest.focus);
  }, [editRequest]);
  useEffect(() => {
    if (!focusTarget || !open) return;
    document.getElementById(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget, open]);
  // A view or a reset can change the search from outside; the field follows.
  useEffect(() => { setTitleDraft(draft => draft.trim() === filters.q ? draft : filters.q); }, [filters.q]);
  // Search applies after a short pause; typing never triggers a request per keystroke.
  useEffect(() => {
    const next = titleDraft.trim();
    if (next === filters.q) return;
    const timer = window.setTimeout(() => onChange({ q: next }), 400);
    return () => window.clearTimeout(timer);
  }, [titleDraft]);
  const sortValue = filters.sort === 'score' ? `score:${filters.scoreId}` : filters.sort;
  const withState = { with: 'mit', without: 'ohne' } as const;
  const activeView = views.find(view => sameFilters(view.filters, filters));
  const sourceLabel = (id: string) => sources.find(source => source.id === id)?.title?.trim() || 'Unbekannte Quelle';
  // One removable chip per active filter value; the order follows the filter panel.
  const sortName = filters.sort === 'score' ? `Bewertung ${scores.find(score => score.id === filters.scoreId)?.name ?? ''}`.trim() : filters.sort === 'title' ? 'Titel' : 'Datum';
  const chips: { key: string; name: string; value: string; clear: Partial<Filters> }[] = [
    // Status and sorting show in the view row; they need a chip only when no view matches.
    ...(!activeView && filters.read !== 'unread' ? [{ key: 'read', name: 'Status', value: readText[filters.read], clear: { read: 'unread' as const } }] : []),
    ...(!activeView && filters.bookmark ? [{ key: 'bookmark', name: 'Lesezeichen', value: withState[filters.bookmark], clear: { bookmark: '' as const } }] : []),
    ...(!activeView && (filters.sort !== 'date' || filters.direction !== 'desc') ? [{ key: 'sort', name: 'Sortierung', value: `${sortName} ${filters.direction === 'asc' ? '↑' : '↓'}`, clear: { sort: 'date' as const, scoreId: '', direction: 'desc' as const } }] : []),
    ...filters.sources.map(id => ({ key: `source:${id}`, name: 'Quelle', value: sourceLabel(id), clear: { sources: filters.sources.filter(item => item !== id) } })),
    ...filters.tags.map(id => ({ key: `tag:${id}`, name: 'Schlagwort', value: tags.find(tag => tag.id === id)?.label || 'Unbekanntes Schlagwort', clear: { tags: filters.tags.filter(item => item !== id) } })),
    ...filters.categories.map(id => ({ key: `category:${id}`, name: 'Kategorie', value: categories.find(category => category.id === id)?.label || 'Unbekannte Kategorie', clear: { categories: filters.categories.filter(item => item !== id) } })),
    ...(filters.kind ? [{ key: 'kind', name: 'Art', value: filters.kind === 'video' ? 'Video' : 'Artikel', clear: { kind: '' as const } }] : []),
    ...(filters.summary ? [{ key: 'summary', name: 'Zusammenfassung', value: withState[filters.summary], clear: { summary: '' as const } }] : []),
    ...(filters.feedback ? [{ key: 'feedback', name: 'Feedback', value: withState[filters.feedback], clear: { feedback: '' as const } }] : []),
    ...(filters.minScoreId && filters.minScore !== null ? [{ key: 'minScore', name: scores.find(score => score.id === filters.minScoreId)?.name ?? 'Bewertung', value: `≥ ${filters.minScore}`, clear: { minScoreId: '', minScore: null } }] : []),
    ...(filters.title ? [{ key: 'title', name: 'Titel', value: filters.title, clear: { title: '' } }] : []),
    ...(filters.since ? [{ key: 'since', name: 'Zeitraum', value: sinceText[filters.since], clear: { since: '' as const } }] : []),
  ];
  const activeCount = chips.length;
  useEffect(() => { onActiveCount(activeCount); }, [activeCount]);
  // Every chip at once; the list filters are emptied instead of merging the per-ID clears.
  const resetAll: Partial<Filters> = Object.assign({}, ...chips.map(chip => chip.clear), { sources: [], tags: [], categories: [] });
  return <section aria-label="Filter und Sortierung" className="space-y-2">
    <div className="flex items-center gap-2">
      {/* Like FreshRSS: show read articles (open letter) and/or unread ones (closed letter); at least one stays on. */}
      <div role="group" aria-label="Lesestatus" className="flex shrink-0 gap-1">
        {([['read', 'Gelesene anzeigen', <MailOpenIcon key="read" />], ['unread', 'Ungelesene anzeigen', <MailIcon key="unread" />]] as const).map(([kind, label, icon]) => {
          const showRead = filters.read !== 'unread';
          const showUnread = filters.read !== 'read';
          const on = kind === 'read' ? showRead : showUnread;
          const other = kind === 'read' ? showUnread : showRead;
          const next = (read: boolean, unread: boolean): Filters['read'] => read && unread ? 'all' : read ? 'read' : 'unread';
          return <button key={kind} type="button" aria-pressed={on} aria-label={label} disabled={on && !other}
            title={on && !other ? `${label}: mindestens eine Art bleibt eingeblendet` : on ? `${label}: ausblenden` : `${label}: einblenden`}
            onClick={() => onChange({ read: kind === 'read' ? next(!showRead, showUnread) : next(showRead, !showUnread) })}
            className={`grid size-11 place-items-center rounded-lg border sm:size-9 ${on ? 'border-red-300 bg-red-50 text-red-600' : 'border-slate-300 bg-surface text-slate-500 hover:bg-slate-50'} disabled:cursor-default`}>{icon}</button>;
        })}
      </div>
      <input type="search" aria-label="Suchen" title="Sucht in Titel, Zusammenfassung und Text; -wort schließt aus" maxLength={200} value={titleDraft} onChange={event => setTitleDraft(event.target.value)} placeholder="Suchen…"
        className={`${field} flex-1`} />
    </div>
    {open && <div id="filter-panel" className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200 sm:grid-cols-4">
      <ViewSettings filters={filters} views={views} current={views.find(view => view.id === viewId) ?? null} online={online} scores={scores} defaultLayout={defaultLayout} onSaved={onViewsChanged} />
      <label className={label}>Sortierung
        <select id="filter-sort" value={sortValue} onChange={event => {
          const value = event.target.value;
          if (value.startsWith('score:')) onChange({ sort: 'score', scoreId: value.slice('score:'.length) });
          else onChange({ sort: value as 'date' | 'title', scoreId: '' });
        }} className={field}>
          <option value="date">Datum</option><option value="title">Titel</option>
          {scores.map(score => <option key={score.id} value={`score:${score.id}`}>Bewertung: {score.name}</option>)}
        </select>
      </label>
      <label className={label}>Richtung
        <select value={filters.direction} onChange={event => onChange({ direction: event.target.value as Filters['direction'] })} className={field}>
          <option value="desc">Absteigend</option><option value="asc">Aufsteigend</option>
        </select>
      </label>
      <label className={`${label} col-span-2 sm:col-span-1`}>Gruppierung
        <select value={filters.group === 'score' ? `score:${filters.groupScoreId}` : filters.group} onChange={event => {
          const value = event.target.value;
          if (value.startsWith('score:')) onChange({ group: 'score', groupScoreId: value.slice('score:'.length) });
          else onChange({ group: value as Filters['group'], groupScoreId: '' });
        }} className={field}>
          <option value="">Keine</option><option value="category">Kategorie</option><option value="source">Quelle</option><option value="tag">Schlagwort</option>
          {scores.map(score => <option key={score.id} value={`score:${score.id}`}>Bewertung: {score.name}</option>)}
        </select>
      </label>
      <FilterConditions filters={filters} sources={sources} tags={tags} categories={categories} scores={scores} onChange={onChange} />
      <div className="col-span-2 flex justify-end gap-2 sm:col-span-4">
        <button type="button" aria-controls="filter-panel" onClick={() => { onChange(snapshot.current); onOpenChange(false); const filter = document.getElementById('sidebar-filter'); (filter?.getClientRects().length ? filter : document.getElementById('nav-lists'))?.focus({ preventScroll: true }); }}
          className="min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 sm:min-h-9">Abbrechen</button>
        <button type="button" aria-controls="filter-panel" onClick={() => { onOpenChange(false); const filter = document.getElementById('sidebar-filter'); (filter?.getClientRects().length ? filter : document.getElementById('nav-lists'))?.focus({ preventScroll: true }); }}
          className="min-h-11 rounded-lg bg-primary px-4 text-sm font-medium text-white hover:bg-primary-hover sm:min-h-9">Fertig</button>
      </div>
    </div>}
    {chips.length > 0 && <div className="flex items-start gap-2">
      <button type="button" onClick={() => onChange(resetAll)} aria-label="Alle Filter zurücksetzen"
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-brand-200 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 sm:min-h-8">
        <span aria-hidden="true">↺</span>Alle zurücksetzen
      </button>
      <ul aria-label="Aktive Filter" className="flex min-w-0 flex-1 flex-wrap gap-2">
      {chips.map(chip => <li key={chip.key} className="min-w-0 max-w-full"><button type="button" onClick={() => onChange(chip.clear)} aria-label={`Filter entfernen: ${chip.name} ${chip.value}`}
        className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg bg-brand-100 px-3 text-left text-sm text-brand-900 hover:bg-brand-200 sm:min-h-8">
        <span className="min-w-0 wrap-anywhere">{chip.name}: {chip.value}</span><span aria-hidden="true">×</span>
      </button></li>)}
      </ul>
    </div>}
    {status && <p role="status" aria-live="polite" className="text-sm text-slate-600">{status}</p>}
  </section>;
}
