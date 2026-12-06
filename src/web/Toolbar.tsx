import { useEffect, useState } from 'react';
import type { Filters, ScoreOption, Source } from './data';

type Props = {
  filters: Filters; sources: Source[]; scores: ScoreOption[]; status: string;
  onChange(next: Partial<Filters>): void;
};

const field = 'min-h-11 sm:min-h-9 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900';
const segment = (active: boolean) => `min-h-11 sm:min-h-8 rounded-md px-1.5 sm:px-3 text-sm font-medium ${active ? 'bg-brand-700 text-white shadow-sm' : 'text-slate-700 hover:bg-white'}`;
const label = 'flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-600';

/** One compact row (status incl. favorites, search, sort) plus a disclosure for source, kind and direction. */
export function Toolbar({ filters, sources, scores, status, onChange }: Props) {
  const [titleDraft, setTitleDraft] = useState(filters.title);
  const [open, setOpen] = useState(false);
  // Search applies after a short pause; typing never triggers a request per keystroke.
  useEffect(() => {
    const next = titleDraft.trim();
    if (next === filters.title) return;
    const timer = window.setTimeout(() => onChange({ title: next }), 400);
    return () => window.clearTimeout(timer);
  }, [titleDraft]);
  const sortValue = filters.sort === 'score' ? `score:${filters.scoreId}` : filters.sort;
  const sourceLabel = sources.find(source => source.id === filters.source)?.title?.trim() || 'Unbekannte Quelle';
  const activeCount = [filters.source, filters.feedback, filters.kind, filters.direction === 'asc' ? 'asc' : ''].filter(Boolean).length;
  const readOptions: [Filters['read'], string][] = [['unread', 'Ungelesen'], ['all', 'Alle'], ['read', 'Gelesen'], ['favorites', '★ Favoriten']];
  return <section aria-label="Filter und Sortierung" className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Status" className="flex shrink-0 rounded-lg bg-slate-200/70 p-1">
        {readOptions.map(([value, text]) => <button key={value} type="button" aria-pressed={filters.read === value} className={segment(filters.read === value)} onClick={() => onChange({ read: value })}>{text}</button>)}
      </div>
      <select aria-label="Sortierung" value={sortValue} onChange={event => {
        const value = event.target.value;
        if (value.startsWith('score:')) onChange({ sort: 'score', scoreId: value.slice('score:'.length) });
        else onChange({ sort: value as 'date' | 'title', scoreId: '' });
      }} className={`${field} w-auto max-w-[8.5rem] shrink-0`}>
        <option value="date">Datum</option><option value="title">Titel</option>
        {scores.map(score => <option key={score.id} value={`score:${score.id}`}>Bewertung: {score.name}</option>)}
      </select>
      <input type="search" aria-label="Titel suchen" maxLength={200} value={titleDraft} onChange={event => setTitleDraft(event.target.value)} placeholder="Titel suchen…"
        className={`${field} min-w-[9rem] flex-1`} />
      <button type="button" aria-expanded={open} aria-controls="filter-panel" onClick={() => setOpen(value => !value)}
        className="min-h-11 sm:min-h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-brand-800 hover:bg-brand-50">
        Filter{activeCount > 0 && <span className="ml-1.5 rounded-full bg-brand-700 px-1.5 text-xs text-white">{activeCount}</span>}
      </button>
    </div>
    {open && <div id="filter-panel" className="grid grid-cols-1 gap-2 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200 sm:grid-cols-4">
      <label className={label}>Quelle
        <select value={filters.source} onChange={event => onChange({ source: event.target.value })} className={field}>
          <option value="">Alle Quellen</option>
          {[...sources].sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '')).map(source => <option key={source.id} value={source.id}>{source.title?.trim() || 'Unbenannte Quelle'}</option>)}
        </select>
      </label>
      <label className={label}>Art
        <select value={filters.kind} onChange={event => onChange({ kind: event.target.value as Filters['kind'] })} className={field}>
          <option value="">Alle</option><option value="article">Artikel</option><option value="video">Videos</option>
        </select>
      </label>
      <label className={label}>Eigenes Feedback
        <select value={filters.feedback} onChange={event => onChange({ feedback: event.target.value as Filters['feedback'] })} className={field}>
          <option value="">Alle</option><option value="with">Mit Feedback</option><option value="without">Ohne Feedback</option>
        </select>
      </label>
      <label className={label}>Richtung
        <select value={filters.direction} onChange={event => onChange({ direction: event.target.value as Filters['direction'] })} className={field}>
          <option value="desc">Absteigend</option><option value="asc">Aufsteigend</option>
        </select>
      </label>
    </div>}
    {filters.source && <button type="button" onClick={() => onChange({ source: '' })} aria-label={`Quellenfilter entfernen: ${sourceLabel}`}
      className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg bg-brand-100 px-3 text-left text-sm text-brand-900 hover:bg-brand-200 sm:min-h-8">
      <span className="min-w-0 wrap-anywhere">Quelle: {sourceLabel}</span><span aria-hidden="true">×</span>
    </button>}
    {status && <p role="status" aria-live="polite" className="text-sm text-slate-600">{status}</p>}
  </section>;
}
