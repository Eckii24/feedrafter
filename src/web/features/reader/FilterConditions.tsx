import { useEffect, useState, type ReactNode } from 'react';
import { MultiSelect } from './MultiSelect';
import { sinceText, type Filters } from './filters';
import type { ScoreOption, Source } from './data';
import type { TagRef } from '../../lib/TagPicker';

type Key = 'bookmark' | 'kind' | 'sources' | 'tags' | 'categories' | 'summary' | 'feedback' | 'minScore' | 'since';
type Props = {
  filters: Filters; sources: Source[]; tags: TagRef[]; categories: TagRef[]; scores: ScoreOption[];
  onChange(next: Partial<Filters>): void;
};

const field = 'min-h-11 sm:min-h-9 w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-2.5 text-sm text-slate-900';
export const readText: Record<Filters['read'], string> = { unread: 'Ungelesen', all: 'Alle', read: 'Gelesen', favorites: '★ Favoriten' };
/** Active entries plus the selected archived ones, so a selection keeps its label. */
const choices = (items: TagRef[], selected: string[]) => items.filter(item => !item.archivedAt || selected.includes(item.id))
  .map(item => ({ id: item.id, label: item.archivedAt ? `${item.label} (archiviert)` : item.label }));

/** Every optional condition: its name, whether it filters now, how to start it and how to clear it. */
const conditions: { key: Key; name: string; active(f: Filters): boolean; clear: Partial<Filters> }[] = [
  { key: 'bookmark', name: 'Lesezeichen', active: f => f.bookmark !== '', clear: { bookmark: '' } },
  { key: 'kind', name: 'Art', active: f => f.kind !== '', clear: { kind: '' } },
  { key: 'sources', name: 'Quellen', active: f => f.sources.length > 0, clear: { sources: [] } },
  { key: 'tags', name: 'Schlagwörter', active: f => f.tags.length > 0, clear: { tags: [] } },
  { key: 'categories', name: 'Kategorien', active: f => f.categories.length > 0, clear: { categories: [] } },
  { key: 'summary', name: 'Zusammenfassung', active: f => f.summary !== '', clear: { summary: '' } },
  { key: 'feedback', name: 'Eigenes Feedback', active: f => f.feedback !== '', clear: { feedback: '' } },
  { key: 'minScore', name: 'Bewertung mindestens', active: f => f.minScoreId !== '' && f.minScore !== null, clear: { minScoreId: '', minScore: null } },
  { key: 'since', name: 'Zeitraum', active: f => f.since !== '', clear: { since: '' } },
];

/**
 * The conditions of a list as rows (as in a smart list): the status always, every other condition once it filters or was
 * added here. "＋ Bedingung" adds one with a sensible start value; ✕ removes it. All conditions must hold (and); several
 * sources, tags or categories are alternatives (or).
 */
export function FilterConditions({ filters, sources, tags, categories, scores, onChange }: Props) {
  // Rows stay while the panel is open, also after their value was cleared (e.g. by a chip), so the control keeps its place.
  const [shown, setShown] = useState<Set<Key>>(() => new Set(conditions.filter(c => c.active(filters)).map(c => c.key)));
  const activeKeys = conditions.filter(c => c.active(filters)).map(c => c.key).join(',');
  useEffect(() => {
    setShown(current => { const next = new Set(current); for (const key of activeKeys.split(',').filter(Boolean)) next.add(key as Key); return next.size === current.size ? current : next; });
  }, [activeKeys]);
  const visible = conditions.filter(c => shown.has(c.key));
  const available = conditions.filter(c => !shown.has(c.key) && (c.key !== 'minScore' || scores.length > 0));

  function add(key: Key) {
    setShown(current => new Set(current).add(key));
    const start: Partial<Record<Key, Partial<Filters>>> = {
      // Conditions that only make sense with a value start with one; the others start at "Alle"/"Egal".
      bookmark: { bookmark: 'with' },
      minScore: { minScoreId: scores[0]?.id ?? '', minScore: 50 }, since: { since: '7' },
    };
    if (start[key]) onChange(start[key]);
    // The new row's control takes the focus, so it can be set right away.
    requestAnimationFrame(() => document.getElementById(`condition-${key}`)?.querySelector<HTMLElement>('select, input, button')?.focus());
  }
  function remove(key: Key) {
    setShown(current => { const next = new Set(current); next.delete(key); return next; });
    const condition = conditions.find(c => c.key === key)!;
    if (condition.active(filters)) onChange(condition.clear);
    requestAnimationFrame(() => document.getElementById('add-condition')?.focus());
  }
  const withSelect = (key: 'bookmark' | 'summary' | 'feedback', label: string, options: [string, string]) =>
    <select aria-label={label} value={filters[key]} onChange={event => onChange({ [key]: event.target.value } as Partial<Filters>)} className={field}>
      <option value="">Egal</option><option value="with">{options[0]}</option><option value="without">{options[1]}</option>
    </select>;
  const control: Record<Key, () => ReactNode> = {
    bookmark: () => withSelect('bookmark', 'Lesezeichen', ['Mit Lesezeichen', 'Ohne Lesezeichen']),
    kind: () => <select aria-label="Art" value={filters.kind} onChange={event => onChange({ kind: event.target.value as Filters['kind'] })} className={field}>
      <option value="">Alle</option><option value="article">Artikel</option><option value="video">Videos</option>
    </select>,
    sources: () => <MultiSelect label="Quellen" allText="Alle Quellen" options={sources.map(source => ({ id: source.id, label: source.title?.trim() || 'Unbenannte Quelle' }))} selected={filters.sources} onChange={ids => onChange({ sources: ids })} />,
    tags: () => <MultiSelect label="Schlagwörter" allText="Alle Schlagwörter" options={choices(tags, filters.tags)} selected={filters.tags} onChange={ids => onChange({ tags: ids })} />,
    categories: () => <MultiSelect label="Kategorien" allText="Alle Kategorien" options={choices(categories, filters.categories)} selected={filters.categories} onChange={ids => onChange({ categories: ids })} />,
    summary: () => withSelect('summary', 'Zusammenfassung', ['Mit Zusammenfassung', 'Ohne Zusammenfassung']),
    feedback: () => withSelect('feedback', 'Eigenes Feedback', ['Mit Feedback', 'Ohne Feedback']),
    minScore: () => <span className="flex min-w-0 gap-2">
      <select aria-label="Bewertung" value={filters.minScoreId} onChange={event => onChange({ minScoreId: event.target.value, minScore: filters.minScore ?? 50 })} className={field}>
        {!scores.some(score => score.id === filters.minScoreId) && filters.minScoreId && <option value={filters.minScoreId}>Inaktive Bewertung</option>}
        {scores.map(score => <option key={score.id} value={score.id}>{score.name}</option>)}
      </select>
      <input aria-label="Mindestwert" type="number" min={0} max={100} step={1} value={filters.minScore ?? ''}
        onChange={event => { const value = event.target.valueAsNumber; if (Number.isFinite(value) && value >= 0 && value <= 100) onChange({ minScore: value, minScoreId: filters.minScoreId || scores[0]?.id || '' }); }}
        className={`${field} w-24 shrink-0`} />
    </span>,
    since: () => <select aria-label="Zeitraum" value={filters.since} onChange={event => onChange({ since: event.target.value as Filters['since'] })} className={field}>
      <option value="">Beliebig</option>{(Object.keys(sinceText) as Exclude<Filters['since'], ''>[]).map(value => <option key={value} value={value}>{sinceText[value]}</option>)}
    </select>,
  };
  const row = 'grid grid-cols-[7.5rem_minmax(0,1fr)_auto] items-center gap-2 rounded-lg bg-surface px-2 py-1.5 ring-1 ring-slate-200 sm:grid-cols-[10rem_minmax(0,1fr)_auto]';
  return <fieldset className="col-span-2 space-y-1.5 sm:col-span-4">
    <legend className="mb-1 text-xs font-medium text-slate-600">Bedingungen</legend>
    <div className={row}>
      <span className="text-sm font-medium text-slate-700">Status</span>
      <select aria-label="Status" value={filters.read} onChange={event => onChange({ read: event.target.value as Filters['read'] })} className={field}>
        {(Object.keys(readText) as Filters['read'][]).map(value => <option key={value} value={value}>{readText[value]}</option>)}
      </select>
      <span className="size-11 sm:size-9" />
    </div>
    {visible.map(c => <div key={c.key} id={`condition-${c.key}`} className={row}>
      <span className="text-sm font-medium text-slate-700">{c.name}</span>
      <div className="min-w-0">{control[c.key]()}</div>
      <button type="button" aria-label={`Bedingung entfernen: ${c.name}`} title="Bedingung entfernen" onClick={() => remove(c.key)}
        className="grid size-11 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-red-700 sm:size-9"><span aria-hidden="true">✕</span></button>
    </div>)}
    {available.length > 0 && <select id="add-condition" aria-label="Bedingung hinzufügen" value="" onChange={event => { if (event.target.value) add(event.target.value as Key); }}
      className="min-h-11 w-full rounded-lg border border-dashed border-brand-200 bg-transparent px-2.5 text-sm font-medium text-brand-800 sm:min-h-9 sm:w-auto">
      <option value="">＋ Bedingung …</option>
      {available.map(c => <option key={c.key} value={c.key}>{c.name}</option>)}
    </select>}
    <p className="text-xs text-slate-600">Alle Bedingungen gelten zusammen (und). Mehrere Quellen, Schlagwörter oder Kategorien sind Alternativen (oder).</p>
  </fieldset>;
}
