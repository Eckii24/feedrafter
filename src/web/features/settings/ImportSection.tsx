import { useEffect, useRef, useState, type FormEvent } from 'react';
import { mutation, request } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { convertInterval, importChanged, importPatch, intervalField, intervalText, type ImportDraft, type ImportSettings, type IntervalUnit } from './processing-logic';
import { field, input, NoteText, primary, secondary, SettingHelp, useFocusRestore, type Note } from './settings-ui';
import { useUnsavedChanges } from '../../lib/unsaved';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';

/**
 * Switches and interval of the FreshRSS import, saved together. The server restarts the interval when the import switch
 * or interval is sent, so only changed fields are sent and the schedule line shows what the server confirmed.
 */
export function ImportSection({ online }: { online: boolean }) {
  const [data, setData] = useState<ImportSettings | null>(null);
  const [draft, setDraft] = useState<ImportDraft>({});
  const [note, setNote] = useState<Note | undefined>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const saves = useRef(0);
  const saveButton = useRef<HTMLButtonElement>(null);
  const focus = useFocusRestore(busy);
  const ready = !!data && !error;
  const locked = !online || !navigator.onLine || busy || !ready;

  useEffect(() => {
    if (!online) return;
    let active = true;
    const generation = saves.current;
    // Odd generations mean a save is in flight; neither its concurrent nor older reads may update the form.
    const current = () => active && generation % 2 === 0 && generation === saves.current;
    request<ImportSettings>('/api/v1/settings/import')
      .then(value => { if (current()) { setData(value); setError(''); } })
      .catch(e => { if (current()) setError(message(e)); });
    return () => { active = false; };
  }, [online, retry]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || !data) return;
    const result = importPatch(data, draft);
    if ('error' in result) { setNote({ tone: 'error', text: result.error }); return; }
    if (!Object.keys(result.patch).length) return;
    saves.current++;
    focus.start(event.currentTarget);
    setBusy(true); setNote(undefined);
    try {
      setData(await request<ImportSettings>('/api/v1/settings/import', mutation('PATCH', result.patch)));
      setDraft({});
      setNote({ tone: 'ok', text: 'Gespeichert.' });
    } catch (e) { setNote({ tone: 'error', text: message(e) }); }
    finally { saves.current++; setBusy(false); focus.finish(saveButton.current); }
  }

  const enabled = draft.enabled ?? data?.importEnabled ?? false;
  const markRead = draft.markRead ?? data?.freshrssMarkRead ?? false;
  const interval = data ? intervalField(data, draft) : { value: '', unit: 'hours' as IntervalUnit };
  useUnsavedChanges(!!data && importChanged(data, draft));

  return <section aria-labelledby="import-heading" className="space-y-3">
    <div className="space-y-2">
      <h2 id="import-heading" className="text-lg font-semibold text-slate-900">Automatischer Import</h2>
      <p className="text-sm text-slate-600">Der Worker prüft jede Minute, ob ein Import aus FreshRSS fällig ist. Ein Import, den du selbst über „Importieren“ im Menü startest, läuft immer, auch wenn der automatische Import aus ist.</p>
    </div>
    {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>
      {online && <button type="button" onClick={() => setRetry(r => r + 1)} className={secondary}>Erneut laden</button>}</div>}
    {online && !data && !error && <p role="status" className="text-sm text-slate-600">Import-Einstellungen werden geladen …</p>}
    <form noValidate className="max-w-xl space-y-4" onSubmit={event => void submit(event)}>
      <SettingHelp topic="Automatisch importieren" beside={<label className="flex min-h-11 min-w-0 items-center gap-2 text-sm font-medium text-slate-800">
        <input type="checkbox" className="size-5 shrink-0" checked={enabled} disabled={locked} onChange={event => setDraft(current => ({ ...current, enabled: event.target.checked }))} />Automatisch importieren</label>}>
        Ist der Schalter an, startet der Worker einen Import, sobald der geplante Zeitpunkt erreicht ist, und plant danach den nächsten. Ist er aus, startet der Worker nichts von selbst. War der Worker zum geplanten Zeitpunkt nicht aktiv, holt er den Import einmal nach, sobald er wieder läuft.
      </SettingHelp>
      <div className={field}>
        <SettingHelp topic="Import-Intervall" beside={<label htmlFor="import-interval">Intervall</label>}>
          Abstand zwischen zwei automatischen Importen, mindestens 1 Minute. Beim Speichern beginnt das Intervall neu: Der nächste Import startet frühestens nach einem vollen Intervall ab dem Speichern, auch wenn du nur den Schalter „Automatisch importieren“ änderst.
        </SettingHelp>
        <div className="flex gap-2">
          <input id="import-interval" type="number" inputMode="decimal" min="1" step="any" value={interval.value} disabled={locked}
            onChange={event => setDraft(current => ({ ...current, value: event.target.value }))} className={`${input} min-w-0 flex-1`} />
          <div className="w-32 shrink-0">
            <select aria-label="Einheit des Intervalls" value={interval.unit} disabled={locked} className={input}
              onChange={event => { const unit = event.target.value as IntervalUnit; setDraft(current => ({ ...current, unit, value: convertInterval(interval.value, interval.unit, unit) })); }}>
              <option value="minutes">Minuten</option><option value="hours">Stunden</option>
            </select>
          </div>
        </div>
        {data && <span className="text-xs font-normal text-slate-600">Gespeichert: alle {intervalText(data.importIntervalSeconds)}</span>}
      </div>
      {data && <NextImport settings={data} />}
      <SettingHelp topic="In FreshRSS als gelesen markieren" beside={<label className="flex min-h-11 min-w-0 items-center gap-2 text-sm font-medium text-slate-800">
        <input type="checkbox" className="size-5 shrink-0" checked={markRead} disabled={locked} onChange={event => setDraft(current => ({ ...current, markRead: event.target.checked }))} />Übernommene Artikel in FreshRSS als gelesen markieren</label>}>
        Gilt für jeden Import, automatisch oder manuell. Ist der Schalter an, markiert der Import jeden Artikel erst nach dem dauerhaften Speichern hier einzeln in FreshRSS als gelesen, nie einen ganzen Feed. „Gelesen“ heißt in FreshRSS dann „übernommen“; dein Lesestatus hier bleibt davon unberührt. Beim ersten Import mit Schalter an werden auch alle früher übernommenen, in FreshRSS noch ungelesenen Artikel markiert. Ist er aus, ändert der Import nichts in FreshRSS. Das Speichern dieses Schalters verschiebt den nächsten Import nicht.
      </SettingHelp>
      <div className="flex flex-wrap items-center gap-3">
        <button ref={saveButton} type="submit" disabled={locked || !data || !importChanged(data, draft)} className={primary}>Speichern</button>
        <NoteText note={note} />
      </div>
    </form>
  </section>;
}

/** When the saved settings will start the next import, in words; the time is shown in the browser's zone. */
function NextImport({ settings }: { settings: ImportSettings }) {
  const at = settings.nextImportAt ? Date.parse(settings.nextImportAt) : Number.NaN;
  let text;
  if (!settings.importEnabled) text = 'Aus. Es ist kein automatischer Import geplant.';
  else if (Number.isNaN(at)) text = 'Fällig: startet mit der nächsten Prüfung des Workers, innerhalb etwa einer Minute.';
  else if (at <= Date.now()) text = <>Fällig seit <time dateTime={settings.nextImportAt!}>{new Date(at).toLocaleString('de-DE')}</time>. Startet mit der nächsten Prüfung des Workers.</>;
  else text = <><time dateTime={settings.nextImportAt!}>{new Date(at).toLocaleString('de-DE')}</time> ({relativeTime(settings.nextImportAt)})</>;
  return <p className="text-sm text-slate-800"><span className="font-medium">Nächster Import: </span>{text}</p>;
}
