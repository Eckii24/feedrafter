import { signalCount, signedPreference } from '../../lib/format';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { fallbackCategoryId } from '../../../shared/taxonomy';
import { HttpError, mutation, request } from '../../lib/api';
import { changedSections, choiceOf, clearSaved, overrideOf, parseOffset, without, type Choice, type Draft, type Section } from './settings-logic';
import { loadPreferences, type Preference } from '../preferences/preferences';
import { AddButton, decimal, Fact, Modal, SectionHeader, SettingHelp, SortSelect, useFocusRestore, type ShowArticles } from './settings-ui';
import { createTag, TagChips, TagPicker, type TagRef } from '../../lib/TagPicker';
import { Votes } from '../preferences/Weighting';
import { useUnsavedChanges } from '../../lib/unsaved';

type SourceRow = { id: string; title: string | null; articleCount: number; unreadCount: number; defaultCategory: TagRef | null; defaultTags: TagRef[]; manualOffset: number };
type Permissions = { sources: { id: string; contextId: string; externalFeedId: string; title: string | null; override: boolean | null }[]; hostRules: { host: string; allowed: boolean }[] };
type Weight = Pick<Preference, 'positive' | 'negative' | 'preference' | 'signals'>;
type Loaded = { sources: SourceRow[]; permissions: Permissions; weights: Record<string, Weight>; categories: TagRef[]; tags: TagRef[] };
type Note = { tone: 'ok' | 'error'; text: string };

const sectionLabel: Record<Section, string> = { defaults: 'Standardwerte', weight: 'Ausgleich', permission: 'Fallback-Freigabe' };
const errorText = (e: unknown) => e instanceof HttpError && e.status === 400 ? 'Ungültige Eingabe' : e instanceof HttpError && e.status === 404 ? 'Quelle nicht gefunden' : e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';

/** Human names only: the title, numbered when several sources share it. Technical IDs never appear. */
function displayNames(rows: SourceRow[]): Map<string, string> {
  const title = (row: SourceRow) => row.title?.trim() || 'Unbenannte Quelle';
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(title(row), (counts.get(title(row)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const names = new Map<string, string>();
  for (const row of rows) {
    const base = title(row);
    if ((counts.get(base) ?? 0) < 2) { names.set(row.id, base); continue; }
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    names.set(row.id, `${base} (${n})`);
  }
  return names;
}

type SourceSort = 'name' | 'articles' | 'unread' | 'preference' | 'votes';
const sourceSortText: Record<SourceSort, string> = { name: 'Name', articles: 'Artikel', unread: 'Ungelesene', preference: 'Präferenz', votes: 'Stimmen' };
const permissionText: Record<Choice, string> = { inherit: 'Standardregel', allow: 'Erlaubt', deny: 'Verboten' };
const collator = new Intl.Collator('de', { sensitivity: 'base' });

/** Name ascending; every count and the preference descending, ties by name. */
function sortSources(rows: SourceRow[], sort: SourceSort, names: Map<string, string>, weights: Record<string, Weight>): SourceRow[] {
  const name = (row: SourceRow) => names.get(row.id) ?? '';
  const key = (row: SourceRow) => sort === 'articles' ? row.articleCount : sort === 'unread' ? row.unreadCount
    : sort === 'preference' ? weights[row.id]?.preference ?? 0 : sort === 'votes' ? (weights[row.id]?.positive ?? 0) + (weights[row.id]?.negative ?? 0) : 0;
  return [...rows].sort((a, b) => (sort === 'name' ? 0 : key(b) - key(a)) || collator.compare(name(a), name(b)));
}

/**
 * Sources as a sortable compact list: a row opens its values read-only with "Bearbeiten" (a dialog for category,
 * default tags, manual offset and fallback permission), "Artikel anzeigen" (the reader filtered to it) and its votes.
 */
export function SourceSettings({ online, onShowArticles }: { online: boolean; onShowArticles: ShowArticles }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [sort, setSort] = useState<SourceSort>('name');
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(true);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState('');
  const [host, setHost] = useState('');
  const [hostAllowed, setHostAllowed] = useState<'allow' | 'deny'>('allow');
  const [hostNote, setHostNote] = useState<Note | null>(null);
  const [hostOpen, setHostOpen] = useState(false);
  const generation = useRef(0);
  const writes = useRef(false);
  const focus = useFocusRestore(writing);
  const locked = !online || !navigator.onLine || writing || loading || stale;

  async function load() {
    const current = ++generation.current;
    setLoading(true);
    try {
      const [sources, permissions, weights, categories, tags] = await Promise.all([
        request<{ items: SourceRow[] }>('/api/v1/settings/sources'),
        request<Permissions>('/api/v1/settings/source-permissions'),
        loadPreferences('sources'),
        request<{ items: TagRef[] }>('/api/v1/categories'),
        request<{ items: TagRef[] }>('/api/v1/tags'),
      ]);
      if (current !== generation.current) return;
      setData({ sources: sources.items, permissions, weights, categories: categories.items, tags: tags.items });
      setStale(false); setError('');
    } catch (e) {
      if (current === generation.current) { setStale(true); setError(`Quellen konnten nicht geladen werden: ${errorText(e)}`); }
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (online && navigator.onLine && !writes.current) void load();
  }, [online]);
  useEffect(() => () => { generation.current++; }, []);

  const setDraft = (id: string, patch: Draft) => setDrafts(current => ({ ...current, [id]: { ...current[id], ...patch } }));

  /** Sends one section; returns how to apply the confirmed value locally, so a failed refresh still shows what the server accepted. */
  async function write(section: Section, row: SourceRow, draft: Draft, data: Loaded): Promise<(current: Loaded) => Loaded> {
    const path = `/api/v1/sources/${encodeURIComponent(row.id)}`;
    const onSource = (change: Partial<SourceRow>) => (current: Loaded): Loaded => ({ ...current, sources: current.sources.map(item => item.id === row.id ? { ...item, ...change } : item) });
    if (section === 'defaults') {
      const categoryId = draft.categoryId ?? row.defaultCategory?.id ?? '';
      const tags = draft.tags ?? row.defaultTags;
      await request(`${path}/defaults`, mutation('PUT', { categoryId: categoryId || null, tagIds: tags.map(tag => tag.id) }));
      return onSource({ defaultCategory: data.categories.find(item => item.id === categoryId) ?? null, defaultTags: tags });
    }
    if (section === 'weight') {
      const value = parseOffset(draft.offset ?? '');
      if (value === null) throw new Error('Manueller Ausgleich ist keine Zahl');
      await request(`${path}/preference`, mutation('PATCH', { manualOffset: value }));
      return onSource({ manualOffset: value });
    }
    const override = overrideOf(draft.permission ?? 'inherit');
    await request(`${path}/fallback-permission`, mutation('PATCH', { override }));
    return (current: Loaded): Loaded => ({ ...current, permissions: { ...current.permissions, sources: current.permissions.sources.map(item => item.id === row.id ? { ...item, override } : item) } });
  }

  async function save(row: SourceRow, name: string, event: FormEvent) {
    event.preventDefault();
    if (locked || writes.current || !data) return;
    const draft = drafts[row.id] ?? {};
    const override = data.permissions.sources.find(source => source.id === row.id)?.override ?? null;
    const sections = changedSections(row, override, draft);
    if (sections.length === 0) return;
    writes.current = true; setWriting(true);
    focus.start(document.body);
    const saved: Section[] = []; const failed: string[] = [];
    for (const section of sections) {
      try { const apply = await write(section, row, draft, data); saved.push(section); setData(current => current && apply(current)); }
      catch (e) { failed.push(`${sectionLabel[section]}: ${errorText(e)}`); }
    }
    setDrafts(current => clearSaved(current, row.id, saved));
    if (!failed.length) setEditId(null);
    setNotes(current => ({ ...current, [row.id]: failed.length
      ? { tone: 'error', text: `${name}: nicht gespeichert – ${failed.join('; ')}. Deine Auswahl bleibt erhalten.` }
      : { tone: 'ok', text: `${name}: gespeichert (${saved.map(section => sectionLabel[section]).join(', ')}).` } }));
    await load();
    writes.current = false; setWriting(false);
    focus.finish(document.getElementById(failed.length ? `source-panel-${row.id}-category` : `source-edit-${row.id}`));
  }

  async function saveHost(event: FormEvent) {
    event.preventDefault();
    if (locked || writes.current) return;
    writes.current = true; setWriting(true); setHostNote(null);
    try {
      await request('/api/v1/settings/source-permissions/host', mutation('PUT', { host, allowed: hostAllowed === 'allow' }));
      setHost(''); setHostOpen(false); setHostNote({ tone: 'ok', text: 'Host-Regel gespeichert.' });
    } catch (e) {
      setHostNote({ tone: 'error', text: `Host-Regel nicht gespeichert: ${errorText(e)}` });
    }
    writes.current = false; setWriting(false);
    await load();
  }

  /** Closing the editor discards its unsaved input. */
  const close = (row: SourceRow) => {
    setEditId(null);
    setDrafts(current => clearSaved(current, row.id, ['defaults', 'weight', 'permission']));
    setNotes(current => notes[row.id]?.tone === 'error' ? without(current, row.id) : current);
    requestAnimationFrame(() => document.getElementById(`source-edit-${row.id}`)?.focus());
  };
  const secondaryClass = 'min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50';
  const note = (value: Note | null | undefined) => value && (value.tone === 'error'
    ? <p role="alert" className="text-sm text-red-800">{value.text}</p>
    : <p role="status" className="text-sm text-emerald-800">{value.text}</p>);
  const inputClass = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-3 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-500';
  const primary = 'min-h-11 rounded-lg border border-primary bg-primary px-4 text-sm font-semibold text-white disabled:border-slate-300 disabled:bg-slate-200 disabled:text-slate-600';

  const names = data ? displayNames(data.sources) : new Map<string, string>();
  const sorted = data ? sortSources(data.sources, sort, names, data.weights) : [];
  useUnsavedChanges(!!data && data.sources.some(row => changedSections(row, data.permissions.sources.find(source => source.id === row.id)?.override ?? null, drafts[row.id] ?? {}).length > 0));

  return <>
    <section aria-labelledby="sources-heading" className="space-y-4">
      <SectionHeader id="sources-heading" title="Quellen" description="Öffne eine Quelle für ihre Vorgaben, ihre Präferenz und die Abruffreigabe. Quellen kommen aus FreshRSS." />
      <SortSelect id="source-sort" value={sort} options={sourceSortText} onChange={value => setSort(value as SourceSort)} />
      {!online && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Offline. Änderungen an Quellen sind nicht möglich.</p>}
      {loading && <p role="status" className="text-sm text-slate-600">Quellen werden geladen…</p>}
      {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="text-sm text-red-800">{error}</p>
        <button type="button" disabled={!online || !navigator.onLine || writing || loading} onClick={() => void load()} className="min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium">Erneut laden</button></div>}
      {data && <>
        {data.sources.length === 0 && <p className="rounded-xl border border-dashed border-slate-300 bg-surface p-6 text-center text-slate-600">Keine Quellen.</p>}
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-surface shadow-sm">{sorted.map(row => {
          const name = names.get(row.id) ?? 'Unbenannte Quelle';
          const permission = data.permissions.sources.find(source => source.id === row.id);
          const weight = data.weights[row.id];
          const draft = drafts[row.id] ?? {};
          const isOpen = openId === row.id;
          const panelId = `source-panel-${row.id}`;
          const dirty = changedSections(row, permission?.override ?? null, draft).length > 0;
          const category = draft.categoryId ?? row.defaultCategory?.id ?? '';
          const tags = draft.tags ?? row.defaultTags;
          const offset = draft.offset ?? String(row.manualOffset);
          const choice = draft.permission ?? choiceOf(permission?.override ?? null);
          const active = data.categories.filter(item => !item.archivedAt && item.id !== fallbackCategoryId);
          const current = data.categories.find(item => item.id === category);
          const options = current && !active.some(item => item.id === current.id) ? [current, ...active] : active;
          const blocked = locked || !permission;
          const defaultCategoryText = row.defaultCategory ? `${row.defaultCategory.label}${row.defaultCategory.archivedAt ? ' (archiviert)' : ''}` : 'KI entscheidet';
          return <li key={row.id}>
            <button type="button" aria-expanded={isOpen} aria-controls={panelId} onClick={() => setOpenId(isOpen ? null : row.id)}
              className="grid min-h-11 w-full gap-1 px-4 py-3 text-left hover:bg-slate-50 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] sm:items-center sm:gap-4">
              <span className="min-w-0 wrap-anywhere font-semibold text-slate-900">{name}</span>
              <span className="text-sm text-slate-600">{row.articleCount} Artikel · {row.unreadCount} ungelesen{weight ? ` · Präferenz ${signedPreference(weight.preference)}` : ''}</span>
            </button>
            {isOpen && <div id={panelId} role="group" aria-label={name} className="space-y-4 border-t border-slate-200 bg-slate-50 px-4 py-4">
              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <Fact label="Artikel">{row.articleCount} · davon {row.unreadCount} ungelesen</Fact>
                <Fact label="Kategorie">{defaultCategoryText}</Fact>
                <Fact label="Standard-Schlagwörter">{row.defaultTags.length ? row.defaultTags.map(tag => `${tag.label}${tag.archivedAt ? ' (archiviert)' : ''}`).join(', ') : 'Keine'}</Fact>
                <Fact label="Präferenz">{weight ? `${signedPreference(weight.preference)} · ${signalCount(weight.signals)} · Stimmen +${weight.positive} / −${weight.negative}` : 'Nicht verfügbar'}{row.manualOffset !== 0 ? ` · Ausgleich ${decimal(row.manualOffset)}` : ''}</Fact>
                <Fact label="Fallback-Freigabe">{permissionText[choiceOf(permission?.override ?? null)]}</Fact>
              </dl>
              {notes[row.id]?.tone === 'ok' && note(notes[row.id])}
              <div className="flex flex-wrap gap-2">
                <button id={`source-edit-${row.id}`} type="button" disabled={blocked} onClick={() => setEditId(row.id)} className={primary}>Bearbeiten</button>
                <button type="button" onClick={() => onShowArticles({ sources: [row.id] })} className={secondaryClass}>Artikel anzeigen</button>
              </div>
              <div className="border-t border-slate-200 pt-4"><Votes kind="sources" id={row.id} name={name} votes={weight ? weight.positive + weight.negative : 0} online={online} disabled={blocked} onChanged={load} /></div>
            </div>}
            {editId === row.id && <Modal wide title={`Quelle bearbeiten: ${name}`} onClose={() => close(row)}>
              <form id={`source-form-${row.id}`} className="space-y-4" onSubmit={event => void save(row, name, event)}>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-1">
                    <SettingHelp topic="Standard-Kategorie" beside={<label htmlFor={`${panelId}-category`} className="text-sm font-medium text-slate-700">Kategorie</label>}>
                      Gibt bei der künftigen Klassifizierung die Kategorie vor. „KI entscheidet“ lässt sie automatisch wählen. Das Speichern ändert keine bestehenden Artikel.
                    </SettingHelp>
                    <select id={`${panelId}-category`} value={category} disabled={blocked} onChange={event => setDraft(row.id, { categoryId: event.target.value })} className={inputClass}>
                      <option value="">KI entscheidet</option>
                      {options.map(item => <option key={item.id} value={item.id} disabled={!!item.archivedAt}>{item.label}{item.archivedAt ? ' (archiviert)' : ''}</option>)}
                    </select></div>
                  <div className="flex min-w-0 flex-col gap-1">
                    <SettingHelp topic="Fallback-Freigabe" beside={<label htmlFor={`${panelId}-permission`} className="text-sm font-medium text-slate-700">Fallback-Freigabe</label>}>
                      Gilt für den erweiterten Abruf am Original-Host. „Standardregel“ nutzt die Host-Regel; „Erlauben“ und „Verbieten“ haben dort Vorrang. Andere Hosts brauchen eine eigene Regel.
                    </SettingHelp>
                    <select id={`${panelId}-permission`} value={choice} disabled={blocked} onChange={event => setDraft(row.id, { permission: event.target.value as Choice })} className={inputClass}>
                      <option value="inherit">Standardregel</option><option value="allow">Erlauben</option><option value="deny">Verbieten</option>
                    </select></div>
                </div>
                <fieldset aria-labelledby={`${panelId}-tags-heading`} className="min-w-0 space-y-2">
                  <SettingHelp topic="Standard-Schlagwörter" beside={<span id={`${panelId}-tags-heading`} className="text-sm font-medium text-slate-700">Standard-Schlagwörter</span>}>
                    Diese Schlagwörter werden bei künftigen Klassifizierungen dieser Quelle vorgegeben. Das Speichern ändert keine bestehenden Artikel.
                  </SettingHelp>
                  <TagChips tags={tags} disabled={blocked} empty="Keine Standard-Schlagwörter." onRemove={tag => setDraft(row.id, { tags: tags.filter(item => item.id !== tag.id) })} />
                  <TagPicker label="Schlagwort hinzufügen" options={data.tags} attached={new Set(tags.map(tag => tag.id))} disabled={blocked}
                    onPick={async tag => { setDraft(row.id, { tags: [...tags, tag] }); return true; }}
                    onCreate={async label => { const tag = await createTag(label); setDraft(row.id, { tags: [...tags, tag] }); await load(); return true; }} />
                </fieldset>
                <div className="flex min-w-0 flex-col gap-1 sm:max-w-xs">
                    <SettingHelp topic="Manueller Ausgleich der Quelle" beside={<label htmlFor={`${panelId}-offset`} className="text-sm font-medium text-slate-700">Manueller Ausgleich</label>}>
                      Fester Zuschlag oder Abzug auf das Quellengewicht aus den Stimmen. Der Ausgleich nimmt nicht mit der Zeit ab. Bei 0 zählen nur die Stimmen.
                    </SettingHelp>
                    <input id={`${panelId}-offset`} type="number" step="any" inputMode="decimal" value={offset} disabled={blocked} onChange={event => setDraft(row.id, { offset: event.target.value })} className={inputClass} />
                  </div>
                {notes[row.id]?.tone === 'error' && note(notes[row.id])}
                <div className="flex flex-row-reverse flex-wrap justify-start gap-2">
                  <button type="submit" disabled={blocked || !dirty || writing} className={primary}>Speichern</button>
                  <button type="button" onClick={() => close(row)} className={secondaryClass}>Abbrechen</button>
                </div>
              </form>
            </Modal>}
          </li>;
        })}</ul>

        <section aria-labelledby="host-rules-heading" className="space-y-3 pt-6">
          <SectionHeader id="host-rules-heading" title="Exakte Host-Regeln" description="Diese Regeln aktivieren den erweiterten Abruf nicht von sich aus."
            help="Gib einen Hostnamen wie beispiel.de ein, keine URL. Eine Regel für beispiel.de gilt nicht für www.beispiel.de. Andere Hosts in Links oder Weiterleitungen brauchen eigene Regeln. Ohne Regel gilt „verboten“; für den Original-Host hat eine Quellen-Freigabe Vorrang."
            action={<AddButton label="Host-Regel" disabled={locked} onClick={() => { setHostNote(null); setHostOpen(true); }} />} />
          {data.permissions.hostRules.length === 0 ? <p className="text-sm text-slate-500">Keine Host-Regeln.</p> :
            <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-surface text-sm">{data.permissions.hostRules.map(rule => <li key={rule.host} className="flex flex-wrap justify-between gap-2 px-4 py-2 break-all">
              <span>{rule.host}</span><span className="text-slate-600">{rule.allowed ? 'erlaubt' : 'verboten'}</span></li>)}</ul>}
          {hostOpen && <Modal title="Neue Host-Regel" onClose={() => setHostOpen(false)}>
            <form className="space-y-4" onSubmit={event => void saveHost(event)}>
              <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700">Exakter Host<input autoFocus required maxLength={1024} value={host} disabled={locked} onChange={event => setHost(event.target.value)} className={inputClass} /></label>
              <div className="flex min-w-0 flex-col gap-1"><label htmlFor="host-permission" className="text-sm font-medium text-slate-700">Freigabe</label><select id="host-permission" value={hostAllowed} disabled={locked} onChange={event => setHostAllowed(event.target.value as 'allow' | 'deny')} className={inputClass}><option value="allow">Erlauben</option><option value="deny">Verbieten</option></select></div>
              {hostNote?.tone === 'error' && note(hostNote)}
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => setHostOpen(false)} className="min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50">Abbrechen</button>
                <button type="submit" disabled={locked || !host.trim()} className={primary}>Host-Regel speichern</button>
              </div>
            </form>
          </Modal>}
          {!hostOpen && note(hostNote)}
        </section>
      </>}
    </section>
  </>;
}
