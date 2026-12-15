import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ScoreDefinitionInput } from '../../../shared/scores';
import { fallbackCategoryId } from '../../../shared/taxonomy';
import { mutation, request } from '../../lib/api';
import { useConfirm } from '../../lib/confirm';
import { AddButton, archivedBadge, badge, Modal, SectionHeader, SettingHelp } from './settings-ui';
import { useUnsavedChanges } from '../../lib/unsaved';

type Score = ScoreDefinitionInput & { id: string; kind?: 'model' | 'composite'; deletedAt: string | null };
const weightText = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
type Category = { id: string; label: string; archivedAt: string | null };
const empty: ScoreDefinitionInput = { name: '', description: '', prompt: '', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false, includeCategoryWeight: false, autoSummaryMinScore: null, lowerIsBetter: false, weight: 1 };
const defaultAutoSummaryScore = 80;
const flags = [
  ['active', 'Aktiv', 'Nur aktive Bewertungen können neu berechnet und für die Sortierung der Artikel gewählt werden. Deaktivieren löscht keine Ergebnisse.'],
  ['includeTitle', 'Titel einbeziehen', 'Gibt den Artikeltitel als eigenes Feld an das Modell weiter.'],
  ['includeContent', 'Inhalt einbeziehen', 'Gibt den gespeicherten Artikeltext an das Modell weiter. Ohne diese Option bewertet es nur anhand des übrigen gewählten Kontexts.'],
  ['includeCategory', 'Kategorie einbeziehen', 'Gibt den Namen der zugeordneten Kategorie an das Modell weiter. Ein Kategorie-Prompt wird auch ohne diese Option ausgewählt.'],
  ['includeTagWeights', 'Schlagwort-Präferenzen einbeziehen', 'Gibt die Schlagwörter des Artikels mit deiner Präferenz (−1 bis +1, relativ zum Durchschnittsartikel) und der Zahl der Signale dahinter an das Modell weiter.'],
  ['includeSourceWeight', 'Quellen-Präferenz einbeziehen', 'Gibt deine Präferenz für die Artikelquelle (−1 bis +1, relativ zum Durchschnittsartikel) und die Zahl der Signale dahinter an das Modell weiter.'],
  ['includeCategoryWeight', 'Kategorie-Präferenz einbeziehen', 'Gibt deine Präferenz für die Artikelkategorie (−1 bis +1, relativ zum Durchschnittsartikel) und die Zahl der Signale dahinter an das Modell weiter. Die Kategorie „Nicht zugeordnet“ hat keine Präferenz.'],
] as const;
const field = 'wrap-anywhere flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700';
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-normal text-slate-900 disabled:bg-slate-100';
const area = 'min-h-24 w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm font-normal text-slate-900 disabled:bg-slate-100';
const primary = 'min-h-11 rounded-lg border border-primary bg-primary px-4 text-sm font-semibold text-white disabled:opacity-40';
const secondary = 'min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const icon = 'grid size-11 shrink-0 place-items-center rounded-lg border border-slate-300 bg-surface text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 sm:size-9';

/** Score definitions (create, edit, soft-delete) and per-category prompt overrides. */
export function ScoreSettings({ online }: { online: boolean }) {
  const confirm = useConfirm();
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
  async function save(id: string | null, body?: Partial<ScoreDefinitionInput>) {
    if (!online || !navigator.onLine || busy) return false;
    setBusy(true); setError(''); setStatus('');
    let succeeded = false;
    try {
      await request(`/api/v1/scores${id ? `/${encodeURIComponent(id)}` : ''}`, { method: body ? id ? 'PATCH' : 'POST' : 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      await load(); setStatus(body ? 'Bewertung gespeichert.' : 'Bewertung gelöscht.'); succeeded = true; return true;
    } catch (e) { setError(e instanceof Error ? e.message : 'Bewertung konnte nicht gespeichert werden.'); return false; }
    finally {
      // Success closes the dialog: back to "Bearbeiten". A failure keeps it open: back to the button that was pressed.
      setFocusTarget({ key: !id || (!body && succeeded) ? 'create' : succeeded ? `edit:${id}` : `${body ? 'save' : 'delete'}:${id}` });
      setBusy(false);
    }
  }
  /** Moves a score one place up or down; the list, its badges and the sort and group choices follow this order. */
  async function move(id: string, by: -1 | 1) {
    // The arrows order the model scores; the total keeps its place in front.
    const ids = visible.map(item => item.id);
    const from = ids.indexOf(id);
    const to = from + by;
    if (!online || !navigator.onLine || busy || from < 0 || to < 0 || to >= ids.length) return;
    ids.splice(from, 1); ids.splice(to, 0, id);
    if (composite) ids.unshift(composite.id);
    setBusy(true); setError(''); setStatus('');
    try {
      const result = await request<{ items: Score[] }>('/api/v1/scores/order', mutation('PUT', { ids }));
      ++sequence.current; setItems(result.items); setStatus('Reihenfolge gespeichert.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Reihenfolge konnte nicht gespeichert werden.'); }
    finally {
      // Keep the focus on the arrow that was pressed; at the edge, where it is disabled, on the other one.
      const edge = by < 0 ? to === 0 : to === ids.length - 1;
      setFocusTarget({ key: `${(by < 0) !== edge ? 'up' : 'down'}:${id}` });
      setBusy(false);
    }
  }
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const composite = items.find(item => item.kind === 'composite' && !item.deletedAt);
  const visible = items.filter(item => !item.deletedAt && item.kind !== 'composite');
  const deleted = items.filter(item => item.deletedAt);
  return <section aria-labelledby="scores-heading" className="space-y-3">
    <SectionHeader id="scores-heading" title="Bewertungen" description="Öffne eine Bewertung für Prompt, Kontext und Kategorie-Prompts; „Bearbeiten“ ändert sie. Neu bewerten kannst du im Artikel. Der Gesamtwert (Σ) ist der gewichtete Mittelwert der übrigen Bewertungen."
      action={<AddButton label="Bewertung" disabled={!online || busy} onClick={() => { setError(''); setStatus(''); setCreating(true); }} buttonRef={node => { if (node) controls.current.set('create', node); else controls.current.delete('create'); }} />} />
    {!online && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Offline. Bewertungen sind nicht änderbar.</p>}
    {error && !creating && !editId && <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
    {creating && <Modal title="Neue Bewertung" wide onClose={() => setCreating(false)}>
      {error && <p role="alert" className="mb-3 text-sm text-red-800">{error}</p>}
      <ScoreForm key="new" initial={empty} title="Neue Bewertung" submitLabel="Bewertung anlegen" disabled={!online || busy}
        save={body => save(null, body).then(ok => { if (ok) setCreating(false); return ok; })} onCancel={() => setCreating(false)}
        register={() => {}} />
    </Modal>}
    {composite && <CompositeCard total={composite} scores={visible} online={online} disabled={busy} onSaved={async message => { await load(); setStatus(message); }} />}
    <h3 className="pt-2 text-base font-semibold text-slate-900">KI-Bewertungen</h3>
    {visible.length === 0 && <p className="text-sm text-slate-500">Noch keine Bewertungen.</p>}
    {visible.length > 1 && <p className="text-sm text-slate-500">In dieser Reihenfolge erscheinen die Bewertungen in der Liste und in der Auswahl für Sortierung und Gruppierung; die Pfeile verschieben sie.</p>}
    {visible.length > 0 && <ul aria-label="Bewertungen" className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-surface shadow-sm">{visible.map((item, index) => {
      const isOpen = openId === item.id;
      const panelId = `score-panel-${item.id}`;
      const arrow = (key: 'up' | 'down') => (node: HTMLButtonElement | null) => { const ref = `${key}:${item.id}`; if (node) controls.current.set(ref, node); else controls.current.delete(ref); };
      return <li key={item.id}>
        <div className="flex items-center">
        <button type="button" aria-expanded={isOpen} aria-controls={panelId} onClick={() => setOpenId(isOpen ? null : item.id)}
          className="grid min-h-11 min-w-0 flex-1 gap-1.5 px-4 py-3 text-left hover:bg-slate-50 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] sm:items-center sm:gap-4">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 wrap-anywhere font-semibold text-slate-900">{item.name}</span>
            <span className={`${badge} ${item.active ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-slate-100 text-slate-600 ring-slate-200'}`}>{item.active ? 'Aktiv' : 'Inaktiv'}</span>
            {item.kind === 'composite' ? <span className={`${badge} bg-brand-50 text-brand-800 ring-brand-200`}>Σ Gesamtwert</span>
              : <span className={`${badge} bg-slate-50 text-slate-700 ring-slate-200`}>{(item.weight ?? 1) > 0 ? `Gewicht ${weightText.format(item.weight ?? 1)}` : 'Nicht im Gesamtwert'}{item.lowerIsBetter ? ' · niedriger ist besser' : ''}</span>}
          </span>
          <span className="min-w-0 text-sm text-slate-600"><span className="line-clamp-1 wrap-anywhere">{item.description}</span>
            {item.autoSummaryMinScore !== null && <span className="block text-xs text-slate-500">Automatisch zusammenfassen ab {item.autoSummaryMinScore}</span>}</span>
        </button>
        {visible.length > 1 && <div className="flex shrink-0 gap-1 pr-3">
          <button ref={arrow('up')} type="button" aria-label={`Nach oben: ${item.name}`} title="Nach oben" disabled={!online || busy || index === 0} onClick={() => void move(item.id, -1)} className={icon}>↑</button>
          <button ref={arrow('down')} type="button" aria-label={`Nach unten: ${item.name}`} title="Nach unten" disabled={!online || busy || index === visible.length - 1} onClick={() => void move(item.id, 1)} className={icon}>↓</button>
        </div>}
        </div>
        {isOpen && <div id={panelId} role="group" aria-label={`Bewertung: ${item.name}`} className="space-y-4 border-t border-slate-200 bg-slate-50 px-4 py-4">
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <div className="sm:col-span-2"><dt className="text-xs font-medium text-slate-500">Beschreibung</dt><dd className="wrap-anywhere whitespace-pre-wrap text-slate-900">{item.description}</dd></div>
            {item.kind === 'composite' ? <div className="sm:col-span-2"><dt className="text-xs font-medium text-slate-500">Berechnung</dt>
              <dd className="text-slate-900">Gewichteter Mittelwert: {visible.filter(score => score.kind !== 'composite' && score.active && (score.weight ?? 1) > 0)
                .map(score => `${score.name} × ${weightText.format(score.weight ?? 1)}${score.lowerIsBetter ? ' (umgedreht)' : ''}`).join(', ') || 'keine gewichteten Bewertungen'}.
                Vorläufig (Σ ~), solange eine gewichtete Bewertung noch berechnet wird. Gewicht und Richtung stellst du bei der jeweiligen Bewertung ein.</dd></div>
            : <>
            <div className="sm:col-span-2"><dt className="text-xs font-medium text-slate-500">Standard-Prompt</dt>
              <dd className="max-h-48 overflow-auto rounded-lg bg-surface p-2 font-mono text-xs whitespace-pre-wrap text-slate-800 ring-1 ring-slate-200">{item.prompt}</dd></div>
            <div><dt className="text-xs font-medium text-slate-500">Kontext</dt><dd className="text-slate-900">{flags.filter(([key]) => key !== 'active' && item[key]).map(([, label]) => label.replace(/ einbeziehen$/, '')).join(', ') || 'Nur der Prompt'}</dd></div>
            <div><dt className="text-xs font-medium text-slate-500">Im Gesamtwert</dt><dd className="text-slate-900">{(item.weight ?? 1) > 0 ? `Gewicht ${weightText.format(item.weight ?? 1)}` : 'Nicht berücksichtigt'}</dd></div>
            <div><dt className="text-xs font-medium text-slate-500">Richtung</dt><dd className="text-slate-900">{item.lowerIsBetter ? 'Niedriger ist besser (Gesamtwert zählt 100 − Wert, niedrig ist grün)' : 'Höher ist besser'}</dd></div>
            </>}
            <div><dt className="text-xs font-medium text-slate-500">Automatisch zusammenfassen</dt><dd className="text-slate-900">{item.autoSummaryMinScore === null ? 'Aus' : `ab ${item.autoSummaryMinScore}`}</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <button ref={node => { const key = `edit:${item.id}`; if (node) controls.current.set(key, node); else controls.current.delete(key); }} type="button" disabled={!online || busy} onClick={() => setEditId(item.id)} className={primary}>Bearbeiten</button>
          </div>
          {item.kind !== 'composite' && <CategoryPrompts score={item} categories={categories} online={online} disabled={busy} />}
          {editId === item.id && <Modal title={`Bewertung bearbeiten: ${item.name}`} wide onClose={() => { setEditId(null); setError(''); }}>
            {error && <p role="alert" className="mb-3 text-sm text-red-800">{error}</p>}
            <ScoreForm key={JSON.stringify(item)} initial={item} composite={item.kind === 'composite'} title={item.name} submitLabel="Bewertung speichern" disabled={!online || busy}
              save={body => save(item.id, body).then(ok => { if (ok) setEditId(null); return ok; })}
              remove={item.kind === 'composite' ? undefined : async () => await confirm({ title: 'Bewertung löschen?', message: `Bewertung „${item.name}“ löschen? Bisherige Ergebnisse bleiben gespeichert.`, confirmLabel: 'Löschen', danger: true }) ? save(item.id).then(ok => { if (ok) { setEditId(null); setOpenId(null); } return ok; }) : false}
              onCancel={() => setEditId(null)}
              register={(action, node) => { const key = `${action}:${item.id}`; if (node) controls.current.set(key, node); else controls.current.delete(key); }} />
          </Modal>}
        </div>}
      </li>;
    })}</ul>}
    {deleted.map(item => <p key={item.id} className="text-sm text-slate-500">{item.name} (gelöscht)</p>)}
  </section>;
}

type Direction = { weight: string; lowerIsBetter: boolean };
const shareText = new Intl.NumberFormat('de-DE', { style: 'percent', maximumFractionDigits: 0 });

/**
 * The total (Gesamtwert): computed, never sent to a model. Shows how it is made up and edits it in one place: the weight
 * and direction of every active score (saved together), the summary threshold and whether it is shown at all.
 */
function CompositeCard({ total, scores, online, disabled, onSaved }: { total: Score; scores: Score[]; online: boolean; disabled: boolean; onSaved(message: string): Promise<void> }) {
  const active = scores.filter(score => score.active);
  const start = () => Object.fromEntries(active.map(score => [score.id, { weight: String(score.weight ?? 1), lowerIsBetter: !!score.lowerIsBetter }])) as Record<string, Direction>;
  const [draft, setDraft] = useState<Record<string, Direction>>(start);
  const [threshold, setThreshold] = useState(total.autoSummaryMinScore === null ? '' : String(total.autoSummaryMinScore));
  const [enabled, setEnabled] = useState(total.active);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = JSON.stringify([active.map(score => [score.id, score.weight, score.lowerIsBetter]), total.autoSummaryMinScore, total.active]);
  const startKey = useRef(key);
  // New data from the server (another tab, a save): start over from it.
  useEffect(() => { if (startKey.current !== key) { startKey.current = key; setDraft(start()); setThreshold(total.autoSummaryMinScore === null ? '' : String(total.autoSummaryMinScore)); setEnabled(total.active); } });
  const weightOf = (id: string) => Number(draft[id]?.weight);
  const valid = active.every(score => { const w = weightOf(score.id); return draft[score.id]?.weight.trim() !== '' && Number.isFinite(w) && w >= 0 && w <= 5; })
    && (threshold.trim() === '' || (Number(threshold) >= 0 && Number(threshold) <= 100));
  const changedScores = active.filter(score => weightOf(score.id) !== (score.weight ?? 1) || draft[score.id]?.lowerIsBetter !== !!score.lowerIsBetter);
  const nextThreshold = threshold.trim() === '' ? null : Number(threshold);
  const totalChanged = nextThreshold !== total.autoSummaryMinScore || enabled !== total.active;
  const changed = changedScores.length > 0 || totalChanged;
  useUnsavedChanges(changed);
  const sum = active.reduce((acc, score) => acc + (Number.isFinite(weightOf(score.id)) ? Math.max(0, weightOf(score.id)) : 0), 0);
  async function save() {
    if (!online || busy || !valid || !changed) return;
    setBusy(true); setError('');
    try {
      for (const score of changedScores) await request(`/api/v1/scores/${encodeURIComponent(score.id)}`, mutation('PATCH', { weight: weightOf(score.id), lowerIsBetter: draft[score.id]!.lowerIsBetter }));
      if (totalChanged) await request(`/api/v1/scores/${encodeURIComponent(total.id)}`, mutation('PATCH', { autoSummaryMinScore: nextThreshold, active: enabled }));
      await onSaved('Gesamtwert gespeichert; alle Gesamtwerte sind neu berechnet.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Gesamtwert konnte nicht gespeichert werden.'); }
    finally { setBusy(false); }
  }
  const locked = !online || disabled || busy;
  return <section aria-labelledby="composite-heading" className="space-y-3 rounded-xl border-2 border-brand-200 bg-brand-50/40 p-4">
    <div className="flex flex-wrap items-center gap-2">
      <h3 id="composite-heading" className="text-base font-semibold text-slate-900"><span aria-hidden="true">Σ </span>{total.name}</h3>
      <span className={`${badge} bg-brand-100 text-brand-900 ring-brand-300`}>Berechnet – keine KI-Anfrage</span>
      {!total.active && <span className={`${badge} bg-slate-100 text-slate-600 ring-slate-200`}>Inaktiv</span>}
    </div>
    <p className="text-sm text-slate-700">Gewichteter Mittelwert der KI-Bewertungen unten: jede zählt mit ihrem Gewicht, „niedriger ist besser“ zählt als 100 − Wert. Er erscheint als „Σ“ zuerst in der Liste, „Σ ~“ solange eine Bewertung noch läuft. Änderungen berechnen alle Gesamtwerte sofort neu.</p>
    <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <fieldset disabled={locked} className="min-w-0 space-y-3">
        <legend className="sr-only">Gesamtwert einstellen</legend>
        {active.length === 0 ? <p className="text-sm text-slate-500">Keine aktiven KI-Bewertungen.</p> :
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-slate-500"><th className="py-1 font-medium">Bewertung</th><th className="py-1 font-medium">Gewicht (0–5)</th><th className="py-1 font-medium">Niedriger ist besser</th><th className="py-1 text-right font-medium">Anteil</th></tr></thead>
          <tbody>{active.map(score => {
            const w = weightOf(score.id);
            return <tr key={score.id} className="border-t border-brand-100">
              <th scope="row" className="py-1.5 pr-2 text-left font-medium wrap-anywhere text-slate-900">{score.name}</th>
              <td className="py-1.5 pr-2"><input type="number" min={0} max={5} step={0.5} inputMode="decimal" aria-label={`Gewicht: ${score.name}`} value={draft[score.id]?.weight ?? '1'}
                onChange={e => setDraft({ ...draft, [score.id]: { ...draft[score.id]!, weight: e.target.value } })} className="min-h-11 w-20 rounded-lg border border-slate-300 bg-surface px-2 text-sm sm:min-h-9" /></td>
              <td className="py-1.5 pr-2"><input type="checkbox" aria-label={`Niedriger ist besser: ${score.name}`} checked={!!draft[score.id]?.lowerIsBetter}
                onChange={e => setDraft({ ...draft, [score.id]: { ...draft[score.id]!, lowerIsBetter: e.target.checked } })} className="size-5" /></td>
              <td className="py-1.5 text-right tabular-nums text-slate-700">{sum > 0 && Number.isFinite(w) && w > 0 ? shareText.format(w / sum) : '–'}</td>
            </tr>;
          })}</tbody>
        </table>}
        <div className="flex flex-wrap items-end gap-4">
          <label className={`${field} w-48`}>Automatisch zusammenfassen ab
            <input type="number" min={0} max={100} step="any" inputMode="decimal" placeholder="aus" value={threshold} onChange={e => setThreshold(e.target.value)} className={input} /></label>
          <label className="flex min-h-11 items-center gap-2 text-sm text-slate-800"><input type="checkbox" className="size-5" checked={enabled} onChange={e => setEnabled(e.target.checked)} />Gesamtwert berechnen und anzeigen</label>
        </div>
        <p className="text-xs text-slate-500">Die Schwelle gilt zusätzlich zu den Schwellen der einzelnen Bewertungen und erst, wenn der Gesamtwert nicht mehr vorläufig ist. Leer: aus.</p>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={!valid || !changed} className={primary}>Gesamtwert speichern</button>
          {changed && <button type="button" onClick={() => { setDraft(start()); setThreshold(total.autoSummaryMinScore === null ? '' : String(total.autoSummaryMinScore)); setEnabled(total.active); setError(''); }} className={secondary}>Abbrechen</button>}
        </div>
      </fieldset>
    </form>
  </section>;
}

type CategoryPrompt = { categoryId: string; prompt: string };
/** `editing`: the category is fixed because the prompt exists already. */
type PromptForm = { categoryId: string; draft: string; editing: boolean };
const preview = (text: string) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat; };

/** Compact list of the category prompts of one score; the form appears only while adding or editing one. */
function CategoryPrompts({ score, categories, online, disabled }: { score: Score; categories: Category[]; online: boolean; disabled: boolean }) {
  const [items, setItems] = useState<CategoryPrompt[]>([]);
  const [form, setForm] = useState<PromptForm | null>(null);
  useUnsavedChanges(!!form && form.draft !== (items.find(item => item.categoryId === form.categoryId)?.prompt ?? ''));
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [restoreFocus, setRestoreFocus] = useState<string | null>(null);
  const sequence = useRef(0);
  const controls = useRef(new Map<string, HTMLButtonElement>());
  const register = (key: string) => (node: HTMLButtonElement | null) => { if (node) controls.current.set(key, node); else controls.current.delete(key); };
  const headingId = `${score.id}-category-prompts`;
  // Focus goes back to the control that started the action, unless the user moved it meanwhile.
  useEffect(() => {
    if (restoreFocus === null || busy) return;
    if (document.activeElement === document.body) [restoreFocus, 'add'].map(key => controls.current.get(key)).find(node => node && !node.disabled)?.focus();
    setRestoreFocus(null);
  }, [busy, restoreFocus]);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    const result = await request<{ items: CategoryPrompt[] }>(`/api/v1/scores/${encodeURIComponent(score.id)}/category-prompts`);
    if (current === sequence.current) { setItems(result.items); setLoaded(true); }
  }, [score.id]);
  useEffect(() => { setLoaded(false); if (online) void load().catch(e => setError(e instanceof Error ? e.message : 'Kategorie-Prompts konnten nicht geladen werden.')); return () => { sequence.current++; }; }, [online, load]);
  async function change(categoryId: string, prompt: string | null) {
    if (!online || !navigator.onLine || busy || disabled || !categoryId) return;
    setBusy(true); setError(''); setStatus('');
    let focus = prompt === null ? `remove:${categoryId}` : 'save';
    try {
      await request(`/api/v1/scores/${encodeURIComponent(score.id)}/category-prompts/${encodeURIComponent(categoryId)}`, { method: prompt === null ? 'DELETE' : 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(prompt === null ? {} : { prompt }) });
      await load();
      setStatus(prompt === null ? 'Kategorie-Prompt entfernt.' : 'Kategorie-Prompt gespeichert.');
      if (prompt === null) focus = 'add';
      else { focus = form?.editing || choices.length < 2 ? `edit:${categoryId}` : 'add'; setForm(null); }
    } catch (e) { setError(e instanceof Error ? e.message : 'Kategorie-Prompt konnte nicht geändert werden.'); }
    finally { setRestoreFocus(focus); setBusy(false); }
  }
  const label = (id: string) => categories.find(category => category.id === id)?.label ?? 'Unbekannte Kategorie';
  const archived = (id: string) => { const category = categories.find(item => item.id === id); return !category || !!category.archivedAt || id === fallbackCategoryId; };
  const rows = [...items].sort((a, b) => label(a.categoryId).localeCompare(label(b.categoryId), 'de'));
  const choices = categories.filter(category => !category.archivedAt && category.id !== fallbackCategoryId && !items.some(item => item.categoryId === category.id));
  const locked = !online || disabled || busy || !loaded;
  const open = (next: PromptForm) => { setError(''); setStatus(''); setForm(next); };
  return <div role="group" aria-labelledby={headingId} className="space-y-3 rounded-lg border-l-4 border-brand-200 bg-slate-50 p-3 sm:ml-4 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 id={headingId} className="text-sm font-semibold text-brand-900">Kategorie-Prompts für {score.name}</h4>
      <AddButton label="Kategorie-Prompt" buttonRef={register('add')} disabled={locked || !choices.length || !!form} onClick={() => open({ categoryId: '', draft: '', editing: false })} />
    </div>
    <p className="text-sm text-slate-600">Ein eigener Prompt ersetzt den Standard-Prompt dieser Bewertung nur für Artikel in der gewählten Kategorie.</p>
    {!form && error && <p role="alert" className="text-sm text-red-800">{error}</p>}{status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
    {loaded && !rows.length && !form && <p className="text-sm text-slate-500">Noch keine Kategorie-Prompts.</p>}
    {rows.length > 0 && <ul className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-surface">{rows.map(item => <li key={item.categoryId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
      <div className="min-w-0 flex-1 basis-56">
        <p className="wrap-anywhere text-sm font-semibold text-slate-900">{label(item.categoryId)}{archived(item.categoryId) && <span className={`ml-2 ${archivedBadge}`}>Archiviert</span>}</p>
        <p className="wrap-anywhere text-sm text-slate-600">{preview(item.prompt)}</p>
      </div>
      {!archived(item.categoryId) && <div className="flex gap-2">
        <button ref={register(`edit:${item.categoryId}`)} type="button" disabled={locked || !!form} aria-label={`Bearbeiten: ${label(item.categoryId)}`} onClick={() => open({ categoryId: item.categoryId, draft: item.prompt, editing: true })} className={secondary}>Bearbeiten</button>
        <button ref={register(`remove:${item.categoryId}`)} type="button" disabled={locked || !!form} aria-label={`Entfernen: ${label(item.categoryId)}`} onClick={() => void change(item.categoryId, null)} className={secondary}>Entfernen</button>
      </div>}
    </li>)}</ul>}
    {form && <Modal wide title={form.editing ? `Kategorie-Prompt für ${score.name} bearbeiten` : `Neuer Kategorie-Prompt für ${score.name}`} onClose={() => { setForm(null); setRestoreFocus(form.editing ? `edit:${form.categoryId}` : 'add'); }}>
    <form onSubmit={e => { e.preventDefault(); void change(form.categoryId, form.draft); }}>
      <fieldset disabled={!online || disabled || busy} className="min-w-0 space-y-3">
        <legend className="sr-only">{form.editing ? `Kategorie-Prompt für ${score.name} bearbeiten` : `Neuer Kategorie-Prompt für ${score.name}`}</legend>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        <div className={field}><label htmlFor={`${score.id}-category`}>Kategorie</label>
          <select id={`${score.id}-category`} required autoFocus={!form.editing} disabled={form.editing} value={form.categoryId} onChange={e => setForm({ ...form, categoryId: e.target.value })} className={input}>
            {form.editing ? <option value={form.categoryId}>{label(form.categoryId)}</option> : <><option value="">Kategorie wählen</option>{choices.map(category => <option key={category.id} value={category.id}>{category.label}</option>)}</>}
          </select></div>
        <div className={field}>
          <SettingHelp topic="Kategorie-Prompt" beside={<label htmlFor={`${score.id}-category-prompt`}>Kategorie-Prompt</label>}>
            Schreibe die vollständige Anweisung für diese Kategorie. Sie wird nicht an den Standard angehängt. Wenn du sie entfernst, gilt für neue Bewertungen dieser Artikel wieder der Standard-Prompt.
          </SettingHelp>
          <textarea id={`${score.id}-category-prompt`} required autoFocus={form.editing} maxLength={10000} value={form.draft} onChange={e => setForm({ ...form, draft: e.target.value })} className={area} />
        </div>
        <div className="flex flex-wrap gap-2">
          <button ref={register('save')} type="submit" className={primary}>Speichern</button>
          <button type="button" onClick={() => { setForm(null); setRestoreFocus(form.editing ? `edit:${form.categoryId}` : 'add'); }} className={secondary}>Abbrechen</button>
        </div>
      </fieldset>
    </form>
    </Modal>}
  </div>;
}

/** `composite`: the total takes only name, description, activity and its summary threshold. */
function ScoreForm({ initial, composite = false, title, submitLabel, disabled, save, remove, onCancel, register }: { initial: ScoreDefinitionInput; composite?: boolean; title: string; submitLabel: string; disabled: boolean; save: (value: Partial<ScoreDefinitionInput>) => Promise<boolean>; remove?: () => Promise<boolean>; onCancel?: () => void; register: (action: string, node: HTMLButtonElement | null) => void }) {
  const weightId = useId();
  const promptId = useId();
  const [draft, setDraft] = useState<ScoreDefinitionInput>(() => ({ name: initial.name, description: initial.description, prompt: initial.prompt, active: initial.active, includeTitle: initial.includeTitle, includeContent: initial.includeContent, includeCategory: initial.includeCategory, includeTagWeights: initial.includeTagWeights, includeSourceWeight: initial.includeSourceWeight, includeCategoryWeight: initial.includeCategoryWeight ?? false, autoSummaryMinScore: initial.autoSummaryMinScore ?? null, lowerIsBetter: initial.lowerIsBetter ?? false, weight: initial.weight ?? 1 }));
  // The threshold is typed as text so it can be cleared while editing; a valid number is copied into the draft.
  const [threshold, setThreshold] = useState(String(initial.autoSummaryMinScore ?? defaultAutoSummaryScore));
  const reset = () => { setDraft(empty); setThreshold(String(defaultAutoSummaryScore)); start.current = { draft: empty, threshold: String(defaultAutoSummaryScore) }; };
  // Compared with the values the form started from (or was reset to after creating a score).
  const start = useRef({ draft, threshold });
  useUnsavedChanges((Object.keys(start.current.draft) as (keyof ScoreDefinitionInput)[]).some(key => draft[key] !== start.current.draft[key]) || threshold !== start.current.threshold);
  const body = (): Partial<ScoreDefinitionInput> => composite
    ? { name: draft.name, description: draft.description, active: draft.active, autoSummaryMinScore: draft.autoSummaryMinScore } : draft;
  return <form onSubmit={e => { e.preventDefault(); void save(body()).then(ok => { if (ok && !remove && !composite) reset(); }); }}>
    <fieldset disabled={disabled} className="min-w-0 space-y-3"><legend className="sr-only">{title}</legend>
      <label className={field}>Name<input required maxLength={200} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} className={input} /></label>
      <label className={field}>Beschreibung<textarea required maxLength={2000} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} className={area} /></label>
      {composite ? <label className="flex min-h-11 min-w-0 items-center gap-2 text-sm text-slate-800"><input type="checkbox" className="size-5 shrink-0" checked={draft.active} onChange={e => setDraft({ ...draft, active: e.target.checked })} />Aktiv (Gesamtwert berechnen und anzeigen)</label> : <>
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
      <SettingHelp topic="Niedriger ist besser"
        beside={<label className="flex min-h-11 min-w-0 items-center gap-2 text-sm text-slate-800"><input type="checkbox" className="size-5 shrink-0" checked={!!draft.lowerIsBetter} onChange={e => setDraft({ ...draft, lowerIsBetter: e.target.checked })} />Niedriger ist besser</label>}>
        Für Bewertungen wie „Hype“, bei denen weniger besser ist: niedrige Werte erscheinen grün, hohe rot, und der Gesamtwert zählt 100 − Wert. Die Farbstufen selbst legst du unter „Farbcodierung“ fest.
      </SettingHelp>
      <div className={`${field} sm:max-w-64`}>
        <SettingHelp topic="Gewicht im Gesamtwert" beside={<label htmlFor={weightId}>Gewicht im Gesamtwert</label>}>
          Wie stark diese Bewertung in den Gesamtwert (Σ) eingeht: 1 ist normal, 2 doppelt, 0 gar nicht. Bis 5 in Schritten von 0,5. Eine Änderung berechnet alle Gesamtwerte sofort neu.
        </SettingHelp>
        <input id={weightId} type="number" required min={0} max={5} step={0.5} inputMode="decimal" value={draft.weight ?? 1} className={input}
          onChange={e => { const value = Number(e.target.value); if (e.target.value.trim() !== '' && Number.isFinite(value)) setDraft({ ...draft, weight: value }); }} />
      </div>
      </>}
      <div className="space-y-2">
        <SettingHelp topic="Automatisch zusammenfassen"
          beside={<label className="flex min-h-11 min-w-0 items-center gap-2 text-sm text-slate-800"><input type="checkbox" className="size-5 shrink-0" checked={draft.autoSummaryMinScore !== null}
            onChange={e => {
              const value = Number(threshold);
              const valid = threshold.trim() !== '' && Number.isFinite(value);
              if (e.target.checked && !valid) setThreshold(String(defaultAutoSummaryScore));
              setDraft({ ...draft, autoSummaryMinScore: !e.target.checked ? null : valid ? value : defaultAutoSummaryScore });
            }} />Automatisch zusammenfassen</label>}>
          Erreicht ein neues Ergebnis dieser Bewertung mindestens den Wert „ab Score“, wird automatisch eine Zusammenfassung angefordert, sofern der Artikel noch keine hat. Das verbraucht das automatische Kontingent (Tageslimit und Parallelität), nicht das der manuellen Anforderungen; ist es aufgebraucht, bleibt die Zusammenfassung aus. Vorhandene Ergebnisse werden nicht nachträglich zusammengefasst.{composite && ' Beim Gesamtwert erst, wenn er nicht mehr vorläufig ist, also alle gewichteten Bewertungen vorliegen oder endgültig fehlgeschlagen sind.'}
        </SettingHelp>
        {draft.autoSummaryMinScore !== null && <label className={`${field} sm:max-w-48`}>ab Score
          <input type="number" required min={0} max={100} step="any" inputMode="decimal" value={threshold} className={input}
            onChange={e => { setThreshold(e.target.value); const value = Number(e.target.value); if (e.target.value.trim() !== '' && Number.isFinite(value)) setDraft({ ...draft, autoSummaryMinScore: value }); }} /></label>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button ref={node => register(remove ? 'save' : 'create', node)} type="submit" className={primary}>{submitLabel}</button>
        {remove && <button ref={node => register('delete', node)} type="button" onClick={() => void remove()} className={secondary}>Bewertung löschen</button>}
        {onCancel && <button type="button" onClick={onCancel} className={secondary}>Abbrechen</button>}
      </div>
    </fieldset>
  </form>;
}
