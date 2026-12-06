import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { fallbackCategoryId } from '../shared/taxonomy';
import { mutation, request } from './api';
import { changedParts, clearParts, type CatalogDraft } from './settings-logic';
import { archivedBadge, CreateForm, field, input, NoteText, offlineNotice, primary, protectedBadge, SaveBar, secondary, SettingHelp, useCatalogWrites } from './settings-ui';
import { TagSettings } from './TagSettings';

type Category = { id: string; label: string; archivedAt: string | null };
/** Props shared by both sections: only one editor is open on the whole tab, so one save bar suffices. */
export type SectionProps = { online: boolean; openId: string | null; onOpen: (id: string | null) => void; barSlot: HTMLElement | null };

/** Categories and tags as compact lists; a click opens one inline editor with every setting of the entry. */
export function CatalogSettings({ online, revision }: { online: boolean; revision: number }) {
  const [open, setOpen] = useState<{ kind: 'category' | 'tag'; id: string } | null>(null);
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const openIn = (kind: 'category' | 'tag') => open?.kind === kind ? open.id : null;
  const onOpen = (kind: 'category' | 'tag') => (id: string | null) => setOpen(id ? { kind, id } : null);
  return <div className="space-y-10">
    {!online && <p role="status" className={offlineNotice}>Offline. Änderungen am Katalog sind nicht möglich.</p>}
    <CategorySection online={online} openId={openIn('category')} onOpen={onOpen('category')} barSlot={barSlot} />
    <TagSettings online={online} revision={revision} openId={openIn('tag')} onOpen={onOpen('tag')} barSlot={barSlot} />
    <div ref={setBarSlot} />
  </div>;
}

function CategorySection({ online, openId, onOpen, barSlot }: SectionProps) {
  const [items, setItems] = useState<Category[]>([]);
  const [loadError, setLoadError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, CatalogDraft>>({});
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const result = await request<{ items: Category[] }>('/api/v1/categories');
      if (current === sequence.current) { setItems(result.items); setLoadError(''); }
    } catch (e) {
      if (current === sequence.current) setLoadError(e instanceof Error ? e.message : 'Kategorien konnten nicht geladen werden.');
    }
  }, []);
  useEffect(() => {
    if (online) void load();
    return () => { sequence.current++; };
  }, [load, online]);
  const { locked, status, notes, write } = useCatalogWrites(online, load);

  const path = (id: string) => `/api/v1/categories/${encodeURIComponent(id)}`;
  const nameField = (id: string) => `category-panel-${id}-label`;
  const focusName = (id: string) => () => document.getElementById(nameField(id));
  const create = (label: string) => write(async () => { await request('/api/v1/categories', mutation('POST', { label })); return 'Kategorie angelegt.'; });
  function save(item: Category, event: FormEvent) {
    event.preventDefault();
    const label = drafts[item.id]?.label;
    if (label === undefined || !changedParts(item, drafts[item.id]!).length) return;
    void write(async () => {
      const saved = await request<Category>(path(item.id), mutation('PATCH', { label }));
      setItems(current => current.map(entry => entry.id === item.id ? { ...entry, label: saved.label } : entry));
      setDrafts(current => clearParts(current, item.id, ['label']));
      return `Kategorie „${saved.label}“ gespeichert.`;
    }, { id: item.id, focus: focusName(item.id) });
  }
  const archive = (item: Category) => write(async () => { await request(path(item.id), mutation('PATCH', { archived: true })); return `Kategorie „${item.label}“ archiviert.`; }, { id: `${item.id}:actions`, focus: focusName(item.id) });

  const openItem = items.find(item => item.id === openId);
  const openDirty = openItem ? changedParts(openItem, drafts[openItem.id] ?? {}).length > 0 : false;

  return <section aria-labelledby="categories-heading" className="space-y-3">
    <SettingHelp topic="Kategorien und Archivieren" beside={<h2 id="categories-heading" className="text-lg font-semibold text-slate-900">Kategorien</h2>}>
      Jeder Artikel hat genau eine Kategorie. Archivieren verhindert neue Zuordnungen; bisherige bleiben erhalten. „Nicht zugeordnet“ dient als Auffangkategorie und kann nicht archiviert werden.
    </SettingHelp>
    <CreateForm label="Neue Kategorie" button="Kategorie anlegen" disabled={locked} create={create} />
    <NoteText note={status} />
    {loadError && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="text-sm text-red-800">{loadError}</p>
      <button type="button" disabled={!online} onClick={() => void load()} className={secondary}>Erneut laden</button></div>}
    {items.length === 0 && !loadError && <p className="text-sm text-slate-500">Noch keine Kategorien.</p>}
    {items.length > 0 && <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">{items.map(item => {
      const isOpen = openId === item.id;
      const panelId = `category-panel-${item.id}`;
      const draft = drafts[item.id] ?? {};
      const dirty = changedParts(item, draft).length > 0;
      return <li key={item.id}>
        <button type="button" aria-expanded={isOpen} aria-controls={panelId} onClick={() => onOpen(isOpen ? null : item.id)}
          className="flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
          <span className="min-w-0 wrap-anywhere font-semibold text-slate-900">{item.label}</span>
          {item.id === fallbackCategoryId && <span className={protectedBadge}>Geschützt</span>}
          {item.archivedAt && <span className={archivedBadge}>Archiviert</span>}
          {dirty && <span className="text-xs font-medium text-amber-800">ungespeichert</span>}
        </button>
        {isOpen && <div id={panelId} role="group" aria-label={`${item.label} bearbeiten`} className="space-y-4 border-t border-slate-200 bg-slate-50 px-4 py-4">
          <form id={`category-form-${item.id}`} className="space-y-4" onSubmit={event => save(item, event)}>
            <label className={`${field} max-w-md`}>Name
              <input id={nameField(item.id)} required maxLength={200} value={draft.label ?? item.label} disabled={locked}
                onChange={event => setDrafts(current => ({ ...current, [item.id]: { ...current[item.id], label: event.target.value } }))} className={input} /></label>
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" disabled={locked || !dirty} className={primary}>Speichern</button>
              <NoteText note={notes[item.id]} />
            </div>
          </form>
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
