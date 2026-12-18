import { useEffect, useState, type FormEvent } from 'react';
import { mutation, request } from '../../lib/api';
import { useConfirm } from '../../lib/confirm';
import { describeFilters, sameFilters, type Filters, type ReaderView } from './filters';
import { isEmptyListLayout, normalizeListLayout, sameListLayout, type ListLayout } from '../../../shared/list-layout';
import { LayoutEditor } from './LayoutEditor';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-2.5 text-sm text-slate-900 sm:min-h-9';
const button = 'inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50 sm:min-h-9';
const icon = 'grid size-11 shrink-0 place-items-center rounded-lg border border-slate-300 bg-surface text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 sm:size-9';

type Props = {
  filters: Filters; views: ReaderView[]; current: ReaderView | null; online: boolean; scores: { id: string; name: string }[];
  /** The default row layout, what a view's layout inherits from. */
  defaultLayout: ListLayout;
  /** A write succeeded; `id` is the view in use afterwards (null after deleting it). */
  onSaved(id: string | null): void;
};

/**
 * The view in use, at the top of the filter panel: rename it, save the current filters into it, move it in the view bar
 * (the first view is the start view) or delete it; and save the current filters as a new view.
 */
export function ViewSettings({ filters, views, current, online, scores, defaultLayout, onSaved }: Props) {
  const confirm = useConfirm();
  const [name, setName] = useState(current?.name ?? '');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  // The view's row layout being edited: undefined is unchanged, null the default one.
  const [layout, setLayout] = useState<ListLayout | null | undefined>(undefined);
  // The layout editor is built only while its section is open.
  const [layoutOpen, setLayoutOpen] = useState(false);
  // Another view chosen, or the name saved: the fields follow.
  useEffect(() => { setName(current?.name ?? ''); }, [current?.id, current?.name]);
  useEffect(() => { setLayout(undefined); }, [current?.id]);
  const locked = !online || busy;
  const index = current ? views.findIndex(view => view.id === current.id) : -1;
  const filtersChanged = !!current && !sameFilters(current.filters, filters);
  const nameChanged = !!current && name.trim() !== '' && name.trim() !== current.name;
  // A layout that sets no group is the default one (stored as null).
  const plain = (value: ListLayout | null): ListLayout | null => value && !isEmptyListLayout(value) ? normalizeListLayout(value) : null;
  const layoutChanged = !!current && layout !== undefined && !sameListLayout(plain(layout), current.layout);
  const shownLayout = layout === undefined ? current?.layout ?? null : layout;
  const scoreName = (id: string) => scores.find(score => score.id === id)?.name;

  async function run(send: () => Promise<string>) {
    if (locked) return;
    setBusy(true); setNote(null);
    try { setNote({ tone: 'ok', text: await send() }); }
    catch (e) { setNote({ tone: 'error', text: `Nicht gespeichert: ${message(e)}` }); }
    finally { setBusy(false); }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!current || (!filtersChanged && !nameChanged && !layoutChanged)) return;
    void run(async () => {
      const saved = await request<ReaderView>(`/api/v1/reader-views/${encodeURIComponent(current.id)}`, mutation('PATCH', { ...(nameChanged ? { name: name.trim() } : {}), ...(filtersChanged ? { filters } : {}), ...(layoutChanged ? { layout: plain(layout ?? null) } : {}) }));
      setLayout(undefined);
      onSaved(saved.id);
      return `Ansicht „${saved.name}“ gespeichert.`;
    });
  }
  function move(to: number) {
    if (!current || index < 0) return;
    const ids = views.map(view => view.id).filter(id => id !== current.id);
    ids.splice(to, 0, current.id);
    void run(async () => {
      await request('/api/v1/reader-views/order', mutation('PUT', { ids }));
      onSaved(current.id);
      return to === 0 ? `„${current.name}“ ist jetzt die Startansicht.` : 'Reihenfolge gespeichert.';
    });
  }
  async function remove() {
    if (!current || !await confirm({ title: 'Ansicht löschen?', message: `Ansicht „${current.name}“ löschen? Die Filter bleiben eingestellt.`, confirmLabel: 'Löschen', danger: true })) return;
    void run(async () => {
      await request(`/api/v1/reader-views/${encodeURIComponent(current.id)}`, mutation('DELETE', {}));
      onSaved(null);
      return `Ansicht „${current.name}“ gelöscht. Die Filter bleiben eingestellt.`;
    });
  }
  function create(event: FormEvent) {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    void run(async () => {
      const created = await request<ReaderView>('/api/v1/reader-views', mutation('POST', { name: trimmed, filters }));
      setNewName(''); onSaved(created.id);
      return `Ansicht „${created.name}“ gespeichert.`;
    });
  }

  return <section aria-labelledby="view-settings-heading" className="col-span-2 space-y-2 border-b border-slate-200 pb-3 sm:col-span-4">
    <h3 id="view-settings-heading" className="text-xs font-medium text-slate-600">Ansicht</h3>
    {current ? <>
      <form onSubmit={save} className="flex flex-wrap items-center gap-2">
        <input id="view-name" aria-label="Name der Ansicht" value={name} maxLength={60} disabled={locked} onChange={event => setName(event.target.value)} className={`${field} max-w-xs flex-1 font-medium`} />
        <button type="submit" disabled={locked || (!filtersChanged && !nameChanged && !layoutChanged)} className="min-h-11 shrink-0 rounded-lg bg-primary px-3 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-50 sm:min-h-9">Ansicht speichern</button>
        <span className="flex items-center gap-1">
          <button type="button" aria-label="In der Liste nach oben" title="Nach oben" disabled={locked || index <= 0} onClick={() => move(index - 1)} className={icon}>↑</button>
          <button type="button" aria-label="In der Liste nach unten" title="Nach unten" disabled={locked || index < 0 || index >= views.length - 1} onClick={() => move(index + 1)} className={icon}>↓</button>
          <button type="button" aria-label="Ansicht löschen" title="Löschen" disabled={locked} onClick={() => void remove()} className={`${icon} text-red-700`}>✕</button>
        </span>
      </form>
      <p className="text-xs text-slate-500">
        {index === 0 ? <span className="font-medium text-brand-800">Startansicht · </span>
          : <><button type="button" disabled={locked} onClick={() => move(0)} className="font-medium text-brand-800 underline underline-offset-2 disabled:opacity-50">Als Startansicht</button>{' · '}</>}
        {filtersChanged ? 'Die Filter weichen von der gespeicherten Ansicht ab; „Ansicht speichern“ übernimmt sie.' : describeFilters(current.filters, scoreName)}
      </p>
      <details className="rounded-lg bg-surface p-2 ring-1 ring-slate-200" open={layoutOpen || layoutChanged} onToggle={event => setLayoutOpen(event.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer content-center text-sm font-medium text-slate-700 sm:min-h-8">Zeilenaufbau: {plain(shownLayout) ? 'teilweise eigen' : 'Standard'}{layoutChanged ? ' (geändert)' : ''}</summary>
        <div className="mt-2 space-y-2">
          <p className="text-xs text-slate-500">Jede Gruppe erbt vom Standard, bis du sie hier änderst; „Zurücksetzen“ erbt sie wieder.</p>
          {(layoutOpen || layoutChanged) && <LayoutEditor value={shownLayout ?? { desktop: {}, mobile: {} }} settings={defaultLayout} onChange={setLayout} disabled={locked} />}
          {layoutChanged && <p className="text-xs text-slate-500">„Ansicht speichern“ übernimmt den Zeilenaufbau.</p>}
        </div>
      </details>
    </> : <p className="text-sm text-slate-600">Keine gespeicherte Ansicht gewählt.</p>}
    <form onSubmit={create} className="flex flex-wrap items-center gap-2">
      <input id="new-view-name" aria-label="Name der neuen Ansicht" value={newName} maxLength={60} disabled={locked} onChange={event => setNewName(event.target.value)} placeholder="Name der neuen Ansicht" className={`${field} max-w-xs flex-1`} />
      <button type="submit" disabled={locked || !newName.trim()} className={button}>Als neue Ansicht speichern</button>
    </form>
    {note && <p role={note.tone === 'error' ? 'alert' : 'status'} className={`text-sm ${note.tone === 'error' ? 'text-red-800' : 'text-emerald-800'}`}>{note.text}</p>}
  </section>;
}
