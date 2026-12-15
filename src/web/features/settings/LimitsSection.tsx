import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { maxBucketConcurrency, maxDailyRequests, type BudgetPatch } from '../../../shared/budgets';
import type { UsageBucket } from '../../../shared/settings';
import { mutation, request } from '../../lib/api';
import { canGrantToday, grantTodayExtra, todayExtraStep } from './today-extra';
import { bucketTexts, budgetChanged, budgetPatch, ceilingText, concurrencyField, dailyField, dailyText, effectiveText, type Budget, type BudgetDraft } from './processing-logic';
import { field, input, NoteText, primary, secondary, SettingHelp, useFocusRestore, type Note } from './settings-ui';
import { useUnsavedChanges } from '../../lib/unsaved';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
const concurrencyChoices = Array.from({ length: maxBucketConcurrency }, (_, i) => String(i + 1));

/**
 * Daily request limit and concurrency per usage bucket, saved per bucket. A saved limit applies to the next
 * request. `onSaved` tells the usage table to reload, because it shows today's count against the limit.
 */
export function LimitsSection({ online, onSaved }: { online: boolean; onSaved: () => void }) {
  const [items, setItems] = useState<Budget[] | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<UsageBucket, BudgetDraft>>>({});
  const [notes, setNotes] = useState<Partial<Record<UsageBucket, Note>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  useUnsavedChanges(!!items && items.some(budget => budgetChanged(budget, drafts[budget.bucket])));
  const saves = useRef(0);
  const saveButtons = useRef(new Map<UsageBucket, HTMLButtonElement>());
  const focus = useFocusRestore(busy);
  const ready = !!items && !error;
  const locked = !online || !navigator.onLine || busy || !ready;

  useEffect(() => {
    if (!online) return;
    let active = true;
    const generation = saves.current;
    // Odd generations mean a save is in flight; neither its concurrent nor older reads may update the form.
    const current = () => active && generation % 2 === 0 && generation === saves.current;
    request<{ items: Budget[] }>('/api/v1/settings/budgets')
      .then(value => { if (current()) { setItems(value.items); setError(''); } })
      .catch(e => { if (current()) setError(message(e)); });
    return () => { active = false; };
  }, [online, retry]);

  const setDraft = (bucket: UsageBucket, change: BudgetDraft) => setDrafts(current => ({ ...current, [bucket]: { ...current[bucket], ...change } }));

  /** Sends one bucket's patch with the focus and read guards; `confirmation` is the text shown on success. */
  async function save(bucket: UsageBucket, patch: BudgetPatch, confirmation: string, container: HTMLElement | null) {
    if (locked) return;
    saves.current++;
    focus.start(container);
    setBusy(true); setNotes(current => ({ ...current, [bucket]: undefined }));
    try {
      const stored = await request<Budget>(`/api/v1/settings/budgets/${bucket}`, mutation('PATCH', patch));
      setItems(current => current && current.map(item => item.bucket === bucket ? stored : item));
      setDrafts(current => ({ ...current, [bucket]: undefined }));
      setNotes(current => ({ ...current, [bucket]: { tone: 'ok', text: confirmation } }));
      onSaved();
    } catch (e) { setNotes(current => ({ ...current, [bucket]: { tone: 'error', text: message(e) } })); }
    finally { saves.current++; setBusy(false); focus.finish(saveButtons.current.get(bucket) ?? null); }
  }

  /** "+25 für heute": more requests for the current UTC day only. */
  async function grantToday(bucket: UsageBucket) {
    if (locked) return;
    setBusy(true); setNotes(current => ({ ...current, [bucket]: undefined }));
    try {
      const stored = await grantTodayExtra(bucket);
      setItems(current => current && current.map(item => item.bucket === bucket ? stored : item));
      setNotes(current => ({ ...current, [bucket]: { tone: 'ok', text: `Heute +${stored.todayExtra} Anfragen freigeschaltet; gilt bis Mitternacht UTC.` } }));
      onSaved();
    } catch (e) { setNotes(current => ({ ...current, [bucket]: { tone: 'error', text: message(e) } })); }
    finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>, budget: Budget) {
    event.preventDefault();
    const result = budgetPatch(budget, drafts[budget.bucket]);
    if ('error' in result) { setNotes(current => ({ ...current, [budget.bucket]: { tone: 'error', text: result.error } })); return; }
    if (!Object.keys(result.patch).length) return;
    void save(budget.bucket, result.patch, 'Gespeichert. Gilt ab der nächsten Anfrage.', event.currentTarget);
  }

  return <section aria-labelledby="limits-heading" className="space-y-3">
    <div className="space-y-2">
      <h2 id="limits-heading" className="text-lg font-semibold text-slate-900">Limits</h2>
      <p className="text-sm text-slate-600">Wie viele Anfragen an den KI-Anbieter pro Tag und gleichzeitig gestartet werden dürfen, getrennt nach Art der Arbeit. Eine Änderung gilt ab der nächsten Anfrage, ein Neustart ist nicht nötig.</p>
      <p className="text-sm text-slate-600">Ein Tag endet um Mitternacht UTC (01:00 Uhr MEZ, 02:00 Uhr MESZ). Ist das Tageslimit erreicht, pausieren weitere Aufgaben und laufen nach dem Tageswechsel automatisch weiter. „+25 für heute“ erhöht das Limit nur bis zum Tageswechsel und weckt pausierte Aufgaben gleich wieder auf.</p>
    </div>
    {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>
      {online && <button type="button" onClick={() => setRetry(r => r + 1)} className={secondary}>Erneut laden</button>}</div>}
    {online && !items && !error && <p role="status" className="text-sm text-slate-600">Limits werden geladen …</p>}
    {items && <ul className="grid gap-4 lg:grid-cols-2">
      {items.map(budget => <li key={budget.bucket} className="min-w-0">
        <BucketCard budget={budget} draft={drafts[budget.bucket]} note={notes[budget.bucket]} locked={locked}
          saveRef={node => { if (node) saveButtons.current.set(budget.bucket, node); else saveButtons.current.delete(budget.bucket); }}
          onDraft={change => setDraft(budget.bucket, change)} onSubmit={event => submit(event, budget)}
          onClearDaily={container => void save(budget.bucket, { dailyRequests: null }, 'Altes Tageslimit entfernt. Gilt ab der nächsten Anfrage.', container)}
          onGrantToday={() => void grantToday(budget.bucket)} />
      </li>)}
    </ul>}
  </section>;
}

type CardProps = {
  budget: Budget; draft: BudgetDraft | undefined; note: Note | undefined; locked: boolean;
  saveRef: (node: HTMLButtonElement | null) => void;
  onDraft: (change: BudgetDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onClearDaily: (container: HTMLElement | null) => void;
  onGrantToday: () => void;
};

function BucketCard({ budget, draft, note, locked, saveRef, onDraft, onSubmit, onClearDaily, onGrantToday }: CardProps) {
  const id = useId();
  const texts = bucketTexts[budget.bucket];
  const daily = dailyField(budget, draft);
  const ceiling = ceilingText(budget);
  const effective = effectiveText(budget);
  const box = 'space-y-3 rounded-lg border border-slate-200 bg-surface p-4';
  const heading = <div>
    <h3 id={`${id}-name`} className="text-base font-semibold text-slate-900">{texts.name}</h3>
    <p className="mt-1 text-sm text-slate-600">{texts.runs}</p>
  </div>;
  if (!budget.inUse) return <div role="group" aria-labelledby={`${id}-name`} className={box}>
    {heading}
    <p className="text-sm text-slate-600">Noch nicht in Betrieb. Dafür gibt es keine Limits.</p>
  </div>;
  return <form aria-labelledby={`${id}-name`} noValidate className={box} onSubmit={onSubmit}>
    {heading}
    <div className="grid gap-4 sm:grid-cols-2">
      {budget.dailyEditable ? <div className={field}>
        <SettingHelp topic={`Tageslimit ${texts.name}`} beside={<label htmlFor={`${id}-daily`}>Tageslimit (Anfragen pro Tag)</label>}>
          Höchstzahl der Anfragen dieser Gruppe pro UTC-Tag. Wiederholungen und fehlgeschlagene Versuche zählen mit. „Unbegrenzt“ hebt das Limit auf.
        </SettingHelp>
        <input id={`${id}-daily`} type="number" inputMode="numeric" min="1" max={maxDailyRequests} step="1" value={daily.text} disabled={locked || daily.unlimited}
          onChange={event => onDraft({ daily: event.target.value })} className={input} />
        <label className="flex min-h-11 min-w-0 items-center gap-2 text-sm font-normal text-slate-800">
          <input type="checkbox" className="size-5 shrink-0" checked={daily.unlimited} disabled={locked} onChange={event => onDraft({ unlimited: event.target.checked })} />Unbegrenzt
        </label>
      </div> : <div className={field}>
        <SettingHelp topic={`Tageslimit ${texts.name}`} beside={<span>Tageslimit</span>}>
          Für den Klassifizierer gibt es bewusst kein Tageslimit. Begrenzt werden kann nur, wie viele Anfragen gleichzeitig laufen.
        </SettingHelp>
        {budget.dailyRequests === null && <p className="flex min-h-11 items-center text-sm font-normal text-slate-800">Kein Tageslimit</p>}
        {budget.dailyRequests !== null && <div className="space-y-2 rounded-lg bg-amber-50 px-3 py-2 text-sm font-normal text-amber-900 ring-1 ring-amber-200">
          <p>Aus einer früheren Einstellung ist noch ein Limit von {dailyText(budget.dailyRequests)} gespeichert und wirkt weiterhin.</p>
          <button type="button" disabled={locked} onClick={event => onClearDaily(event.currentTarget.closest('form'))} className={secondary}>Altes Tageslimit entfernen</button>
        </div>}
      </div>}
      <div className={field}>
        <SettingHelp topic={`Gleichzeitige Anfragen ${texts.name}`} beside={<label htmlFor={`${id}-concurrency`}>Gleichzeitige Anfragen</label>}>
          Wie viele Anfragen dieser Gruppe gleichzeitig laufen dürfen (1 bis {maxBucketConcurrency}). Weitere warten und werden automatisch erneut versucht. Die Aufgabenarten einer Gruppe arbeiten je nacheinander: mehr als eine gleichzeitige Anfrage entsteht nur, wenn verschiedene Aufgabenarten dieser Gruppe zugleich laufen.
        </SettingHelp>
        <select id={`${id}-concurrency`} value={concurrencyField(budget, draft)} disabled={locked || !budget.concurrencyEditable} onChange={event => onDraft({ concurrency: event.target.value })} className={input}>
          {budget.concurrency === null && <option value="">Nicht begrenzt</option>}
          {concurrencyChoices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
        </select>
      </div>
    </div>
    {ceiling && <div className="space-y-1">
      <SettingHelp topic={`Server-Obergrenze ${texts.name}`} beside={<p className="text-sm font-normal text-slate-800">Server-Obergrenze: {ceiling}. Die strengere Grenze gilt.</p>}>
        Der Betreiber hat diese Obergrenze in der Server-Umgebung festgelegt. Sie lässt sich hier nicht ändern und wird beim Start des Workers gelesen. Ohne sie entscheidet allein diese Einstellung.
      </SettingHelp>
      {effective && <p className="text-sm font-medium text-amber-900">Aktuell wirksam: {effective}.</p>}
    </div>}
    <div className="flex flex-wrap items-center gap-3">
      <button ref={saveRef} type="submit" disabled={locked || !budgetChanged(budget, draft)} className={primary}>Speichern</button>
      {canGrantToday(budget) && <button type="button" disabled={locked} onClick={onGrantToday} className={secondary}
        title="Erhöht das Tageslimit nur für heute (bis Mitternacht UTC); das gespeicherte Limit bleibt">+{todayExtraStep} für heute</button>}
      {budget.todayExtra > 0 && <span className="text-sm text-slate-600">Heute +{budget.todayExtra} (wirksam: {budget.effective.dailyRequests ?? 'unbegrenzt'})</span>}
      <NoteText note={note} />
    </div>
  </form>;
}
