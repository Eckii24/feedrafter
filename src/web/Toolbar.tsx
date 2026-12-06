import { useEffect, useState } from 'react';
import type { Filters, ScoreOption, Source } from './data';
import type { TagRef } from './TagPicker';

type Props = {
  filters: Filters; sources: Source[]; tags: TagRef[]; categories: TagRef[]; scores: ScoreOption[]; status: string;
  onChange(next: Partial<Filters>): void;
};

const field = 'min-h-11 sm:min-h-9 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900';
const segment = (active: boolean) => `min-h-11 sm:min-h-8 rounded-md px-1.5 sm:px-3 text-sm font-medium ${active ? 'bg-brand-700 text-white shadow-sm' : 'text-slate-700 hover:bg-white'}`;
const collator = new Intl.Collator('de');
/** Active entries by label; a selected archived entry stays listed so the select keeps its value. */
const choices = (items: TagRef[], selected: string) => items.filter(item => !item.archivedAt || item.id === selected).sort((a, b) => collator.compare(a.label, b.label));
const label = 'flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-600';

/** One compact row (status incl. favorites, search, sort) plus a disclosure for source, kind and direction. */
export function Toolbar({ filters, sources, tags, categories, scores, status, onChange }: Props) {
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
  const withState = { with: 'mit', without: 'ohne' } as const;
  // One removable chip per active filter; the order follows the filter panel.
  const chips: { key: string; name: string; value: string; clear: Partial<Filters> }[] = [
    ...(filters.source ? [{ key: 'source', name: 'Quelle', value: sources.find(source => source.id === filters.source)?.title?.trim() || 'Unbekannte Quelle', clear: { source: '' } }] : []),
    ...(filters.tag ? [{ key: 'tag', name: 'Schlagwort', value: tags.find(tag => tag.id === filters.tag)?.label || 'Unbekanntes Schlagwort', clear: { tag: '' } }] : []),
    ...(filters.category ? [{ key: 'category', name: 'Kategorie', value: categories.find(category => category.id === filters.category)?.label || 'Unbekannte Kategorie', clear: { category: '' } }] : []),
    ...(filters.kind ? [{ key: 'kind', name: 'Art', value: filters.kind === 'video' ? 'Video' : 'Artikel', clear: { kind: '' as const } }] : []),
    ...(filters.summary ? [{ key: 'summary', name: 'Zusammenfassung', value: withState[filters.summary], clear: { summary: '' as const } }] : []),
    ...(filters.feedback ? [{ key: 'feedback', name: 'Feedback', value: withState[filters.feedback], clear: { feedback: '' as const } }] : []),
  ];
  const activeCount = chips.length + (filters.direction === 'asc' ? 1 : 0);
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
      <label className={label}>Schlagwort
        <select value={filters.tag} onChange={event => onChange({ tag: event.target.value })} className={field}>
          <option value="">Alle Schlagwörter</option>
          {choices(tags, filters.tag).map(tag => <option key={tag.id} value={tag.id}>{tag.label}{tag.archivedAt ? ' (archiviert)' : ''}</option>)}
        </select>
      </label>
      <label className={label}>Kategorie
        <select value={filters.category} onChange={event => onChange({ category: event.target.value })} className={field}>
          <option value="">Alle Kategorien</option>
          {choices(categories, filters.category).map(category => <option key={category.id} value={category.id}>{category.label}{category.archivedAt ? ' (archiviert)' : ''}</option>)}
        </select>
      </label>
      <label className={label}>Art
        <select value={filters.kind} onChange={event => onChange({ kind: event.target.value as Filters['kind'] })} className={field}>
          <option value="">Alle</option><option value="article">Artikel</option><option value="video">Videos</option>
        </select>
      </label>
      <label className={label}>Zusammenfassung
        <select value={filters.summary} onChange={event => onChange({ summary: event.target.value as Filters['summary'] })} className={field}>
          <option value="">Alle</option><option value="with">Mit Zusammenfassung</option><option value="without">Ohne Zusammenfassung</option>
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
    {chips.length > 0 && <ul aria-label="Aktive Filter" className="flex flex-wrap gap-2">
      {chips.map(chip => <li key={chip.key} className="min-w-0 max-w-full"><button type="button" onClick={() => onChange(chip.clear)} aria-label={`Filter entfernen: ${chip.name} ${chip.value}`}
        className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg bg-brand-100 px-3 text-left text-sm text-brand-900 hover:bg-brand-200 sm:min-h-8">
        <span className="min-w-0 wrap-anywhere">{chip.name}: {chip.value}</span><span aria-hidden="true">×</span>
      </button></li>)}
    </ul>}
    {status && <p role="status" aria-live="polite" className="text-sm text-slate-600">{status}</p>}
  </section>;
}
