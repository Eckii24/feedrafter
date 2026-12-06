import { useCallback, useEffect, useRef, useState } from 'react';
import { fallbackCategoryId } from '../shared/taxonomy';
import { HttpError, request } from './api';

type Kind = 'categories' | 'tags';
type Item = { id: string; label: string; archivedAt: string | null };
type Save = (kind: Kind, id: string | null, body: object) => Promise<boolean>;

const field = 'wrap-anywhere flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700';
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm font-normal text-slate-900 disabled:bg-slate-100';
const button = 'min-h-11 shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'min-h-11 shrink-0 rounded-lg border border-brand-700 bg-brand-700 px-3 text-sm font-semibold text-white disabled:opacity-40';

/** Categories and tags: create, rename and archive. The fallback category is protected. */
export function CatalogSettings({ online }: { online: boolean }) {
  const [items, setItems] = useState<Record<Kind, Item[]>>({ categories: [], tags: [] });
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const [focusRow, setFocusRow] = useState<string | null>(null);
  useEffect(() => { if (focusRow) { inputs.current.get(focusRow)?.focus(); setFocusRow(null); } }, [focusRow, items]);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    const [categories, tags] = await Promise.all([request<{ items: Item[] }>('/api/v1/categories'), request<{ items: Item[] }>('/api/v1/tags')]);
    if (current === sequence.current) setItems({ categories: categories.items, tags: tags.items });
  }, []);
  useEffect(() => {
    if (online) void load().catch(e => setError(e instanceof Error ? e.message : 'Katalog konnte nicht geladen werden.'));
    return () => { sequence.current++; };
  }, [load, online]);
  const save: Save = async (kind, id, body) => {
    if (!online || !navigator.onLine || busy) return false;
    setBusy(true); setError(''); setStatus('');
    try {
      await request(`/api/v1/${kind}${id ? `/${encodeURIComponent(id)}` : ''}`, { method: id ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      await load(); if (id) setFocusRow(`${kind}:${id}`); setStatus('Katalog gespeichert.'); return true;
    } catch (e) {
      setError(e instanceof HttpError && e.status === 409 ? 'Dieser Name existiert bereits.' : e instanceof HttpError && e.status === 400 ? 'Der Name ist ungültig.' : e instanceof Error ? e.message : 'Katalog konnte nicht gespeichert werden.');
      if (id) setFocusRow(`${kind}:${id}`);
      return false;
    } finally { setBusy(false); }
  };
  return <div className="space-y-8">
    {!online && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Offline. Änderungen am Katalog sind nicht möglich.</p>}
    {error && <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
    {(['categories', 'tags'] as const).map(kind => <section key={kind} aria-labelledby={`${kind}-heading`} className="space-y-3">
      <h3 id={`${kind}-heading`} className="text-base font-semibold text-slate-900">{kind === 'categories' ? 'Kategorien' : 'Schlagwörter'}</h3>
      <CreateForm kind={kind} disabled={!online || busy} save={save} />
      <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">{items[kind].map(item => <li key={item.id} className="p-3">
        <RenameForm key={`${item.id}-${item.label}`} kind={kind} item={item} disabled={!online || busy} save={save} inputRef={node => { const key = `${kind}:${item.id}`; if (node) inputs.current.set(key, node); else inputs.current.delete(key); }} />
        <div className="mt-2 text-sm">
          {item.id === fallbackCategoryId && kind === 'categories' ? <span className="text-slate-600">Geschützt: Standardkategorie für nicht zugeordnete Artikel</span>
            : item.archivedAt ? <span className="text-slate-600">Archiviert</span>
            : <button type="button" disabled={!online || busy} aria-label={`Archivieren: ${item.label}`} onClick={() => void save(kind, item.id, { archived: true })} className={button}>Archivieren</button>}
        </div>
      </li>)}</ul>
      {items[kind].length === 0 && <p className="text-sm text-slate-500">Noch keine Einträge.</p>}
    </section>)}
  </div>;
}

function CreateForm({ kind, disabled, save }: { kind: Kind; disabled: boolean; save: Save }) {
  const [label, setLabel] = useState('');
  const fieldRef = useRef<HTMLInputElement>(null);
  const [name, newLabel] = kind === 'categories' ? ['Kategorie', 'Neue Kategorie'] : ['Schlagwort', 'Neues Schlagwort'];
  return <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void save(kind, null, { label }).then(ok => { if (ok) setLabel(''); fieldRef.current?.focus(); }); }}>
    <label className={`${field} min-w-0 flex-1 basis-56`}>{newLabel}<input ref={fieldRef} required maxLength={200} value={label} onChange={e => setLabel(e.target.value)} className={input} /></label>
    <button disabled={disabled} className={primary}>{name} anlegen</button>
  </form>;
}

function RenameForm({ kind, item, disabled, save, inputRef }: { kind: Kind; item: Item; disabled: boolean; save: Save; inputRef: (node: HTMLInputElement | null) => void }) {
  const [label, setLabel] = useState(item.label);
  return <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void save(kind, item.id, { label }); }}>
    <label className={`${field} min-w-0 flex-1 basis-56`}>Umbenennen: {item.label}<input ref={inputRef} required maxLength={200} value={label} disabled={disabled} onChange={e => setLabel(e.target.value)} className={input} /></label>
    <button disabled={disabled || label === item.label} aria-label={`Speichern: ${item.label}`} className={primary}>Speichern</button>
  </form>;
}
