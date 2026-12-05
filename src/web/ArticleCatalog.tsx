import { useEffect, useId, useRef, useState } from 'react';
import { HttpError, isAbort, mutation, request } from './api';

type Item = { id: string; label: string; archivedAt: string | null };
type State = { category: Item; tags: Item[]; assignmentRevision: number };

const norm = (value: string) => value.trim().toLocaleLowerCase('de-DE');
const chip = 'inline-flex max-w-full min-w-0 items-center gap-1 rounded-full bg-brand-50 py-1 pl-3 pr-1 text-sm text-brand-900 ring-1 ring-brand-100';

/** Category (saved on change) and tags as removable chips with an add field: existing tags or a new one. */
export function ArticleCatalog({ articleId, online, token, onCategoryChanged }: { articleId: string; online: boolean; token: number; onCategoryChanged(category: { id: string; label: string }): void }) {
  const [state, setState] = useState<State | null>(null);
  const [categories, setCategories] = useState<Item[]>([]);
  const [tags, setTags] = useState<Item[]>([]);
  const [listsVersion, setListsVersion] = useState(0);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [status, setStatus] = useState('');
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  // Removing a chip unmounts the focused button; focus moves to the add field instead of the page body.
  const restoreFocus = useRef(false);
  useEffect(() => {
    // Runs after the commit that removed the chip, so the focused element is gone by now.
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    if (document.activeElement === document.body || document.activeElement === null) input.current?.focus();
  }, [state]);

  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<State>(`/api/v1/articles/${encodeURIComponent(articleId)}/catalog`, { signal: controller.signal })
      .then(value => { setState(value); setLoadFailed(false); })
      .catch(e => { if (!isAbort(e)) setLoadFailed(true); });
    return () => controller.abort();
  }, [articleId, online, token, reload]);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    Promise.all([request<{ items: Item[] }>('/api/v1/categories', { signal: controller.signal }), request<{ items: Item[] }>('/api/v1/tags', { signal: controller.signal })])
      .then(([categoryList, tagList]) => { setCategories(categoryList.items); setTags(tagList.items); })
      .catch(() => { /* lists stay as they are; the catalog itself still loads */ });
    return () => controller.abort();
  }, [online, listsVersion]);

  async function run(action: () => Promise<void>, done: string, failed: string) {
    if (!online || busy) return;
    setBusy(true); setError(''); setStatus('');
    try {
      await action();
      setStatus(done); setQuery('');
    } catch (e) {
      setError(e instanceof HttpError && e.status >= 400 && e.status < 500 ? `${failed}: ${e.message}` : `${failed}. Bitte prüfen.`);
    } finally {
      setBusy(false);
      setReload(n => n + 1);
    }
  }
  const path = `/api/v1/articles/${encodeURIComponent(articleId)}`;
  const attach = (tagId: string) => run(() => request(`${path}/tags/${tagId}`, mutation('PUT', {})).then(() => undefined), 'Schlagwort hinzugefügt.', 'Schlagwort nicht gespeichert');
  const detach = (tag: Item) => { restoreFocus.current = true; return run(() => request(`${path}/tags/${tag.id}`, mutation('DELETE', {})).then(() => undefined), 'Schlagwort entfernt.', 'Entfernen nicht bestätigt'); };
  async function createAndAttach(label: string) {
    let tag: Item;
    try {
      tag = await request<Item>('/api/v1/tags', mutation('POST', { label }));
    } catch (e) {
      // Another tab or the worker may have created it meanwhile: attach the existing active tag.
      if (!(e instanceof HttpError && e.status === 409)) throw e;
      const existing = (await request<{ items: Item[] }>('/api/v1/tags')).items.find(item => norm(item.label) === norm(label) && !item.archivedAt);
      if (!existing) throw new Error('Das Schlagwort existiert bereits und ist archiviert.', { cause: e });
      tag = existing;
    }
    setListsVersion(n => n + 1);
    await request(`${path}/tags/${tag.id}`, mutation('PUT', {}));
  }
  const changeCategory = (categoryId: string) => {
    if (!state || categoryId === state.category.id) return;
    const label = categories.find(item => item.id === categoryId)?.label ?? '';
    void run(async () => {
      await request(`${path}/category`, mutation('PATCH', { categoryId }));
      onCategoryChanged({ id: categoryId, label });
    }, 'Kategorie gespeichert.', 'Kategorie nicht gespeichert');
  };

  const attached = new Set(state?.tags.map(tag => tag.id) ?? []);
  const available = tags.filter(tag => !tag.archivedAt && !attached.has(tag.id));
  const typed = norm(query);
  const exact = typed ? tags.find(tag => norm(tag.label) === typed) : undefined;
  const suggestions = typed ? available.filter(tag => norm(tag.label).includes(typed)).slice(0, 8) : [];
  const createable = typed.length > 0 && !exact && query.trim().length > 0;
  const activeCategories = categories.filter(item => !item.archivedAt);

  function submit() {
    if (exact && !exact.archivedAt) { if (!attached.has(exact.id)) void attach(exact.id); return; }
    if (exact?.archivedAt) { setError(`„${exact.label}“ ist archiviert und kann nicht hinzugefügt werden.`); return; }
    if (suggestions[0]) { void attach(suggestions[0].id); return; }
    if (createable) void run(() => createAndAttach(query.trim()), 'Neues Schlagwort angelegt und hinzugefügt.', 'Schlagwort nicht angelegt');
  }

  return <section aria-labelledby="catalog-heading" className="space-y-3">
    <h3 id="catalog-heading" className="text-sm font-semibold text-slate-900">Kategorie und Schlagwörter</h3>
    {!online && <p role="status" className="text-sm text-slate-600">Offline. Änderungen sind nicht möglich.</p>}
    {loadFailed && <p role="alert" className="text-sm text-red-800">Kategorie und Schlagwörter konnten nicht geladen werden.</p>}
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
    {!state ? <p className="text-sm text-slate-600">Wird geladen…</p> : <>
      <label className="flex max-w-sm flex-col gap-1 text-sm font-medium text-slate-700">Kategorie
        <select value={state.category.id} disabled={!online} onChange={event => changeCategory(event.target.value)}
          className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-normal text-slate-900">
          {state.category.archivedAt && <option value={state.category.id} disabled>{state.category.label} (archiviert)</option>}
          {!activeCategories.some(item => item.id === state.category.id) && !state.category.archivedAt && <option value={state.category.id}>{state.category.label}</option>}
          {activeCategories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <div>
        <p className="mb-2 text-sm font-medium text-slate-700">Schlagwörter</p>
        {state.tags.length === 0 ? <p className="text-sm text-slate-500">Noch keine Schlagwörter.</p> :
          <ul className="flex flex-wrap gap-2">{state.tags.map(tag => <li key={tag.id} className={chip}>
            <span className="min-w-0 truncate">{tag.label}{tag.archivedAt && <span className="text-slate-500"> (archiviert)</span>}</span>
            <button type="button" disabled={!online} aria-label={`Schlagwort ${tag.label} entfernen`} onClick={() => void detach(tag)}
              className="grid size-11 shrink-0 place-items-center rounded-full text-lg leading-none text-brand-800 hover:bg-brand-100 disabled:opacity-50">×</button>
          </li>)}</ul>}
      </div>
      <form className="relative max-w-md" onSubmit={event => { event.preventDefault(); submit(); }}>
        <label htmlFor={inputId} className="mb-1 block text-sm font-medium text-slate-700">Schlagwort hinzufügen</label>
        <div className="flex gap-2">
          <input id={inputId} ref={input} type="text" autoComplete="off" maxLength={200} value={query} disabled={!online} onChange={event => setQuery(event.target.value)}
            placeholder="Suchen oder neu anlegen" aria-controls={`${inputId}-list`} aria-autocomplete="list"
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900" />
          <button type="submit" disabled={!online || busy || (!suggestions.length && !createable && !exact)}
            className="min-h-11 shrink-0 rounded-lg border border-brand-700 bg-brand-700 px-3 text-sm font-medium text-white disabled:opacity-40">Hinzufügen</button>
        </div>
        {typed && <ul id={`${inputId}-list`} className="mt-1 divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 bg-white text-sm shadow-md">
          {suggestions.map(tag => <li key={tag.id}><button type="button" disabled={busy} onClick={() => void attach(tag.id)} className="flex min-h-11 w-full items-center px-3 text-left hover:bg-brand-50">{tag.label}</button></li>)}
          {createable && <li><button type="button" disabled={busy} onClick={() => void run(() => createAndAttach(query.trim()), 'Neues Schlagwort angelegt und hinzugefügt.', 'Schlagwort nicht angelegt')} className="flex min-h-11 w-full items-center px-3 text-left text-brand-800 hover:bg-brand-50">„{query.trim()}“ neu anlegen</button></li>}
          {!suggestions.length && !createable && <li className="px-3 py-2 text-slate-500">Kein passendes Schlagwort.</li>}
        </ul>}
      </form>
    </>}
  </section>;
}
