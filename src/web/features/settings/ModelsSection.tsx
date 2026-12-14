import { useEffect, useId, useRef, useState } from 'react';
import { HttpError, mutation, request } from '../../lib/api';
import { modelChanged, modelChoice, modelKey, modelProblem, modelRestore, modelTarget, modelTexts, modelText, restartText, type ModelItem, type ModelValue } from './processing-logic';
import { badge, field, input, NoteText, primary, secondary, SettingHelp, useFocusRestore, type Note } from './settings-ui';
import type { ModelRole } from '../../../shared/settings';
import { useUnsavedChanges } from '../../lib/unsaved';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
/** The server's reasons are English and short; the page says what it means for the user. */
const saveError = (e: unknown) => e instanceof HttpError && e.status === 400
  ? 'Der Server hat diese Auswahl abgelehnt: Das Modell wird für diese Aufgabe nicht angeboten oder die Aufgabe ist nicht in Betrieb. Lade die Seite neu und versuche es erneut.'
  : message(e);

type Pending = { role: ModelRole; target: ModelValue; restore: boolean };

/**
 * Which model each role uses. A role is changed only to a pair the server says it can run; a change asks for
 * confirmation first, because the worker and the stored results depend on it. Roles no code runs are listed
 * read-only and collapsed.
 */
export function ModelsSection({ online }: { online: boolean }) {
  const [items, setItems] = useState<ModelItem[] | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<ModelRole, string>>>({});
  const [notes, setNotes] = useState<Partial<Record<ModelRole, Note>>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  useUnsavedChanges(!!items && items.some(item => modelChanged(item, drafts[item.role])));
  const saves = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const returning = useRef(false);
  const cards = useRef(new Map<ModelRole, HTMLElement>());
  const focus = useFocusRestore(busy);
  const ready = !!items && !error;
  const locked = !online || !navigator.onLine || busy || !ready;

  useEffect(() => {
    if (!online) return;
    let active = true;
    const generation = saves.current;
    // Odd generations mean a save is in flight; neither its concurrent nor older reads may update the form.
    const current = () => active && generation % 2 === 0 && generation === saves.current;
    request<{ items: ModelItem[] }>('/api/v1/settings/models')
      .then(value => { if (current()) { setItems(value.items); setError(''); } })
      .catch(e => { if (current()) setError(message(e)); });
    return () => { active = false; };
  }, [online, retry]);

  // Cancelling returns focus to the button that opened the confirmation, once it is enabled again.
  useEffect(() => { if (!pending && returning.current) { returning.current = false; opener.current?.focus(); } }, [pending]);

  async function confirm(choice: Pending) {
    if (locked) return;
    saves.current++;
    focus.start(document.body);
    setBusy(true); setNotes(current => ({ ...current, [choice.role]: undefined }));
    let ok = false;
    try {
      const stored = await request<ModelItem>(`/api/v1/settings/models/${choice.role}`, mutation('PATCH', choice.target));
      setItems(current => current && current.map(item => item.role === choice.role ? stored : item));
      setDrafts(current => ({ ...current, [choice.role]: undefined }));
      setNotes(current => ({ ...current, [choice.role]: { tone: 'ok', text: 'Gespeichert.' } }));
      ok = true;
    } catch (e) { setNotes(current => ({ ...current, [choice.role]: { tone: 'error', text: saveError(e) } })); }
    finally { saves.current++; setBusy(false); setPending(null); focus.finish((ok ? cards.current.get(choice.role) : opener.current) ?? null); }
  }

  const used = items?.filter(item => item.used) ?? [];
  const unused = items?.filter(item => !item.used) ?? [];
  const open = (choice: Pending, trigger: HTMLElement) => { opener.current = trigger; setNotes(current => ({ ...current, [choice.role]: undefined })); setPending(choice); };
  const close = () => { returning.current = true; setPending(null); };

  return <section aria-labelledby="models-heading" className="space-y-3">
    <div className="space-y-2">
      <h2 id="models-heading" className="text-lg font-semibold text-slate-900">Modelle</h2>
      <p className="text-sm text-slate-600">Welches KI-Modell welche Aufgabe übernimmt. Der Server kann für jede Art von Aufgabe nur ein bestimmtes Modell ausführen; angeboten wird deshalb nur, was auch läuft. Wo es nichts zu wählen gibt, ist die Zeile gesperrt.</p>
      <p className="text-sm text-slate-600">Ein Neustart ist nur nötig, wenn ein Hinweis „Neustart nötig“ erscheint. Das ist der Fall, wenn der Worker oder die Zusammenfassungen beim Start wegen eines gespeicherten, nicht ausführbaren Modells abgeschaltet blieben.</p>
    </div>
    {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>
      {online && <button type="button" onClick={() => setRetry(r => r + 1)} className={secondary}>Erneut laden</button>}</div>}
    {online && !items && !error && <p role="status" className="text-sm text-slate-600">Modelle werden geladen …</p>}
    {items && used.length === 0 && <p className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-700 ring-1 ring-slate-200">Auf diesem Server ist die KI-Verarbeitung ausgeschaltet. Es wird kein Modell verwendet.</p>}
    {used.length > 0 && <ul className="grid gap-4 lg:grid-cols-2">
      {used.map(item => <li key={item.role} className="min-w-0">
        <RoleCard item={item} draft={drafts[item.role]} note={notes[item.role]} locked={locked} pending={pending?.role === item.role ? pending : null}
          cardRef={node => { if (node) cards.current.set(item.role, node); else cards.current.delete(item.role); }}
          onDraft={key => setDrafts(current => ({ ...current, [item.role]: key }))}
          onAsk={(choice, trigger) => open(choice, trigger)} onConfirm={choice => void confirm(choice)} onCancel={close} />
      </li>)}
    </ul>}
    {unused.length > 0 && <details className="rounded-lg border border-slate-200 bg-surface">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-medium text-slate-800">Nicht verwendete Aufgaben ({unused.length})</summary>
      <ul className="divide-y divide-slate-100 border-t border-slate-100">
        {unused.map(item => <li key={item.role} className="space-y-1 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900">{modelTexts[item.role].name}</h3>
            <span className={`${badge} bg-slate-50 text-slate-700 ring-slate-200`}>nicht verwendet</span>
          </div>
          <p className="text-sm text-slate-600">{modelTexts[item.role].runs} Gespeichert: {modelText(item, item)}. Nicht änderbar.</p>
        </li>)}
      </ul>
    </details>}
  </section>;
}

type CardProps = {
  item: ModelItem; draft: string | undefined; note: Note | undefined; locked: boolean; pending: Pending | null;
  cardRef: (node: HTMLDivElement | null) => void;
  onDraft: (key: string) => void;
  onAsk: (choice: Pending, trigger: HTMLElement) => void;
  onConfirm: (choice: Pending) => void;
  onCancel: () => void;
};

function RoleCard({ item, draft, note, locked, pending, cardRef, onDraft, onAsk, onConfirm, onCancel }: CardProps) {
  const id = useId();
  const texts = modelTexts[item.role];
  const choice = modelChoice(item, draft);
  const target = modelTarget(item, choice);
  const restore = modelRestore(item);
  const problem = modelProblem(item);
  const hasFallback = !!(item.fallbackProvider && item.fallbackModel);
  return <div ref={cardRef} role="group" tabIndex={-1} aria-labelledby={`${id}-name`} className="space-y-3 rounded-lg border border-slate-200 bg-surface p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-700">
    <div>
      <h3 id={`${id}-name`} className="text-base font-semibold text-slate-900">{texts.name}</h3>
      <p className="mt-1 text-sm text-slate-600">{texts.runs}</p>
    </div>
    {item.editable ? <div className={field}>
      <SettingHelp topic={`Modell ${texts.name}`} beside={<label htmlFor={`${id}-model`}>Modell</label>}>
        Nur Modelle, die der Server für diese Aufgabe ausführen kann. {item.role === 'summary' || item.role === 'formatting'
          ? 'Zusammenfassungen und Aufbereitung laufen mit dem Textmodell. „Nicht festgelegt“ und das Textmodell bewirken dasselbe; ein anderes Modell würde Zusammenfassungen abschalten und wird deshalb nicht angeboten.'
          : 'Die Auswahl wird beim Speichern geprüft.'}
      </SettingHelp>
      <select id={`${id}-model`} value={choice} disabled={locked || !!pending} onChange={event => onDraft(event.target.value)} className={input}>
        {item.nullable && <option value="">Nicht festgelegt (Standard)</option>}
        {item.options.map(option => <option key={modelKey(option)} value={modelKey(option)}>{option.label}</option>)}
        {/* A stored value the server cannot run stays visible, so choosing "Nicht festgelegt" is a real change. */}
        {choice !== '' && !item.options.some(option => modelKey(option) === choice) && <option value={choice} disabled>{choice} (nicht unterstützt)</option>}
      </select>
    </div> : <div className="space-y-1">
      <p className="text-sm font-medium text-slate-700">Modell</p>
      <p className="wrap-anywhere text-sm font-normal text-slate-900">{modelText(item, item)}</p>
      <p className="text-sm text-slate-600">{item.supported
        ? 'Fest vorgegeben: Der Server kann für diese Aufgabe nur dieses Modell ausführen. Es gibt nichts zu wählen.'
        : `Der Server kann für diese Aufgabe nur ${item.options.map(option => option.label).join(' oder ') || 'ein bestimmtes Modell'} ausführen. Stelle den Standard wieder her.`}</p>
    </div>}
    {problem && <p role="alert" className="wrap-anywhere rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">{problem}</p>}
    {hasFallback && <p className="wrap-anywhere text-sm text-slate-600">Gespeichertes Ausweichmodell: {item.fallbackProvider}/{item.fallbackModel}. Es wird nicht verwendet und lässt sich hier nicht ändern.</p>}
    {item.restartRequired && <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900 ring-1 ring-amber-200">{restartText(item)}: Das gespeicherte Modell ist in Ordnung, aber der laufende Prozess wurde ohne es gestartet.</p>}
    <div className="flex flex-wrap items-center gap-3">
      {item.editable && <button type="button" disabled={locked || !!pending || !modelChanged(item, draft) || !target}
        onClick={event => { if (target) onAsk({ role: item.role, target, restore: false }, event.currentTarget); }} className={primary}>Speichern</button>}
      {restore && <button type="button" disabled={locked || !!pending}
        onClick={event => onAsk({ role: item.role, target: restore, restore: true }, event.currentTarget)} className={secondary}>Standard wiederherstellen</button>}
      {!pending && <NoteText note={note} />}
    </div>
    {pending && <Confirmation item={item} pending={pending} busy={locked} onConfirm={() => onConfirm(pending)} onCancel={onCancel} />}
  </div>;
}

/** Inline confirmation: what changes, and what a change can cost or break. Focus starts on "Abbrechen". */
function Confirmation({ item, pending, busy, onConfirm, onCancel }: { item: ModelItem; pending: Pending; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  const name = modelTexts[item.role].name;
  return <div role="alertdialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-warnings`}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); if (!busy) onCancel(); } }}
    className="space-y-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950 ring-1 ring-amber-300">
    <p id={`${id}-title`} className="font-semibold">{pending.restore ? `Standard für „${name}“ wiederherstellen?` : `Modell für „${name}“ ändern?`}</p>
    <p className="wrap-anywhere">Von: {modelText(item, item)}<br />Zu: {modelText(item, pending.target)}</p>
    <ul id={`${id}-warnings`} className="list-disc space-y-1 pl-5">
      <li>Kosten können sich ändern: Ein anderes Modell kann andere Kosten verursachen.</li>
      <li>Vorhandene Bewertungen und Schlagwörter bleiben erhalten. Ergebnisse von Aufgaben, die gerade laufen, gelten als veraltet und werden verworfen.</li>
      <li>Wartende Aufgaben können mit „Konfiguration erforderlich“ fehlschlagen, wenn das Modell nicht zur Konfiguration des Workers passt.</li>
      <li>Zusammenfassungen funktionieren nur mit unterstützten Modellen. Mit einem anderen Modell sind sie abgeschaltet.</li>
    </ul>
    <div className="flex flex-wrap gap-3">
      <button ref={cancel} type="button" disabled={busy} onClick={onCancel} className={secondary}>Abbrechen</button>
      <button type="button" disabled={busy} onClick={onConfirm} className={primary}>{pending.restore ? 'Wiederherstellen' : 'Modell ändern'}</button>
    </div>
  </div>;
}
