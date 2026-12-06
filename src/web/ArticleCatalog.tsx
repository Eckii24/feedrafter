import { useEffect, useRef, useState } from 'react';
import { HttpError, isAbort, mutation, request } from './api';
import { createTag, TagChips, TagPicker, type TagRef } from './TagPicker';

type State = { category: TagRef; tags: TagRef[]; assignmentRevision: number };

/** Category (saved on change) and tags as removable chips with an add field: existing tags or a new one. */
export function ArticleCatalog({ articleId, online, token, onCategoryChanged }: { articleId: string; online: boolean; token: number; onCategoryChanged(category: { id: string; label: string }): void }) {
  const [state, setState] = useState<State | null>(null);
  const [categories, setCategories] = useState<TagRef[]>([]);
  const [tags, setTags] = useState<TagRef[]>([]);
  const [listsVersion, setListsVersion] = useState(0);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [status, setStatus] = useState('');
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
    Promise.all([request<{ items: TagRef[] }>('/api/v1/categories', { signal: controller.signal }), request<{ items: TagRef[] }>('/api/v1/tags', { signal: controller.signal })])
      .then(([categoryList, tagList]) => { setCategories(categoryList.items); setTags(tagList.items); })
      .catch(() => { /* lists stay as they are; the catalog itself still loads */ });
    return () => controller.abort();
  }, [online, listsVersion]);

  async function run(action: () => Promise<void>, done: string, failed: string): Promise<boolean> {
    if (!online || busy) return false;
    setBusy(true); setError(''); setStatus('');
    try {
      await action();
      setStatus(done);
      return true;
    } catch (e) {
      setError(e instanceof HttpError && e.status >= 400 && e.status < 500 ? `${failed}: ${e.message}` : `${failed}. Bitte prüfen.`);
      return false;
    } finally {
      setBusy(false);
      setReload(n => n + 1);
    }
  }
  const path = `/api/v1/articles/${encodeURIComponent(articleId)}`;
  const attachTo = (tagId: string) => request(`${path}/tags/${tagId}`, mutation('PUT', {})).then(() => undefined);
  const attach = (tag: TagRef) => run(() => attachTo(tag.id), 'Schlagwort hinzugefügt.', 'Schlagwort nicht gespeichert');
  const detach = (tag: TagRef) => { restoreFocus.current = true; return run(() => request(`${path}/tags/${tag.id}`, mutation('DELETE', {})).then(() => undefined), 'Schlagwort entfernt.', 'Entfernen nicht bestätigt'); };
  const createAndAttach = (label: string) => run(async () => {
    const tag = await createTag(label);
    setListsVersion(n => n + 1);
    await attachTo(tag.id);
  }, 'Neues Schlagwort angelegt und hinzugefügt.', 'Schlagwort nicht angelegt');
  const changeCategory = (categoryId: string) => {
    if (!state || categoryId === state.category.id) return;
    const label = categories.find(item => item.id === categoryId)?.label ?? '';
    void run(async () => {
      await request(`${path}/category`, mutation('PATCH', { categoryId }));
      onCategoryChanged({ id: categoryId, label });
    }, 'Kategorie gespeichert.', 'Kategorie nicht gespeichert');
  };

  const activeCategories = categories.filter(item => !item.archivedAt);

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
        <TagChips tags={state.tags} disabled={!online || busy} empty="Noch keine Schlagwörter." onRemove={tag => void detach(tag)} />
      </div>
      <TagPicker label="Schlagwort hinzufügen" options={tags} attached={new Set(state.tags.map(tag => tag.id))} disabled={!online || busy} inputRef={input}
        onPick={attach} onCreate={createAndAttach} />
    </>}
  </section>;
}
