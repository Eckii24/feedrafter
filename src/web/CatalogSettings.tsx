import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { fallbackCategoryId } from '../shared/taxonomy';
import { mutation, request } from './api';
import { loadPreferences, type Preference } from './preferences';
import { changedParts, clearParts, parseOffset, type CatalogDraft } from './settings-logic';
import { archivedBadge, catalogError, CreateForm, decimal, field, input, NoteText, offlineNotice, offsetError, primary, protectedBadge, SaveBar, SectionHeader, secondary, useCatalogWrites } from './settings-ui';
import { TagPolicySettings, useTagPolicy } from './TagPolicySettings';
import { TagSettings } from './TagSettings';
import { OffsetToggle, Votes } from './Weighting';

type Category = { id: string; label: string; archivedAt: string | null };
/** Props shared by both sections: only one editor is open on the whole tab, so one save bar suffices. */
export type SectionProps = { online: boolean; openId: string | null; onOpen: (id: string | null) => void; barSlot: HTMLElement | null };

/** Categories and tags as compact lists; a click opens one inline editor with every setting of the entry. */
export function CatalogSettings({ online, revision }: { online: boolean; revision: number }) {
  const [open, setOpen] = useState<{ kind: 'category' | 'tag'; id: string } | null>(null);
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const [activeTags, setActiveTags] = useState<number | null>(null);
  const tagPolicy = useTagPolicy(online);
  const openIn = (kind: 'category' | 'tag') => open?.kind === kind ? open.id : null;
  const onOpen = (kind: 'category' | 'tag') => (id: string | null) => setOpen(id ? { kind, id } : null);
  return <div className="space-y-10">
    {!online && <p role="status" className={offlineNotice}>Offline. Änderungen am Katalog sind nicht möglich.</p>}
    <CategorySection online={online} revision={revision} openId={openIn('category')} onOpen={onOpen('category')} barSlot={barSlot} />
    <TagSettings online={online} revision={revision} openId={openIn('tag')} onOpen={onOpen('tag')} barSlot={barSlot} policy={tagPolicy.policy} onActiveTags={setActiveTags} />
    <TagPolicySettings online={online} activeTags={activeTags} state={tagPolicy} />
    <div ref={setBarSlot} />
  </div>;
}

function CategorySection({ online, revision, openId, onOpen, barSlot }: SectionProps & { revision: number }) {
  const [items, setItems] = useState<Category[]>([]);
  const [prefs, setPrefs] = useState<Record<string, Preference>>({});
  const [loadError, setLoadError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, CatalogDraft>>({});
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    try {
      // Weights are optional detail: the list itself must still load without them.
      const [result, preferences] = await Promise.all([request<{ items: Category[] }>('/api/v1/categories'), loadPreferences('categories').catch(() => null)]);
      if (current === sequence.current) { setItems(result.items); if (preferences) setPrefs(preferences); setLoadError(''); }
    } catch (e) {
      if (current === sequence.current) setLoadError(e instanceof Error ? e.message : 'Kategorien konnten nicht geladen werden.');
    }
  }, []);
  useEffect(() => {
    if (online) void load();
    return () => { sequence.current++; };
  }, [load, online]);
  // A changed half-life changes every weight: read them again.
  const lastRevision = useRef(revision);
  useEffect(() => {
    if (lastRevision.current === revision) return;
    lastRevision.current = revision;
    if (online) void load();
  }, [revision, online, load]);
  const { locked, status, notes, write } = useCatalogWrites(online, load);

  const path = (id: string) => `/api/v1/categories/${encodeURIComponent(id)}`;
  const savedOf = (item: Category) => ({ label: item.label, manualOffset: prefs[item.id]?.manualOffset });
  const nameField = (id: string) => `category-panel-${id}-label`;
  const focusName = (id: string) => () => document.getElementById(nameField(id));
  const create = (label: string) => write(async () => { await request('/api/v1/categories', mutation('POST', { label })); return 'Kategorie angelegt.'; }, { id: 'create' });
  function save(item: Category, event: FormEvent) {
    event.preventDefault();
    const draft = drafts[item.id] ?? {};
    const parts = changedParts(savedOf(item), draft);
    if (!parts.length) return;
    void write(async () => {
      let label = item.label; let savedAny = false;
      const failed: string[] = [];
      for (const part of parts) {
        try {
          if (part === 'label') {
            const saved = await request<Category>(path(item.id), mutation('PATCH', { label: draft.label }));
            label = saved.label;
            setItems(current => current.map(entry => entry.id === item.id ? { ...entry, label: saved.label } : entry));
          } else {
            const value = parseOffset(draft.offset ?? '');
            if (value === null) throw new Error('Manueller Ausgleich ist keine Zahl');
            await request(`${path(item.id)}/preference`, mutation('PATCH', { manualOffset: value }));
          }
          savedAny = true;
          setDrafts(current => clearParts(current, item.id, [part]));
        } catch (e) {
          // A lone name problem keeps its short message; with several parts each failure is named.
          if (parts.length === 1 && part === 'label') throw e;
          failed.push(`${part === 'label' ? 'Name' : 'Ausgleich'}: ${part === 'label' ? catalogError(e) : offsetError(e, 'Kategorie')}`);
        }
      }
      if (failed.length) {
        if (savedAny) await load();
        throw new Error(`${item.label}: nicht gespeichert – ${failed.join('; ')}. Deine Eingabe bleibt erhalten.`);
      }
      return `Kategorie „${label}“ gespeichert.`;
    }, { id: item.id, focus: focusName(item.id) });
  }
  const archive = (item: Category) => write(async () => { await request(path(item.id), mutation('PATCH', { archived: true })); return `Kategorie „${item.label}“ archiviert.`; }, { id: `${item.id}:actions`, focus: focusName(item.id) });

  const openItem = items.find(item => item.id === openId);
  const openDirty = openItem ? changedParts(savedOf(openItem), drafts[openItem.id] ?? {}).length > 0 : false;

  return <section aria-labelledby="categories-heading" className="space-y-3">
    <SectionHeader id="categories-heading" title="Kategorien" description="Öffne eine Kategorie, um Name, Gewicht und Stimmen zu bearbeiten."
      help="Jeder Artikel hat genau eine Kategorie. Archivieren verhindert neue Zuordnungen; bisherige bleiben erhalten. „Nicht zugeordnet“ dient als Auffangkategorie und kann nicht archiviert werden."
      action={<CreateForm label="Neue Kategorie" trigger="Kategorie" button="Kategorie anlegen" disabled={locked} error={notes.create?.text} create={create} />} />
    <NoteText note={status} />
    {loadError && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="text-sm text-red-800">{loadError}</p>
      <button type="button" disabled={!online} onClick={() => void load()} className={secondary}>Erneut laden</button></div>}
    {items.length === 0 && !loadError && <p className="text-sm text-slate-500">Noch keine Kategorien.</p>}
    {items.length > 0 && <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-surface shadow-sm">{items.map(item => {
      const isOpen = openId === item.id;
      const panelId = `category-panel-${item.id}`;
      const draft = drafts[item.id] ?? {};
      const dirty = changedParts(savedOf(item), draft).length > 0;
      const pref = prefs[item.id];
      return <li key={item.id}>
        <button type="button" aria-expanded={isOpen} aria-controls={panelId} onClick={() => onOpen(isOpen ? null : item.id)}
          className="flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
          <span className="min-w-0 wrap-anywhere font-semibold text-slate-900">{item.label}</span>
          {item.id === fallbackCategoryId && <span className={protectedBadge}>Geschützt</span>}
          {item.archivedAt && <span className={archivedBadge}>Archiviert</span>}
          {dirty && <span className="text-xs font-medium text-amber-800">ungespeichert</span>}
          {pref && item.id !== fallbackCategoryId && <span className="basis-full text-sm text-slate-600 sm:ml-auto sm:basis-auto">Gewicht {decimal(pref.weight)} · Stimmen +{pref.positive} / −{pref.negative}{pref.manualOffset !== 0 ? ` · Ausgleich ${decimal(pref.manualOffset)}` : ''}</span>}
        </button>
        {isOpen && <div id={panelId} role="group" aria-label={`${item.label} bearbeiten`} className="space-y-4 border-t border-slate-200 bg-slate-50 px-4 py-4">
          <form id={`category-form-${item.id}`} className="space-y-4" onSubmit={event => save(item, event)}>
            <label className={`${field} max-w-md`}>Name
              <input id={nameField(item.id)} required maxLength={200} value={draft.label ?? item.label} disabled={locked}
                onChange={event => setDrafts(current => ({ ...current, [item.id]: { ...current[item.id], label: event.target.value } }))} className={input} /></label>
            {pref && item.id !== fallbackCategoryId && <OffsetToggle dirty={draft.offset !== undefined && draft.offset !== String(pref.manualOffset)}
              field={<div className="flex min-w-0 flex-col gap-1"><label htmlFor={`${panelId}-offset`} className="text-sm font-medium text-slate-700">Manueller Ausgleich</label>
                <input id={`${panelId}-offset`} type="number" step="any" inputMode="decimal" aria-describedby={`${panelId}-offset-hint`} required value={draft.offset ?? String(pref.manualOffset)} disabled={locked}
                  onChange={event => setDrafts(current => ({ ...current, [item.id]: { ...current[item.id], offset: event.target.value } }))} className={input} />
                <span id={`${panelId}-offset-hint`} className="text-xs text-slate-600">Wird zu den abklingenden Stimmen addiert.</span></div>} />}
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" disabled={locked || !dirty} className={primary}>Speichern</button>
              <NoteText note={notes[item.id]} />
            </div>
          </form>
          {pref && item.id !== fallbackCategoryId && <div className="border-t border-slate-200 pt-4"><Votes kind="categories" id={item.id} name={item.label} votes={pref.positive + pref.negative} online={online} disabled={locked} onChanged={load} /></div>}
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4 text-sm text-slate-700">
            {item.id === fallbackCategoryId ? <span>Geschützt: Standardkategorie für nicht zugeordnete Artikel; sie kann nicht archiviert werden.</span>
              : item.archivedAt ? <span>Archiviert: wird nicht mehr vergeben.</span>
              : <><button type="button" disabled={locked} onClick={() => void archive(item)} className={secondary}>Archivieren</button>
                <span>Archivierte Kategorien werden nicht mehr vergeben.</span></>}
            <NoteText note={notes[`${item.id}:actions`]} />
          </div>
        </div>}
      </li>;
    })}</ul>}
    {barSlot && openItem && openDirty && createPortal(
      <SaveBar name={openItem.label} formId={`category-form-${openItem.id}`} canSave={!locked} onDiscard={() => setDrafts(current => clearParts(current, openItem.id, ['label', 'offset']))} />, barSlot)}
  </section>;
}
