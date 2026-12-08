import { useEffect, useRef, useState, type FormEvent } from 'react';
import { mutation, request } from './api';
import { field, input, NoteText, offlineNotice, primary, secondary, SettingHelp, useFocusRestore, type Note } from './settings-ui';
import { themeText, type ThemeMode } from './theme';

type Loaded = { halfLifeDays: number };
const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';

/**
 * The appearance (per device, no request) and the vote half-life. A read that started before or during
 * a save never replaces the saved value.
 */
export function GeneralSettings({ online, theme, onTheme, onHalfLifeSaved }: { online: boolean; theme: ThemeMode; onTheme(mode: ThemeMode): void; onHalfLifeSaved: () => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [halfLifeDraft, setHalfLifeDraft] = useState<string | undefined>();
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<{ halfLife?: Note }>({});
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const saves = useRef(0);
  const halfLifeSave = useRef<HTMLButtonElement>(null);
  const focus = useFocusRestore(busy);
  const ready = !!data && !error;
  const locked = !online || !navigator.onLine || busy || !ready;

  useEffect(() => {
    if (!online) return;
    let active = true;
    const generation = saves.current;
    // Odd generations mean a save is in flight; neither its concurrent nor older reads may update the form.
    const current = () => active && generation % 2 === 0 && generation === saves.current;
    request<{ halfLifeDays: number }>('/api/v1/settings/preferences').then(preferences => {
      if (current()) { setData({ halfLifeDays: preferences.halfLifeDays }); setError(''); }
    }).catch(e => { if (current()) setError(message(e)); });
    return () => { active = false; };
  }, [online, retry]);

  /** Runs one save with the focus and read guards; `send` throws on failure and applies the confirmed value on success. */
  async function write(event: FormEvent<HTMLFormElement>, block: 'halfLife', button: HTMLButtonElement | null, send: () => Promise<void>) {
    event.preventDefault();
    if (locked) return;
    saves.current++;
    focus.start(event.currentTarget);
    setBusy(true); setNotes(current => ({ ...current, [block]: undefined }));
    try { await send(); }
    catch (e) { setNotes(current => ({ ...current, [block]: { tone: 'error', text: message(e) } })); }
    finally { saves.current++; setBusy(false); focus.finish(button); }
  }

  const halfLife = halfLifeDraft ?? String(data?.halfLifeDays ?? '');

  return <div className="space-y-8">
    {!online && <p role="status" className={offlineNotice}>Offline. Einstellungen sind nicht änderbar.</p>}
    {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>
      {online && <button type="button" onClick={() => setRetry(r => r + 1)} className={secondary}>Erneut laden</button>}</div>}

    <section aria-labelledby="theme-heading" className="space-y-3">
      <div>
        <h2 id="theme-heading" className="text-lg font-semibold text-slate-900">Darstellung</h2>
        <p className="mt-1 text-sm text-slate-600">Gilt nur für dieses Gerät. „Automatisch“ folgt der Einstellung des Systems.</p>
      </div>
      <div role="radiogroup" aria-labelledby="theme-heading" className="inline-flex gap-0.5 rounded-lg bg-slate-200/70 p-1">
        {(['system', 'light', 'dark'] as const).map(mode => <label key={mode} className={`inline-flex min-h-11 cursor-pointer items-center rounded-md px-3 text-sm font-medium sm:min-h-9 ${theme === mode ? 'bg-primary text-white shadow-sm' : 'text-slate-700 hover:bg-surface'}`}>
          <input type="radio" name="theme" value={mode} checked={theme === mode} onChange={() => onTheme(mode)} className="sr-only" />{themeText[mode]}
        </label>)}
      </div>
    </section>

    <section aria-labelledby="half-life-heading" className="space-y-3">
      <div>
        <h2 id="half-life-heading" className="text-lg font-semibold text-slate-900">Gewichtung von Stimmen</h2>
        <p className="mt-1 text-sm text-slate-600">Stimmen verlieren mit der Zeit an Gewicht: nach der Halbwertszeit zählt eine Stimme nur noch halb. Das wirkt auf die Gewichte von Quellen und Schlagwörtern.</p>
      </div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => void write(event, 'halfLife', halfLifeSave.current, async () => {
        const value = Number(halfLife);
        if (!halfLife.trim() || !Number.isFinite(value) || value <= 0) throw new Error('Die Halbwertszeit muss größer als null sein.');
        const result = await request<{ halfLifeDays: number }>('/api/v1/settings/preferences', mutation('PATCH', { halfLifeDays: value }));
        setData({ halfLifeDays: result.halfLifeDays }); setHalfLifeDraft(undefined); onHalfLifeSaved();
        setNotes(current => ({ ...current, halfLife: { tone: 'ok', text: 'Halbwertszeit gespeichert.' } }));
      })}>
        <div className={`${field} w-full sm:w-72`}>
          <SettingHelp topic="Halbwertszeit der Stimmen" beside={<label htmlFor="preference-half-life">Halbwertszeit der Stimmen (Tage)</label>}>
            Bei 90 Tagen zählt eine Stimme nach 90 Tagen halb und nach 180 Tagen zu einem Viertel. Ein kleinerer Wert gibt neueren Stimmen mehr Einfluss gegenüber älteren. Der manuelle Ausgleich nimmt nicht ab.
          </SettingHelp>
          <input id="preference-half-life" type="number" min="0" step="any" required value={halfLife} disabled={locked} onChange={event => setHalfLifeDraft(event.target.value)} className={input} />
        </div>
        <button ref={halfLifeSave} type="submit" disabled={locked} className={primary}>Halbwertszeit speichern</button>
        <div className="basis-full"><NoteText note={notes.halfLife} /></div>
      </form>
    </section>
  </div>;
}
