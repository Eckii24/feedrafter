import { useEffect, useRef, useState, type FormEvent } from 'react';
import { fallbackCategoryId } from '../shared/taxonomy';
import { HttpError, mutation, request } from './api';
import { changedSections, choiceOf, clearSaved, overrideOf, parseOffset, type Choice, type Draft, type Section } from './settings-logic';
import { createTag, TagChips, TagPicker, type TagRef } from './TagPicker';

type SourceRow = { id: string; title: string | null; articleCount: number; unreadCount: number; defaultCategory: TagRef | null; defaultTags: TagRef[]; manualOffset: number };
type Permissions = { sources: { id: string; contextId: string; externalFeedId: string; title: string | null; override: boolean | null }[]; hostRules: { host: string; allowed: boolean }[] };
type Weight = { positive: number; negative: number; weight: number };
type Loaded = { sources: SourceRow[]; permissions: Permissions; weights: Record<string, Weight>; categories: TagRef[]; tags: TagRef[] };
type Note = { tone: 'ok' | 'error'; text: string };

const sectionLabel: Record<Section, string> = { defaults: 'Standardwerte', weight: 'Gewicht', permission: 'Fallback-Freigabe' };
const errorText = (e: unknown) => e instanceof HttpError && e.status === 400 ? 'Ungültige Eingabe' : e instanceof HttpError && e.status === 404 ? 'Quelle nicht gefunden' : e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';

async function loadWeights(): Promise<Record<string, Weight>> {
  const weights: Record<string, Weight> = {};
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const params = new URLSearchParams({ sort: 'name', direction: 'asc', limit: '100' });
    if (cursor) params.set('cursor', cursor);
    const result = await request<{ items: { id: string; positive: number; negative: number; weight: number }[]; nextCursor: string | null }>(`/api/v1/preferences/sources?${params}`);
    for (const item of result.items) weights[item.id] = { positive: item.positive, negative: item.negative, weight: item.weight };
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return weights;
}

/** Source defaults, weight (manual offset) and fallback permission per source; host rules below. Saves per source. */
export function SourceSettings({ online }: { online: boolean }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(true);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState('');
  const [host, setHost] = useState('');
  const [hostAllowed, setHostAllowed] = useState<'allow' | 'deny'>('allow');
  const [hostNote, setHostNote] = useState<Note | null>(null);
  const generation = useRef(0);
  const writes = useRef(false);
  const locked = !online || !navigator.onLine || writing || loading || stale;

  async function load() {
    const current = ++generation.current;
    setLoading(true);
    try {
      const [sources, permissions, weights, categories, tags] = await Promise.all([
        request<{ items: SourceRow[] }>('/api/v1/settings/sources'),
        request<Permissions>('/api/v1/settings/source-permissions'),
        loadWeights(),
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
      if (value === null) throw new Error('Gewicht ist keine Zahl');
      await request(`${path}/preference`, mutation('PATCH', { manualOffset: value }));
      return onSource({ manualOffset: value });
    }
    const override = overrideOf(draft.permission ?? 'inherit');
    await request(`${path}/fallback-permission`, mutation('PATCH', { override }));
    return (current: Loaded): Loaded => ({ ...current, permissions: { ...current.permissions, sources: current.permissions.sources.map(item => item.id === row.id ? { ...item, override } : item) } });
  }

  async function save(row: SourceRow, event: FormEvent) {
    event.preventDefault();
    if (locked || writes.current || !data) return;
    const draft = drafts[row.id] ?? {};
    const override = data.permissions.sources.find(source => source.id === row.id)?.override ?? null;
    const sections = changedSections(row, override, draft);
    if (sections.length === 0) return;
    writes.current = true; setWriting(true);
    const saved: Section[] = []; const failed: string[] = [];
    for (const section of sections) {
      try { const apply = await write(section, row, draft, data); saved.push(section); setData(current => current && apply(current)); }
      catch (e) { failed.push(`${sectionLabel[section]}: ${errorText(e)}`); }
    }
    setDrafts(current => clearSaved(current, row.id, saved));
    setNotes(current => ({ ...current, [row.id]: failed.length
      ? { tone: 'error', text: `Nicht gespeichert – ${failed.join('; ')}. Deine Auswahl bleibt erhalten.` }
      : { tone: 'ok', text: `Gespeichert: ${saved.map(section => sectionLabel[section]).join(', ')}.` } }));
    await load();
    writes.current = false; setWriting(false);
  }

  async function saveHost(event: FormEvent) {
    event.preventDefault();
    if (locked || writes.current) return;
    writes.current = true; setWriting(true); setHostNote(null);
    try {
      await request('/api/v1/settings/source-permissions/host', mutation('PUT', { host, allowed: hostAllowed === 'allow' }));
      setHost(''); setHostNote({ tone: 'ok', text: 'Host-Regel gespeichert.' });
    } catch (e) {
      setHostNote({ tone: 'error', text: `Host-Regel nicht gespeichert: ${errorText(e)}` });
    }
    writes.current = false; setWriting(false);
    await load();
  }

  const note = (value: Note | null | undefined) => value && (value.tone === 'error'
    ? <p role="alert" className="text-sm text-red-800">{value.text}</p>
    : <p role="status" className="text-sm text-emerald-800">{value.text}</p>);
  const inputClass = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-500';

  return <section aria-labelledby="sources-heading" className="space-y-4">
    <div>
      <h2 id="sources-heading" className="text-lg font-semibold text-slate-900">Quellen</h2>
      <p className="mt-1 text-sm text-slate-600">Standard-Kategorie und Standard-Schlagwörter gelten für künftig klassifizierte Artikel der Quelle; „KI entscheidet“ lässt die Kategorie vom Klassifikator wählen. Bestehende Artikel werden nicht geändert. Gewicht ist ein manueller Offset zu den Stimmen.</p>
    </div>
    {!online && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Offline. Änderungen an Quellen sind nicht möglich.</p>}
    {loading && <p role="status" className="text-sm text-slate-600">Quellen werden geladen…</p>}
    {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="text-sm text-red-800">{error}</p>
      <button type="button" disabled={!online || !navigator.onLine || writing || loading} onClick={() => void load()} className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium">Erneut laden</button></div>}
    {data && <>
      {data.sources.length === 0 && <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-slate-600">Keine Quellen.</p>}
      <ul className="space-y-4">{data.sources.map((row, index) => {
        const permission = data.permissions.sources.find(source => source.id === row.id);
        const weight = data.weights[row.id];
        const draft = drafts[row.id] ?? {};
        const name = row.title?.trim() || 'Unbenannte Quelle';
        const rowId = `source-${index}`;
        const feed = permission?.externalFeedId ?? '–';
        const context = permission?.contextId ?? '–';
        const who = `${name} (${feed}, Kontext ${context})`;
        const category = draft.categoryId ?? row.defaultCategory?.id ?? '';
        const tags = draft.tags ?? row.defaultTags;
        const offset = draft.offset ?? String(row.manualOffset);
        const choice = draft.permission ?? choiceOf(permission?.override ?? null);
        const active = data.categories.filter(item => !item.archivedAt && item.id !== fallbackCategoryId);
        const current = data.categories.find(item => item.id === category);
        const options = current && !active.some(item => item.id === current.id) ? [current, ...active] : active;
        const dirty = changedSections(row, permission?.override ?? null, draft).length > 0;
        const blocked = locked || !permission;
        return <li key={row.id} className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
            <h3 className="min-w-0 wrap-anywhere text-base font-semibold text-slate-900">{name}</h3>
            <p className="text-sm text-slate-600">{row.articleCount} Artikel · {row.unreadCount} ungelesen</p>
          </div>
          <p className="mt-1 wrap-anywhere text-xs text-slate-500">Stimmen {weight ? `+${weight.positive} / −${weight.negative}, Gewicht ${weight.weight}` : 'nicht verfügbar'} · Feed {feed} · Kontext {context}</p>
          <form className="mt-4 space-y-4" onSubmit={event => void save(row, event)}>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="flex min-w-0 flex-col gap-1"><label htmlFor={`${rowId}-category`} className="text-sm font-medium text-slate-700">Kategorie<span className="sr-only"> für {who}</span></label>
                <select id={`${rowId}-category`} value={category} disabled={blocked} onChange={event => setDraft(row.id, { categoryId: event.target.value })} className={inputClass}>
                  <option value="">KI entscheidet</option>
                  {options.map(item => <option key={item.id} value={item.id} disabled={!!item.archivedAt}>{item.label}{item.archivedAt ? ' (archiviert)' : ''}</option>)}
                </select></div>
              <div className="flex min-w-0 flex-col gap-1"><label htmlFor={`${rowId}-weight`} className="text-sm font-medium text-slate-700">Gewicht (manueller Offset)<span className="sr-only"> für {who}</span></label>
                <input id={`${rowId}-weight`} type="number" step="any" inputMode="decimal" value={offset} disabled={blocked} onChange={event => setDraft(row.id, { offset: event.target.value })} className={inputClass} /></div>
              <div className="flex min-w-0 flex-col gap-1"><label htmlFor={`${rowId}-permission`} className="text-sm font-medium text-slate-700">Fallback-Freigabe<span className="sr-only"> für {who}</span></label>
                <select id={`${rowId}-permission`} value={choice} disabled={blocked} onChange={event => setDraft(row.id, { permission: event.target.value as Choice })} className={inputClass}>
                  <option value="inherit">Standardregel</option><option value="allow">Erlauben</option><option value="deny">Verbieten</option>
                </select></div>
            </div>
            <fieldset className="min-w-0 space-y-2">
              <legend className="mb-2 text-sm font-medium text-slate-700">Standard-Schlagwörter<span className="sr-only"> für {who}</span></legend>
              <TagChips tags={tags} disabled={blocked} empty="Keine Standard-Schlagwörter." onRemove={tag => setDraft(row.id, { tags: tags.filter(item => item.id !== tag.id) })} />
              <TagPicker label={`Schlagwort hinzufügen für ${who}`} options={data.tags} attached={new Set(tags.map(tag => tag.id))} disabled={blocked}
                onPick={async tag => { setDraft(row.id, { tags: [...tags, tag] }); return true; }}
                onCreate={async label => { const tag = await createTag(label); setDraft(row.id, { tags: [...tags, tag] }); await load(); return true; }} />
            </fieldset>
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" disabled={blocked || !dirty || writing} className="min-h-11 rounded-lg border border-brand-700 bg-brand-700 px-4 text-sm font-semibold text-white disabled:opacity-40">Speichern<span className="sr-only"> für {who}</span></button>
              {dirty && !writing && <span className="text-sm text-slate-600">Ungespeicherte Änderungen</span>}
              {note(notes[row.id])}
            </div>
          </form>
        </li>;
      })}</ul>

      <section aria-labelledby="host-rules-heading" className="space-y-3 border-t border-slate-200 pt-6">
        <h3 id="host-rules-heading" className="text-base font-semibold text-slate-900">Exakte Host-Regeln</h3>
        <p className="text-sm text-slate-600">Für den Original-Host haben Quellen-Freigaben Vorrang. Verlinkte und weitergeleitete Hosts brauchen eine eigene Regel. Ohne Regel gilt „verboten“. Regeln gelten nur für den exakten Host, nicht für Subdomains. Diese Einstellungen aktivieren den erweiterten Abruf noch nicht.</p>
        {data.permissions.hostRules.length === 0 ? <p className="text-sm text-slate-500">Keine Host-Regeln.</p> :
          <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white text-sm">{data.permissions.hostRules.map(rule => <li key={rule.host} className="flex flex-wrap justify-between gap-2 px-4 py-2 break-all">
            <span>{rule.host}</span><span className="text-slate-600">{rule.allowed ? 'erlaubt' : 'verboten'}</span></li>)}</ul>}
        <form className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end" onSubmit={event => void saveHost(event)}>
          <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700">Exakter Host<input required maxLength={1024} value={host} disabled={locked} onChange={event => setHost(event.target.value)} className={inputClass} /></label>
          <div className="flex min-w-0 flex-col gap-1"><label htmlFor="host-permission" className="text-sm font-medium text-slate-700">Freigabe</label><select id="host-permission" value={hostAllowed} disabled={locked} onChange={event => setHostAllowed(event.target.value as 'allow' | 'deny')} className={inputClass}><option value="allow">Erlauben</option><option value="deny">Verbieten</option></select></div>
          <button type="submit" disabled={locked || !host.trim()} className="min-h-11 rounded-lg border border-brand-700 bg-brand-700 px-4 text-sm font-semibold text-white disabled:opacity-40">Host-Regel speichern</button>
        </form>
        {note(hostNote)}
      </section>
    </>}
  </section>;
}
