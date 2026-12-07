import { useEffect, useRef, useState } from 'react';
import { mutation, request } from './api';
import { describeFilters, type ReaderView } from './filters';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
const small = 'grid size-11 shrink-0 place-items-center rounded-md border border-slate-300 bg-surface text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40 sm:size-9';

type Props = {
  views: ReaderView[]; scores: { id: string; name: string }[]; online: boolean;
  /** A write succeeded or failed; the parent reloads the views. */
  onChanged(): void;
  onClose(): void;
};

/**
 * Compact editor under the view bar: rename in place, move up or down, delete. The top view is the start view.
 * Closes on Escape, a click outside or "Fertig"; touches inside never start the pull-to-refresh gesture.
 */
export function ViewsEditor({ views, scores, online, onChanged, onClose }: Props) {
  const [items, setItems] = useState(views);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // The parent's list wins after each reload.
  useEffect(() => { setItems(views); }, [views]);
  useEffect(() => {
    root.current?.querySelector<HTMLElement>('h3')?.focus();
    const dismiss = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node) && !(event.target as Element).closest?.('#views-edit')) close.current();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', dismiss);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', dismiss); };
  }, []);
  const locked = !online || busy;

  async function run(send: () => Promise<string>) {
    if (locked) return;
    setBusy(true); setNote(null);
    try { setNote({ tone: 'ok', text: await send() }); }
    catch (e) { setNote({ tone: 'error', text: `Nicht gespeichert: ${message(e)}` }); }
    finally { setBusy(false); onChanged(); }
  }
  function rename(event: { preventDefault(): void }, view: ReaderView) {
    event.preventDefault();
    const name = (drafts[view.id] ?? view.name).trim();
    if (!name || name === view.name) return;
    void run(async () => {
      const saved = await request<ReaderView>(`/api/v1/reader-views/${encodeURIComponent(view.id)}`, mutation('PATCH', { name }));
      setItems(current => current.map(item => item.id === view.id ? { ...item, name: saved.name } : item));
      setDrafts(current => { const next = { ...current }; delete next[view.id]; return next; });
      return `Umbenannt in „${saved.name}“.`;
    });
  }
  function move(index: number, by: -1 | 1) {
    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(index + by, 0, moved!);
    void run(async () => {
      await request('/api/v1/reader-views/order', mutation('PUT', { ids: next.map(view => view.id) }));
      setItems(next);
      return index + by === 0 ? `„${moved!.name}“ ist jetzt die Startansicht.` : 'Reihenfolge gespeichert.';
    });
  }
  function remove(view: ReaderView) {
    if (!window.confirm(`Ansicht „${view.name}“ löschen?`)) return;
    void run(async () => {
      await request(`/api/v1/reader-views/${encodeURIComponent(view.id)}`, mutation('DELETE', {}));
      setItems(current => current.filter(item => item.id !== view.id));
      return `Ansicht „${view.name}“ gelöscht.`;
    });
  }

  const scoreName = (id: string) => scores.find(score => score.id === id)?.name;
  return <div ref={root} id="views-editor" role="region" aria-labelledby="views-editor-heading" data-no-pull=""
    className="rounded-lg bg-surface p-3 shadow-sm ring-1 ring-slate-200">
    <div className="flex items-center justify-between gap-2">
      <h3 id="views-editor-heading" tabIndex={-1} className="text-sm font-semibold text-slate-900 focus:outline-none">Ansichten bearbeiten</h3>
      <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 sm:min-h-9">Fertig</button>
    </div>
    <p className="mt-0.5 text-xs text-slate-500">Die oberste Ansicht ist die Startansicht. Neue Ansichten speicherst du unter „Filter“.</p>
    <ol className="mt-2 divide-y divide-slate-100">
      {items.map((view, index) => {
        const draft = drafts[view.id] ?? view.name;
        return <li key={view.id} className="flex items-center gap-1.5 py-1.5">
          <form onSubmit={event => rename(event, view)} className="min-w-0 flex-1">
            <input aria-label={`Name der Ansicht ${view.name}`} value={draft} maxLength={60} disabled={locked}
              onChange={event => setDrafts(current => ({ ...current, [view.id]: event.target.value }))}
              onBlur={event => { if (draft.trim() && draft.trim() !== view.name) rename(event, view); }}
              className="min-h-11 w-full min-w-0 rounded-md border border-transparent bg-transparent px-2 text-sm font-medium text-slate-900 hover:border-slate-300 focus:border-slate-300 focus:bg-surface disabled:text-slate-500 sm:min-h-9" />
            <p className="truncate px-2 text-xs text-slate-500">{index === 0 && <span className="font-medium text-brand-800">{'Start · '}</span>}{describeFilters(view.filters, scoreName)}</p>
          </form>
          <button type="button" aria-label={`${view.name} nach oben`} disabled={locked || index === 0} onClick={() => move(index, -1)} className={small}>↑</button>
          <button type="button" aria-label={`${view.name} nach unten`} disabled={locked || index === items.length - 1} onClick={() => move(index, 1)} className={small}>↓</button>
          <button type="button" aria-label={`${view.name} löschen`} disabled={locked} onClick={() => remove(view)} className={`${small} text-red-700`}>✕</button>
        </li>;
      })}
    </ol>
    {note && <p role={note.tone === 'error' ? 'alert' : 'status'} className={`mt-1 text-sm ${note.tone === 'error' ? 'text-red-800' : 'text-emerald-800'}`}>{note.text}</p>}
  </div>;
}
