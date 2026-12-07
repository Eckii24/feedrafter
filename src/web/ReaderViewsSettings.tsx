import { useEffect, useState, type FormEvent } from 'react';
import { mutation, request } from './api';
import { describeFilters, normalizeFilters, type ReaderView } from './filters';
import { input, NoteText, secondary, type Note } from './settings-ui';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
/** Rename, order and delete saved reader views. The first is the start view; new views are saved from the list's filter panel. */
export function ReaderViewsSettings({ online }: { online: boolean }) {
  const [views, setViews] = useState<ReaderView[] | null>(null);
  const [scores, setScores] = useState<{ id: string; name: string }[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const locked = !online || busy || !views;

  useEffect(() => {
    if (!online) return;
    let active = true;
    Promise.all([
      request<{ items: { id: string; name: string; filters: unknown }[] }>('/api/v1/reader-views'),
      request<{ items: { id: string; name: string; active: boolean; deletedAt: string | null }[] }>('/api/v1/scores'),
    ]).then(([loaded, scoreList]) => {
      if (!active) return;
      setViews(loaded.items.map(item => ({ id: item.id, name: item.name, filters: normalizeFilters(item.filters) })));
      setScores(scoreList.items.filter(score => score.active && !score.deletedAt));
      setError('');
    }).catch(e => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, [online, retry]);

  async function run(send: () => Promise<string>) {
    if (locked) return;
    setBusy(true); setNote(null);
    try { setNote({ tone: 'ok', text: await send() }); }
    catch (e) { setNote({ tone: 'error', text: message(e) }); setRetry(n => n + 1); }
    finally { setBusy(false); }
  }
  function rename(event: FormEvent, view: ReaderView) {
    event.preventDefault();
    const name = (drafts[view.id] ?? view.name).trim();
    if (!name || name === view.name) return;
    void run(async () => {
      const saved = await request<ReaderView>(`/api/v1/reader-views/${encodeURIComponent(view.id)}`, mutation('PATCH', { name }));
      setViews(current => current && current.map(item => item.id === view.id ? { ...item, name: saved.name } : item));
      setDrafts(current => { const next = { ...current }; delete next[view.id]; return next; });
      return `Umbenannt in „${saved.name}“.`;
    });
  }
  function move(index: number, by: -1 | 1) {
    if (!views) return;
    const next = [...views];
    const [moved] = next.splice(index, 1);
    next.splice(index + by, 0, moved!);
    void run(async () => {
      await request('/api/v1/reader-views/order', mutation('PUT', { ids: next.map(view => view.id) }));
      setViews(next);
      return index + by === 0 ? `„${moved!.name}“ ist jetzt die Startansicht.` : 'Reihenfolge gespeichert.';
    });
  }
  function remove(view: ReaderView) {
    if (!window.confirm(`Ansicht „${view.name}“ löschen?`)) return;
    void run(async () => {
      await request(`/api/v1/reader-views/${encodeURIComponent(view.id)}`, mutation('DELETE', {}));
      setViews(current => current && current.filter(item => item.id !== view.id));
      return `Ansicht „${view.name}“ gelöscht.`;
    });
  }

  const scoreName = (id: string) => scores.find(score => score.id === id)?.name;
  return <section aria-labelledby="reader-views-heading" className="space-y-3">
    <div>
      <h2 id="reader-views-heading" className="text-lg font-semibold text-slate-900">Ansichten der Artikelliste</h2>
      <p className="mt-1 text-sm text-slate-600">Ansichten erscheinen als Schaltflächen über der Liste. Die oberste ist die Startansicht beim Öffnen. Neue Ansichten speicherst du in der Liste unter „Filter“.</p>
    </div>
    {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>
      {online && <button type="button" onClick={() => setRetry(r => r + 1)} className={secondary}>Erneut laden</button>}</div>}
    {views && views.length === 0 && <p className="text-sm text-slate-600">Keine Ansichten gespeichert. Die Liste startet mit ungelesenen Artikeln nach Datum.</p>}
    {views && views.length > 0 && <ol className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      {views.map((view, index) => <li key={view.id} className="flex flex-wrap items-center gap-2 p-3">
        <form onSubmit={event => rename(event, view)} className="flex min-w-[12rem] flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <input aria-label={`Name der Ansicht ${view.name}`} value={drafts[view.id] ?? view.name} maxLength={60} disabled={locked}
              onChange={event => setDrafts(current => ({ ...current, [view.id]: event.target.value }))} className={input} />
            {(drafts[view.id] ?? view.name).trim() !== view.name && <button type="submit" disabled={locked || !(drafts[view.id] ?? '').trim()} className={secondary}>Umbenennen</button>}
          </div>
          <p className="text-xs font-normal text-slate-500">{index === 0 && <span className="font-medium text-brand-800">{'Startansicht · '}</span>}{describeFilters(view.filters, scoreName)}</p>
        </form>
        <div className="flex gap-1">
          <button type="button" aria-label={`${view.name} nach oben`} disabled={locked || index === 0} onClick={() => move(index, -1)} className={`${secondary} px-3`}>↑</button>
          <button type="button" aria-label={`${view.name} nach unten`} disabled={locked || index === views.length - 1} onClick={() => move(index, 1)} className={`${secondary} px-3`}>↓</button>
          <button type="button" aria-label={`${view.name} löschen`} disabled={locked} onClick={() => remove(view)} className={`${secondary} px-3 text-red-800`}>Löschen</button>
        </div>
      </li>)}
    </ol>}
    <NoteText note={note} />
  </section>;
}
