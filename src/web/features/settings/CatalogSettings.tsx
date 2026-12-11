import { signalCount, signedPreference } from '../../lib/format';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { fallbackCategoryId } from '../../../shared/taxonomy';
import { mutation, request } from '../../lib/api';
import { useConfirm } from '../../lib/confirm';
import { loadPreferences, type Preference } from '../preferences/preferences';
import { changedParts, clearParts, parseOffset, type CatalogDraft } from './settings-logic';
import { archivedBadge, catalogError, CreateForm, decimal, Fact, field, input, Modal, NoteText, offlineNotice, offsetError, primary, protectedBadge, SectionHeader, secondary, SortSelect, useCatalogWrites, type ShowArticles } from './settings-ui';
import { TagPolicySettings, useTagPolicy } from './TagPolicySettings';
import { TagSettings } from './TagSettings';
import { Votes } from '../preferences/Weighting';
import { useUnsavedChanges } from '../../lib/unsaved';

type Category = { id: string; label: string; archivedAt: string | null };
/** Props shared by both sections: one entry is open on the whole tab; editing happens in a dialog. */
export type SectionProps = { online: boolean; openId: string | null; onOpen: (id: string | null) => void; onShowArticles: ShowArticles };

/** Categories and tags as sortable lists; a row opens its values read-only, "Bearbeiten" opens a dialog. */
export function CatalogSettings({ online, revision, onShowArticles }: { online: boolean; revision: number; onShowArticles: ShowArticles }) {
  const [open, setOpen] = useState<{ kind: 'category' | 'tag'; id: string } | null>(null);
  const [activeTags, setActiveTags] = useState<number | null>(null);
  const tagPolicy = useTagPolicy(online);
  const openIn = (kind: 'category' | 'tag') => open?.kind === kind ? open.id : null;
  const onOpen = (kind: 'category' | 'tag') => (id: string | null) => setOpen(id ? { kind, id } : null);
  return <div className="space-y-10">
    {!online && <p role="status" className={offlineNotice}>Offline. Änderungen am Katalog sind nicht möglich.</p>}
    <CategorySection online={online} revision={revision} openId={openIn('category')} onOpen={onOpen('category')} onShowArticles={onShowArticles} />
    <TagSettings online={online} revision={revision} openId={openIn('tag')} onOpen={onOpen('tag')} onShowArticles={onShowArticles} policy={tagPolicy.policy} onActiveTags={setActiveTags} />
    <TagPolicySettings online={online} activeTags={activeTags} state={tagPolicy} />
  </div>;
}

type CategorySort = 'name' | 'articles' | 'votes' | 'preference';
const categorySortText: Record<CategorySort, string> = { name: 'Name', articles: 'Artikel', votes: 'Stimmen', preference: 'Präferenz' };
const collator = new Intl.Collator('de', { sensitivity: 'base' });

function CategorySection({ online, revision, openId, onOpen, onShowArticles }: SectionProps & { revision: number }) {
  const confirm = useConfirm();
  const [items, setItems] = useState<Category[]>([]);
  const [prefs, setPrefs] = useState<Record<string, Preference>>({});
  const [loadError, setLoadError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, CatalogDraft>>({});
  const [editId, setEditId] = useState<string | null>(null);
  const [sort, setSort] = useState<CategorySort>('name');
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    try {
      // Preferences are optional detail: the list itself must still load without them.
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
  // Changed preference settings change every preference: read them again.
  const lastRevision = useRef(revision);
  useEffect(() => {
    if (lastRevision.current === revision) return;
    lastRevision.current = revision;
    if (online) void load();
  }, [revision, online, load]);
  const { locked, status, notes, write } = useCatalogWrites(online, load);

  const path = (id: string) => `/api/v1/categories/${encodeURIComponent(id)}`;
  const savedOf = (item: Category) => ({ label: item.label, manualOffset: prefs[item.id]?.manualOffset });
  useUnsavedChanges(items.some(item => changedParts(savedOf(item), drafts[item.id] ?? {}).length > 0));
  const nameField = (id: string) => `category-panel-${id}-label`;
  const editButton = (id: string) => `category-edit-${id}`;
  const create = (label: string) => write(async () => { await request('/api/v1/categories', mutation('POST', { label })); return 'Kategorie angelegt.'; }, { id: 'create' });
  const close = (id: string) => {
    setEditId(null); setDrafts(current => clearParts(current, id, ['label', 'offset']));
    requestAnimationFrame(() => document.getElementById(editButton(id))?.focus());
  };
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
      setEditId(null);
      return `Kategorie „${label}“ gespeichert.`;
    }, { id: item.id, focus: ok => document.getElementById(ok ? editButton(item.id) : nameField(item.id)) });
  }
  const archive = async (item: Category) => {
    if (!await confirm({ title: 'Kategorie archivieren?', message: `Kategorie „${item.label}“ archivieren? Sie wird dann nicht mehr vergeben; bisherige Zuordnungen bleiben.`, confirmLabel: 'Archivieren', danger: true })) return;
    void write(async () => { await request(path(item.id), mutation('PATCH', { archived: true })); setEditId(null); return `Kategorie „${item.label}“ archiviert.`; },
      { id: `${item.id}:actions`, focus: () => document.getElementById(editButton(item.id)) });
  };

  const stats = (pref: Preference | undefined) => pref ? { articles: pref.articleCount, votes: pref.positive + pref.negative, preference: pref.preference } : { articles: 0, votes: 0, preference: 0 };
  const sorted = [...items].sort((a, b) => (sort === 'name' ? 0 : stats(prefs[b.id])[sort] - stats(prefs[a.id])[sort]) || collator.compare(a.label, b.label));

  return <section aria-labelledby="categories-heading" className="space-y-3">
    <SectionHeader id="categories-heading" title="Kategorien" description="Öffne eine Kategorie für Präferenz, Stimmen und ihre Artikel."
      help="Jeder Artikel hat genau eine Kategorie. Archivieren verhindert neue Zuordnungen; bisherige bleiben erhalten. „Nicht zugeordnet“ dient als Auffangkategorie und kann nicht archiviert werden."
      action={<CreateForm label="Neue Kategorie" trigger="Kategorie" button="Kategorie anlegen" disabled={locked} error={notes.create?.text} create={create} />} />
    {items.length > 1 && <SortSelect id="category-sort" value={sort} options={categorySortText} onChange={value => setSort(value as CategorySort)} />}
    <NoteText note={status} />
    {loadError && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="text-sm text-red-800">{loadError}</p>
      <button type="button" disabled={!online} onClick={() => void load()} className={secondary}>Erneut laden</button></div>}
    {items.length === 0 && !loadError && <p className="text-sm text-slate-500">Noch keine Kategorien.</p>}
    {items.length > 0 && <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-surface shadow-sm">{sorted.map(item => {
      const isOpen = openId === item.id;
      const panelId = `category-panel-${item.id}`;
      const draft = drafts[item.id] ?? {};
      const dirty = changedParts(savedOf(item), draft).length > 0;
      const pref = prefs[item.id];
      const fallback = item.id === fallbackCategoryId;
      return <li key={item.id}>
        <button type="button" aria-expanded={isOpen} aria-controls={panelId} onClick={() => onOpen(isOpen ? null : item.id)}
          className="flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
          <span className="min-w-0 wrap-anywhere font-semibold text-slate-900">{item.label}</span>
          {fallback && <span className={protectedBadge}>Geschützt</span>}
          {item.archivedAt && <span className={archivedBadge}>Archiviert</span>}
          {pref && !fallback && <span className="basis-full text-sm text-slate-600 sm:ml-auto sm:basis-auto">{pref.articleCount} Artikel · Präferenz {signedPreference(pref.preference)}</span>}
        </button>
        {isOpen && <div id={panelId} role="group" aria-label={item.label} className="space-y-4 border-t border-slate-200 bg-slate-50 px-4 py-4">
          {pref && !fallback && <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            <Fact label="Artikel">{pref.articleCount}</Fact>
            <Fact label="Präferenz">{signedPreference(pref.preference)} · {signalCount(pref.signals)} · Stimmen +{pref.positive} / −{pref.negative}</Fact>
            <Fact label="Manueller Ausgleich">{decimal(pref.manualOffset)}</Fact>
          </dl>}
          {fallback && <p className="text-sm text-slate-700">Geschützt: Standardkategorie für nicht zugeordnete Artikel; sie kann nicht archiviert werden und hat keine Präferenz.</p>}
          {item.archivedAt && <p className="text-sm text-slate-700">Archiviert: wird nicht mehr vergeben.</p>}
          <NoteText note={notes[`${item.id}:actions`]} />
          <div className="flex flex-wrap gap-2">
            <button id={editButton(item.id)} type="button" disabled={locked} onClick={() => setEditId(item.id)} className={primary}>Bearbeiten</button>
            <button type="button" onClick={() => onShowArticles({ categories: [item.id] })} className={secondary}>Artikel anzeigen</button>
          </div>
          {pref && !fallback && <div className="border-t border-slate-200 pt-4"><Votes kind="categories" id={item.id} name={item.label} votes={pref.positive + pref.negative} online={online} disabled={locked} onChanged={load} /></div>}
          {editId === item.id && <Modal title={`Kategorie bearbeiten: ${item.label}`} onClose={() => close(item.id)}>
            <form id={`category-form-${item.id}`} className="space-y-4" onSubmit={event => save(item, event)}>
              <label className={field}>Name
                <input id={nameField(item.id)} required maxLength={200} value={draft.label ?? item.label} disabled={locked}
                  onChange={event => setDrafts(current => ({ ...current, [item.id]: { ...current[item.id], label: event.target.value } }))} className={input} /></label>
              {pref && !fallback && <div className="flex min-w-0 flex-col gap-1"><label htmlFor={`${panelId}-offset`} className="text-sm font-medium text-slate-700">Manueller Ausgleich</label>
                <input id={`${panelId}-offset`} type="number" step="any" inputMode="decimal" aria-describedby={`${panelId}-offset-hint`} required value={draft.offset ?? String(pref.manualOffset)} disabled={locked}
                  onChange={event => setDrafts(current => ({ ...current, [item.id]: { ...current[item.id], offset: event.target.value } }))} className={input} />
                <span id={`${panelId}-offset-hint`} className="text-xs text-slate-600">Wird zu den abklingenden Stimmen addiert.</span></div>}
              {notes[item.id]?.tone === 'error' && <NoteText note={notes[item.id]} />}
              {notes[`${item.id}:actions`]?.tone === 'error' && <NoteText note={notes[`${item.id}:actions`]} />}
              <div className="flex flex-row-reverse flex-wrap justify-start gap-2">
                <button type="submit" disabled={locked || !dirty} className={primary}>Speichern</button>
                <button type="button" onClick={() => close(item.id)} className={secondary}>Abbrechen</button>
                {!fallback && !item.archivedAt && <button type="button" disabled={locked} onClick={() => void archive(item)} className={`${secondary} mr-auto text-red-800`}>Archivieren</button>}
              </div>
            </form>
          </Modal>}
        </div>}
      </li>;
    })}</ul>}
  </section>;
}
