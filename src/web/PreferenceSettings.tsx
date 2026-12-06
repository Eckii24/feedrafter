import { useEffect, useRef, useState } from 'react';
import { request } from './api';

type Item = { id: string; label: string; positive: number; negative: number; weight: number; manualOffset: number };
type Page = { items: Item[]; nextCursor: string | null; asOf: string; halfLifeDays: number };
const json = (method: string, body: object): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
const field = 'wrap-anywhere flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700';
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm font-normal text-slate-900 disabled:bg-slate-100';
const primary = 'min-h-11 shrink-0 rounded-lg border border-brand-700 bg-brand-700 px-4 text-sm font-semibold text-white disabled:opacity-40';
const secondary = 'min-h-11 shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50';

/** Restores focus to `destination` after a request, unless the user moved focus meanwhile. */
function useFocusRestore(busy: boolean) {
  const tracking = useRef<{ moved: boolean; stop: () => void } | null>(null);
  const [destination, setDestination] = useState<HTMLElement | null>(null);
  useEffect(() => () => { tracking.current?.stop(); }, []);
  useEffect(() => {
    if (busy || !destination) return;
    const current = tracking.current;
    current?.stop();
    tracking.current = null;
    if (current && !current.moved && document.activeElement === document.body) destination.focus();
    setDestination(null);
  }, [busy, destination]);
  function start(container: HTMLElement | null) {
    tracking.current?.stop();
    tracking.current = null;
    if (!container?.contains(document.activeElement)) return;
    const current = { moved: false, stop: () => document.removeEventListener('focusin', onFocus) };
    function onFocus() { current.moved = true; }
    tracking.current = current;
    document.addEventListener('focusin', onFocus);
  }
  return { start, finish: setDestination };
}

/** Vote half-life and tag preferences (browse, manual offset, merge). Source weights live in the Quellen tab. */
export function PreferenceSettings({ online }: { online: boolean }) {
  const form = useRef<HTMLFormElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const saveGeneration = useRef(0);
  const [halfLife, setHalfLife] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const focus = useFocusRestore(busy);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [revision, setRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    const generation = saveGeneration.current;
    // Odd generations mean a save is in flight; neither its concurrent nor older reads may update the form.
    const current = () => active && generation % 2 === 0 && generation === saveGeneration.current;
    if (online) request<{ halfLifeDays: number }>('/api/v1/settings/preferences').then(result => {
      if (current()) { setHalfLife(String(result.halfLifeDays)); setLoaded(true); setError(''); }
    }).catch(e => { if (current()) { setLoaded(false); setError(message(e)); } });
    return () => { active = false; };
  }, [online, retry]);
  async function save() {
    const value = Number(halfLife);
    if (!online || !navigator.onLine || busy || saveGeneration.current % 2 !== 0) return;
    if (!halfLife.trim() || !Number.isFinite(value) || value <= 0) { setError('Die Halbwertszeit muss größer als null sein.'); return; }
    saveGeneration.current++;
    focus.start(form.current);
    setBusy(true); setError(''); setStatus('');
    try {
      const result = await request<{ halfLifeDays: number }>('/api/v1/settings/preferences', json('PATCH', { halfLifeDays: value }));
      setHalfLife(String(result.halfLifeDays)); setRevision(r => r + 1); setStatus('Halbwertszeit gespeichert.');
    } catch (e) { setError(message(e)); } finally { saveGeneration.current++; setBusy(false); focus.finish(saveButton.current); }
  }
  return <div className="space-y-8">
    {!online && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Offline. Präferenzen sind nicht änderbar.</p>}
    {error && <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
    {!loaded && online && <button type="button" onClick={() => setRetry(r => r + 1)} className={secondary}>Präferenzen erneut laden</button>}
    <form ref={form} onSubmit={e => { e.preventDefault(); void save(); }} className="flex flex-wrap items-end gap-3">
      <label className={`${field} w-full sm:w-72`}>Halbwertszeit der Stimmen (Tage)<input type="number" min="0" step="any" required value={halfLife} disabled={!online || !loaded || busy} onChange={e => setHalfLife(e.target.value)} className={input} /></label>
      <button ref={saveButton} disabled={!online || !loaded || busy} className={primary}>Halbwertszeit speichern</button>
    </form>
    <TagPreferences online={online} revision={revision} />
  </div>;
}

function TagPreferences({ online, revision }: { online: boolean; revision: number }) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('name');
  const [direction, setDirection] = useState('asc');
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<Page | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const focus = useFocusRestore(busy);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [target, setTarget] = useState('');
  const mergeFieldset = useRef<HTMLFieldSetElement>(null);
  const mergeButton = useRef<HTMLButtonElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const lastRevision = useRef(revision);
  useEffect(() => {
    if (lastRevision.current !== revision) { lastRevision.current = revision; setCursors([]); return; }
    if (!online) return;
    let active = true;
    setLoading(true); setError('');
    const params = new URLSearchParams({ query, sort, direction, limit: '50' });
    if (cursors.length) params.set('cursor', cursors[cursors.length - 1]!);
    request<Page>(`/api/v1/preferences/tags?${params}`).then(result => { if (active) setPage(result); }).catch(e => { if (active) { setPage(null); setError(message(e)); } }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [online, query, sort, direction, cursors, refresh, revision]);
  function reload() { setCursors([]); setRefresh(r => r + 1); }
  async function offset(id: string, value: number) {
    if (!online || !navigator.onLine || busy || !Number.isFinite(value)) return false;
    setBusy(true); setError(''); setStatus('');
    try { await request(`/api/v1/tags/${encodeURIComponent(id)}/preference`, json('PATCH', { manualOffset: value })); reload(); setStatus('Manueller Offset gespeichert.'); return true; }
    catch (e) { setError(message(e)); return false; } finally { setBusy(false); }
  }
  async function merge() {
    const sourceIds = Object.keys(selected).filter(id => id !== target);
    if (!online || !navigator.onLine || busy || !target || !sourceIds.length || sourceIds.length > 100) return;
    if (!window.confirm(`${sourceIds.length} Schlagwort(e) in „${selected[target]}“ zusammenführen? Die Quell-Schlagwörter werden gelöscht.`)) return;
    focus.start(mergeFieldset.current);
    setBusy(true); setError(''); setStatus('');
    let succeeded = false;
    try { await request('/api/v1/tags/merge', json('POST', { targetId: target, sourceIds })); setSelected({}); setTarget(''); reload(); setStatus('Schlagwörter zusammengeführt.'); succeeded = true; }
    catch (e) { setError(message(e)); } finally { setBusy(false); focus.finish(succeeded ? listHeading.current : mergeButton.current); }
  }
  return <section aria-labelledby="tag-preferences-heading" className="space-y-4">
    <h3 ref={listHeading} id="tag-preferences-heading" tabIndex={-1} className="text-base font-semibold text-slate-900">Schlagwort-Präferenzen</h3>
    {error && <p role="alert" className="text-sm text-red-800">{error} <button type="button" disabled={!online || busy} onClick={reload} className="font-medium underline">Von der ersten Seite neu laden</button></p>}
    {status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
    <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
      <form onSubmit={e => { e.preventDefault(); setCursors([]); setQuery(draft); }} className="flex min-w-0 gap-2">
        <label className={`${field} min-w-0 flex-1`}>Schlagwörter suchen<input maxLength={200} value={draft} onChange={e => setDraft(e.target.value)} className={input} /></label>
        <button disabled={!online || busy} className={`${secondary} self-end`}>Suchen</button>
      </form>
      <div className="grid grid-cols-2 gap-3 sm:w-72">
        <label className={field}>Sortierung<select value={sort} disabled={!online || busy} onChange={e => { setCursors([]); setSort(e.target.value); }} className={input}><option value="name">Name</option><option value="weight">Gewicht</option><option value="positive">Positive Stimmen</option><option value="negative">Negative Stimmen</option></select></label>
        <label className={field}>Richtung<select value={direction} disabled={!online || busy} onChange={e => { setCursors([]); setDirection(e.target.value); }} className={input}><option value="asc">Aufsteigend</option><option value="desc">Absteigend</option></select></label>
      </div>
    </div>
    {loading && online && <p role="status" className="text-sm text-slate-600">Schlagwörter werden geladen…</p>}
    {page && <>
      <p className="text-sm text-slate-600">Gewichte Stand {page.asOf}; Halbwertszeit {page.halfLifeDays} Tage. Das Gewicht enthält den manuellen Offset und die abklingenden Stimmen.</p>
      {!page.items.length && <p className="text-sm text-slate-500">Keine Schlagwörter gefunden.</p>}
      <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">{page.items.map(item => <li key={item.id} className="space-y-2 p-3 text-sm">
        <p className="wrap-anywhere"><strong className="font-semibold text-slate-900">{item.label}</strong> — Positive Stimmen: {item.positive}; Negative Stimmen: {item.negative}; Gewicht: {item.weight}</p>
        <OffsetForm item={item} disabled={!online || busy || loading} save={value => offset(item.id, value)} />
        <label className="flex min-h-11 items-center gap-2 text-slate-700"><input type="checkbox" className="size-5" disabled={!online || busy || loading || (!selected[item.id] && Object.keys(selected).length >= 101)} checked={item.id in selected} onChange={e => { const checked = e.target.checked; setSelected(previous => { const next = { ...previous }; if (checked) next[item.id] = item.label; else delete next[item.id]; return next; }); if (!checked && target === item.id) setTarget(''); }} />{item.label} zum Zusammenführen auswählen</label>
      </li>)}</ul>
    </>}
    <nav className="flex items-center justify-between gap-2 text-sm text-slate-700" aria-label="Seiten der Schlagwort-Präferenzen">
      <button type="button" disabled={!online || loading || busy || !cursors.length} onClick={() => setCursors(c => c.slice(0, -1))} className={secondary}>← Zurück</button>
      <span>Seite {cursors.length + 1}</span>
      <button type="button" disabled={!online || loading || busy || !page?.nextCursor} onClick={() => { if (page?.nextCursor) setCursors(c => [...c, page.nextCursor!]); }} className={secondary}>Weiter →</button>
    </nav>
    <fieldset ref={mergeFieldset} disabled={!online || busy} className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4"><legend className="px-1 text-sm font-semibold text-slate-900">Schlagwörter zusammenführen</legend>
      <p className="text-sm text-slate-600">Schlagwörter über alle Seiten auswählen, dann das Ziel wählen. Quell-Schlagwörter werden gelöscht; archivierte Schlagwörter können nicht zusammengeführt werden.</p>
      {Object.entries(selected).map(([id, label]) => <div key={id} className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex min-h-11 items-center gap-2"><input type="radio" name="merge-target" className="size-5" checked={target === id} onChange={() => setTarget(id)} />Ziel: {label}</label>
        <button type="button" onClick={() => { setSelected(previous => { const next = { ...previous }; delete next[id]; return next; }); if (target === id) setTarget(''); }} className="min-h-11 rounded-lg px-2 text-slate-700 underline">{label} aus Zusammenführung entfernen</button>
      </div>)}
      <button ref={mergeButton} type="button" disabled={!target || Object.keys(selected).length < 2} onClick={() => void merge()} className={primary}>Schlagwörter zusammenführen</button>
    </fieldset>
  </section>;
}

function OffsetForm({ item, disabled, save }: { item: Item; disabled: boolean; save: (value: number) => Promise<boolean> }) {
  const [draft, setDraft] = useState(String(item.manualOffset));
  const [restoreFocus, setRestoreFocus] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setDraft(String(item.manualOffset)); }, [item.manualOffset]);
  useEffect(() => { if (restoreFocus && !disabled) { if (document.activeElement === document.body) inputRef.current?.focus(); setRestoreFocus(false); } }, [restoreFocus, disabled]);
  return <form onSubmit={e => { e.preventDefault(); if (draft.trim() && Number.isFinite(Number(draft))) void save(Number(draft)).then(() => setRestoreFocus(true)); }} className="flex flex-wrap items-end gap-2">
    <label className={`${field} min-w-0 flex-1`}>Manueller Offset für {item.label}<input ref={inputRef} type="number" step="any" required value={draft} disabled={disabled} onChange={e => setDraft(e.target.value)} className={input} /></label>
    <button disabled={disabled} aria-label={`Offset speichern für ${item.label}`} className={secondary}>Speichern</button>
  </form>;
}
