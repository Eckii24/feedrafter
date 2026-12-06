import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ScoreDefinitionInput } from '../shared/scores';
import { fallbackCategoryId } from '../shared/taxonomy';
import { request } from './api';
import { SettingHelp } from './settings-ui';

type Score = ScoreDefinitionInput & { id: string; deletedAt: string | null };
type Category = { id: string; label: string; archivedAt: string | null };
const empty: ScoreDefinitionInput = { name: '', description: '', prompt: '', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false };
const flags = [
  ['active', 'Aktiv', 'Nur aktive Bewertungen können neu berechnet und für die Sortierung der Artikel gewählt werden. Deaktivieren löscht keine Ergebnisse.'],
  ['includeTitle', 'Titel einbeziehen', 'Gibt den Artikeltitel als eigenes Feld an das Modell weiter.'],
  ['includeContent', 'Inhalt einbeziehen', 'Gibt den gespeicherten Artikeltext an das Modell weiter. Ohne diese Option bewertet es nur anhand des übrigen gewählten Kontexts.'],
  ['includeCategory', 'Kategorie einbeziehen', 'Gibt den Namen der zugeordneten Kategorie an das Modell weiter. Ein Kategorie-Prompt wird auch ohne diese Option ausgewählt.'],
  ['includeTagWeights', 'Schlagwort-Gewichte einbeziehen', 'Gibt die Schlagwörter des Artikels mit ihren Gewichten an das Modell weiter. Das Gewicht kombiniert abklingende Stimmen und manuellen Ausgleich.'],
  ['includeSourceWeight', 'Quellen-Gewicht einbeziehen', 'Gibt das Gewicht der Artikelquelle an das Modell weiter. Das Gewicht kombiniert abklingende Stimmen und manuellen Ausgleich.'],
] as const;
const field = 'wrap-anywhere flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700';
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm font-normal text-slate-900 disabled:bg-slate-100';
const area = 'min-h-24 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 disabled:bg-slate-100';
const primary = 'min-h-11 rounded-lg border border-brand-700 bg-brand-700 px-4 text-sm font-semibold text-white disabled:opacity-40';
const secondary = 'min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50';

/** Score definitions (create, edit, soft-delete) and per-category prompt overrides. */
export function ScoreSettings({ online }: { online: boolean }) {
  const [items, setItems] = useState<Score[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [focusTarget, setFocusTarget] = useState<{ key: string } | null>(null);
  const controls = useRef(new Map<string, HTMLButtonElement>());
  const sequence = useRef(0);
  useEffect(() => {
    if (focusTarget && !busy && document.activeElement === document.body) {
      (controls.current.get(focusTarget.key) ?? controls.current.get('create'))?.focus();
    }
  }, [busy, focusTarget]);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    const result = await request<{ items: Score[] }>('/api/v1/scores');
    if (current === sequence.current) setItems(result.items);
  }, []);
  useEffect(() => {
    if (!online) return;
    void load().catch(e => setError(e instanceof Error ? e.message : 'Bewertungen konnten nicht geladen werden.'));
    void request<{ items: Category[] }>('/api/v1/categories').then(result => setCategories(result.items)).catch(() => setCategories([]));
    return () => { sequence.current++; };
  }, [online, load]);
  async function save(id: string | null, body?: ScoreDefinitionInput) {
    if (!online || !navigator.onLine || busy) return false;
    setBusy(true); setError(''); setStatus('');
    let succeeded = false;
    try {
      await request(`/api/v1/scores${id ? `/${encodeURIComponent(id)}` : ''}`, { method: body ? id ? 'PATCH' : 'POST' : 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      await load(); setStatus(body ? 'Bewertung gespeichert.' : 'Bewertung gelöscht.'); succeeded = true; return true;
    } catch (e) { setError(e instanceof Error ? e.message : 'Bewertung konnte nicht gespeichert werden.'); return false; }
    finally {
      setFocusTarget({ key: !id || (!body && succeeded) ? 'create' : `${body ? 'save' : 'delete'}:${id}` });
      setBusy(false);
    }
  }
  return <section aria-labelledby="scores-heading" className="space-y-6">
    <div>
      <h3 id="scores-heading" className="text-base font-semibold text-slate-900">Bewertungsdefinitionen</h3>
      <p className="mt-1 text-sm text-slate-600">Neubewertung ist im Artikel verfügbar.</p>
    </div>
    {!online && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Offline. Bewertungen sind nicht änderbar.</p>}
    {error && <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
    <ScoreForm key="new" initial={empty} title="Neue Bewertung" submitLabel="Bewertung anlegen" disabled={!online || busy} save={body => save(null, body)}
      register={(action, node) => { if (node) controls.current.set(action, node); else controls.current.delete(action); }} />
    {items.map(item => item.deletedAt ? <p key={item.id} className="text-sm text-slate-500">{item.name} (gelöscht)</p> : <section key={item.id} aria-label={`Bewertung: ${item.name}`} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
      <ScoreForm key={JSON.stringify(item)} initial={item} title={item.name} submitLabel="Bewertung speichern" disabled={!online || busy} save={body => save(item.id, body)} remove={() => save(item.id)}
        register={(action, node) => { const key = `${action}:${item.id}`; if (node) controls.current.set(key, node); else controls.current.delete(key); }} />
      <CategoryPrompts score={item} categories={categories.filter(category => !category.archivedAt && category.id !== fallbackCategoryId)} online={online} disabled={busy} />
    </section>)}
  </section>;
}

function CategoryPrompts({ score, categories, online, disabled }: { score: Score; categories: Category[]; online: boolean; disabled: boolean }) {
  const [items, setItems] = useState<{ categoryId: string; prompt: string }[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [restoreFocus, setRestoreFocus] = useState(false);
  const sequence = useRef(0);
  const action = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (restoreFocus && !busy) { if (document.activeElement === document.body) action.current?.focus(); setRestoreFocus(false); } }, [busy, restoreFocus]);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    const result = await request<{ items: { categoryId: string; prompt: string }[] }>(`/api/v1/scores/${encodeURIComponent(score.id)}/category-prompts`);
    if (current === sequence.current) { setItems(result.items); setLoaded(true); }
  }, [score.id]);
  useEffect(() => { setLoaded(false); if (online) void load().catch(e => setError(e instanceof Error ? e.message : 'Kategorie-Prompts konnten nicht geladen werden.')); return () => { sequence.current++; }; }, [online, load]);
  async function change(remove: boolean) {
    if (!online || !navigator.onLine || busy || disabled || !categoryId) return;
    setBusy(true); setError(''); setStatus('');
    try {
      await request(`/api/v1/scores/${encodeURIComponent(score.id)}/category-prompts/${encodeURIComponent(categoryId)}`, { method: remove ? 'DELETE' : 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(remove ? {} : { prompt: draft }) });
      await load(); if (remove) setDraft(''); setStatus(remove ? 'Kategorie-Prompt entfernt.' : 'Kategorie-Prompt gespeichert.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Kategorie-Prompt konnte nicht geändert werden.'); }
    finally { setRestoreFocus(true); setBusy(false); }
  }
  const selected = items.find(item => item.categoryId === categoryId);
  return <form onSubmit={e => { e.preventDefault(); void change(false); }} className="rounded-lg border-l-4 border-brand-200 bg-slate-50 p-3 sm:ml-4 sm:p-4">
    <fieldset disabled={!online || disabled || busy || !loaded} className="min-w-0 space-y-3">
      <legend className="text-sm font-semibold text-brand-900">Kategorie-Prompts für {score.name}</legend>
      <p className="text-sm text-slate-600">Ein eigener Prompt ersetzt den Standard-Prompt dieser Bewertung nur für Artikel in der gewählten Kategorie.</p>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}{status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
      <div className={field}><label htmlFor={`${score.id}-category`}>Kategorie</label><select id={`${score.id}-category`} value={categoryId} onChange={e => { const id = e.target.value; setCategoryId(id); setDraft(items.find(item => item.categoryId === id)?.prompt ?? ''); }} className={input}>
        <option value="">Kategorie wählen</option>{categories.map(category => <option key={category.id} value={category.id}>{category.label}{items.some(item => item.categoryId === category.id) ? ' (eigener Prompt)' : ''}</option>)}</select></div>
      <div className={field}>
        <SettingHelp topic="Kategorie-Prompt" beside={<label htmlFor={`${score.id}-category-prompt`}>Kategorie-Prompt</label>}>
          Schreibe die vollständige Anweisung für diese Kategorie. Sie wird nicht an den Standard angehängt. Wenn du sie entfernst, gilt für neue Bewertungen dieser Artikel wieder der Standard-Prompt.
        </SettingHelp>
        <textarea id={`${score.id}-category-prompt`} required maxLength={10000} value={draft} onChange={e => setDraft(e.target.value)} className={area} />
      </div>
      <div className="flex flex-wrap gap-2">
        <button ref={action} type="submit" disabled={!categoryId} className={primary}>Kategorie-Prompt speichern</button>
        <button type="button" disabled={!categoryId || !selected} onClick={() => void change(true)} className={secondary}>Kategorie-Prompt entfernen</button>
      </div>
    </fieldset>
  </form>;
}

function ScoreForm({ initial, title, submitLabel, disabled, save, remove, register }: { initial: ScoreDefinitionInput; title: string; submitLabel: string; disabled: boolean; save: (value: ScoreDefinitionInput) => Promise<boolean>; remove?: () => Promise<boolean>; register: (action: string, node: HTMLButtonElement | null) => void }) {
  const promptId = useId();
  const [draft, setDraft] = useState<ScoreDefinitionInput>(() => ({ name: initial.name, description: initial.description, prompt: initial.prompt, active: initial.active, includeTitle: initial.includeTitle, includeContent: initial.includeContent, includeCategory: initial.includeCategory, includeTagWeights: initial.includeTagWeights, includeSourceWeight: initial.includeSourceWeight }));
  return <form onSubmit={e => { e.preventDefault(); void save(draft).then(ok => { if (ok && !remove) setDraft(empty); }); }} className={remove ? undefined : 'rounded-xl border border-slate-200 bg-white p-4'}>
    <fieldset disabled={disabled} className="min-w-0 space-y-3"><legend className="text-sm font-semibold text-slate-900">{title}</legend>
      <label className={field}>Name<input required maxLength={200} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} className={input} /></label>
      <label className={field}>Beschreibung<textarea required maxLength={2000} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} className={area} /></label>
      <div className={field}>
        <SettingHelp topic="Standard-Prompt" beside={<label htmlFor={promptId}>Standard-Prompt</label>}>
          Beschreibt, woran das Modell diese Bewertung festmacht. Er gilt, sofern kein Kategorie-Prompt vorliegt. Beim Speichern werden vorhandene Bewertungen nicht neu berechnet.
        </SettingHelp>
        <textarea id={promptId} required maxLength={10000} value={draft.prompt} onChange={e => setDraft({ ...draft, prompt: e.target.value })} className={area} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">{flags.map(([key, label, help]) => <SettingHelp key={key} topic={label}
        beside={<label className="flex min-h-11 min-w-0 items-center gap-2 text-sm text-slate-800"><input type="checkbox" className="size-5 shrink-0" checked={draft[key]} onChange={e => setDraft({ ...draft, [key]: e.target.checked })} />{label}</label>}>
        {help}
      </SettingHelp>)}</div>
      <div className="flex flex-wrap gap-2">
        <button ref={node => register(remove ? 'save' : 'create', node)} type="submit" className={primary}>{submitLabel}</button>
        {remove && <button ref={node => register('delete', node)} type="button" onClick={() => void remove()} className={secondary}>Bewertung löschen</button>}
      </div>
    </fieldset>
  </form>;
}
