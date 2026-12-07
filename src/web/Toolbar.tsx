import { useEffect, useState, type FormEvent } from 'react';
import { mutation, request } from './api';
import { sameFilters, type Filters, type ReaderView, type ScoreOption, type Source } from './data';
import { PencilIcon } from './icons';
import { MultiSelect } from './MultiSelect';
import { ViewsEditor } from './ViewsEditor';
import type { TagRef } from './TagPicker';

type Props = {
  filters: Filters; views: ReaderView[]; viewId: string | null; online: boolean;
  sources: Source[]; tags: TagRef[]; categories: TagRef[]; scores: ScoreOption[]; status: string;
  onChange(next: Partial<Filters>): void;
  onSelectView(view: ReaderView): void;
  /** A view was created or overwritten; `id` is the view now in use. */
  onViewsChanged(id: string | null): void;
};

const field = 'min-h-11 sm:min-h-9 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900';
const segment = (active: boolean) => `min-h-11 sm:min-h-8 shrink-0 whitespace-nowrap rounded-md px-2 sm:px-3 text-sm font-medium ${active ? 'bg-brand-700 text-white shadow-sm' : 'text-slate-700 hover:bg-white'}`;
const label = 'flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-600';
const readText: Record<Filters['read'], string> = { unread: 'Ungelesen', all: 'Alle', read: 'Gelesen', favorites: '★ Favoriten' };
/** Active entries plus the selected archived ones, so a selection keeps its label. */
const choices = (items: TagRef[], selected: string[]) => items.filter(item => !item.archivedAt || selected.includes(item.id))
  .map(item => ({ id: item.id, label: item.archivedAt ? `${item.label} (archiviert)` : item.label }));

/** Saved views as one row, then sort, search and a disclosure with every filter and the save-as-view form. */
export function Toolbar({ filters, views, viewId, online, sources, tags, categories, scores, status, onChange, onSelectView, onViewsChanged }: Props) {
  const [titleDraft, setTitleDraft] = useState(filters.title);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  // A view or a reset can change the title from outside; the field follows.
  useEffect(() => { setTitleDraft(draft => draft.trim() === filters.title ? draft : filters.title); }, [filters.title]);
  // Search applies after a short pause; typing never triggers a request per keystroke.
  useEffect(() => {
    const next = titleDraft.trim();
    if (next === filters.title) return;
    const timer = window.setTimeout(() => onChange({ title: next }), 400);
    return () => window.clearTimeout(timer);
  }, [titleDraft]);
  const sortValue = filters.sort === 'score' ? `score:${filters.scoreId}` : filters.sort;
  const withState = { with: 'mit', without: 'ohne' } as const;
  const activeView = views.find(view => sameFilters(view.filters, filters));
  const sourceLabel = (id: string) => sources.find(source => source.id === id)?.title?.trim() || 'Unbekannte Quelle';
  // One removable chip per active filter value; the order follows the filter panel.
  const chips: { key: string; name: string; value: string; clear: Partial<Filters> }[] = [
    // The status shows in the view row; it needs a chip only when no view matches.
    ...(!activeView && filters.read !== 'unread' ? [{ key: 'read', name: 'Status', value: readText[filters.read], clear: { read: 'unread' as const } }] : []),
    ...filters.sources.map(id => ({ key: `source:${id}`, name: 'Quelle', value: sourceLabel(id), clear: { sources: filters.sources.filter(item => item !== id) } })),
    ...filters.tags.map(id => ({ key: `tag:${id}`, name: 'Schlagwort', value: tags.find(tag => tag.id === id)?.label || 'Unbekanntes Schlagwort', clear: { tags: filters.tags.filter(item => item !== id) } })),
    ...filters.categories.map(id => ({ key: `category:${id}`, name: 'Kategorie', value: categories.find(category => category.id === id)?.label || 'Unbekannte Kategorie', clear: { categories: filters.categories.filter(item => item !== id) } })),
    ...(filters.kind ? [{ key: 'kind', name: 'Art', value: filters.kind === 'video' ? 'Video' : 'Artikel', clear: { kind: '' as const } }] : []),
    ...(filters.summary ? [{ key: 'summary', name: 'Zusammenfassung', value: withState[filters.summary], clear: { summary: '' as const } }] : []),
    ...(filters.feedback ? [{ key: 'feedback', name: 'Feedback', value: withState[filters.feedback], clear: { feedback: '' as const } }] : []),
  ];
  const activeCount = chips.length + (filters.direction === 'asc' ? 1 : 0);
  const sourceOptions = sources.map(source => ({ id: source.id, label: source.title?.trim() || 'Unbenannte Quelle' }));
  return <section aria-label="Filter und Sortierung" className="space-y-2">
    {views.length > 0 && <div className="flex items-center gap-1">
      <div role="group" aria-label="Ansichten" className="flex min-w-0 max-w-full gap-0.5 overflow-x-auto rounded-lg bg-slate-200/70 p-1">
        {views.map(view => <button key={view.id} type="button" aria-pressed={view === activeView} className={segment(view === activeView)} onClick={() => onSelectView(view)}>{view.name}</button>)}
      </div>
      <button id="views-edit" type="button" aria-label="Ansichten bearbeiten" title="Ansichten bearbeiten" aria-expanded={editing} aria-controls="views-editor"
        onClick={() => setEditing(value => !value)}
        className={`grid size-11 shrink-0 place-items-center rounded-lg sm:size-9 ${editing ? 'bg-brand-700 text-white' : 'text-slate-500 hover:bg-slate-200'}`}><PencilIcon /></button>
    </div>}
    {editing && views.length > 0 && <ViewsEditor views={views} scores={scores} online={online} onChanged={() => onViewsChanged(viewId)}
      onClose={() => { setEditing(false); document.getElementById('views-edit')?.focus({ preventScroll: true }); }} />}
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Sortierung" value={sortValue} onChange={event => {
        const value = event.target.value;
        if (value.startsWith('score:')) onChange({ sort: 'score', scoreId: value.slice('score:'.length) });
        else onChange({ sort: value as 'date' | 'title', scoreId: '' });
      }} className={`${field} w-auto max-w-[8.5rem] shrink-0`}>
        <option value="date">Datum</option><option value="title">Titel</option>
        {scores.map(score => <option key={score.id} value={`score:${score.id}`}>Bewertung: {score.name}</option>)}
      </select>
      <input type="search" aria-label="Titel suchen" maxLength={200} value={titleDraft} onChange={event => setTitleDraft(event.target.value)} placeholder="Titel suchen…"
        className={`${field} min-w-[7rem] flex-1`} />
      <button type="button" aria-expanded={open} aria-controls="filter-panel" onClick={() => setOpen(value => !value)}
        className="min-h-11 sm:min-h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-brand-800 hover:bg-brand-50">
        Filter{activeCount > 0 && <span className="ml-1.5 rounded-full bg-brand-700 px-1.5 text-xs text-white">{activeCount}</span>}
      </button>
    </div>
    {open && <div id="filter-panel" className="grid grid-cols-1 gap-2 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200 sm:grid-cols-4">
      <label className={label}>Status
        <select value={filters.read} onChange={event => onChange({ read: event.target.value as Filters['read'] })} className={field}>
          {(Object.keys(readText) as Filters['read'][]).map(value => <option key={value} value={value}>{readText[value]}</option>)}
        </select>
      </label>
      <MultiSelect label="Quellen" allText="Alle Quellen" options={sourceOptions} selected={filters.sources} onChange={ids => onChange({ sources: ids })} />
      <MultiSelect label="Schlagwörter" allText="Alle Schlagwörter" options={choices(tags, filters.tags)} selected={filters.tags} onChange={ids => onChange({ tags: ids })} />
      <MultiSelect label="Kategorien" allText="Alle Kategorien" options={choices(categories, filters.categories)} selected={filters.categories} onChange={ids => onChange({ categories: ids })} />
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
      <p className="text-xs text-slate-500 sm:col-span-4">Mehrere Quellen, Schlagwörter oder Kategorien sind Alternativen (oder). Verschiedene Filter schränken gemeinsam ein (und).</p>
      <ViewActions filters={filters} current={views.find(view => view.id === viewId) ?? null} online={online} onSaved={onViewsChanged} />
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

/** Saves the current filters as a new view, or overwrites the view last chosen. Renaming, order and deleting live in the settings. */
function ViewActions({ filters, current, online, onSaved }: { filters: Filters; current: ReaderView | null; online: boolean; onSaved(id: string | null): void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  async function run(send: () => Promise<string>) {
    setBusy(true); setNote(null);
    try { setNote({ tone: 'ok', text: await send() }); }
    catch (e) { setNote({ tone: 'error', text: `Nicht gespeichert: ${e instanceof Error ? e.message : 'Anfrage fehlgeschlagen'}` }); }
    finally { setBusy(false); }
  }
  function create(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy || !online) return;
    void run(async () => {
      const created = await request<ReaderView>('/api/v1/reader-views', mutation('POST', { name: trimmed, filters }));
      setName(''); onSaved(created.id);
      return `Ansicht „${created.name}“ gespeichert.`;
    });
  }
  const changed = current && !sameFilters(current.filters, filters);
  return <form onSubmit={create} className="flex flex-wrap items-end gap-2 border-t border-slate-200 pt-3 sm:col-span-4">
    <label className={`${label} min-w-[12rem] flex-1`}>Als neue Ansicht speichern
      <input value={name} maxLength={60} onChange={event => setName(event.target.value)} placeholder="Name der Ansicht" className={field} />
    </label>
    <button type="submit" disabled={!online || busy || !name.trim()} className="min-h-11 rounded-lg bg-brand-700 px-3 text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-50 sm:min-h-9">Speichern</button>
    {changed && <button type="button" disabled={!online || busy} onClick={() => void run(async () => {
      await request<ReaderView>(`/api/v1/reader-views/${encodeURIComponent(current.id)}`, mutation('PATCH', { filters }));
      onSaved(current.id);
      return `Ansicht „${current.name}“ aktualisiert.`;
    })} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50 sm:min-h-9">„{current.name}“ überschreiben</button>}
    {note && <p role={note.tone === 'error' ? 'alert' : 'status'} className={`basis-full text-sm ${note.tone === 'error' ? 'text-red-800' : 'text-emerald-800'}`}>{note.text}</p>}
  </form>;
}
