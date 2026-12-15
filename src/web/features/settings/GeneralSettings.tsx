import { useEffect, useRef, useState, type FormEvent } from 'react';
import { mutation, request } from '../../lib/api';
import { field, input, NoteText, offlineNotice, primary, secondary, SettingHelp, useFocusRestore, type Note } from './settings-ui';
import { themeText, type ThemeMode } from '../../lib/theme';
import { SIGNAL_WEIGHT_KEYS, type SignalWeights } from '../../../shared/preferences';
import { useUnsavedChanges } from '../../lib/unsaved';

type Loaded = { halfLifeDays: number; weights: SignalWeights };
type WeightKey = keyof SignalWeights;
/** Label, help and allowed sign of each strength; votes count once per article, signals only when no vote applies. */
const strengths: Record<WeightKey, { label: string; help: string; sign: 'positive' | 'nonNegative' | 'nonPositive' }> = {
  target: { label: 'Stimme auf Quelle, Kategorie oder Schlagwort', help: 'Zählt nur für das gewählte Ziel und geht allen anderen Signalen dieses Artikels vor.', sign: 'positive' },
  article: { label: 'Artikel 👍/👎', help: 'Gilt für Quelle, Kategorie und alle Schlagwörter des Artikels, außer wo eine eigene Stimme besteht.', sign: 'positive' },
  summaryOpened: { label: 'Zusammenfassung geöffnet', help: 'Aufklappen der Zusammenfassung oder eine einzeln angeforderte Zusammenfassung.', sign: 'nonNegative' },
  contentOpened: { label: 'Rohtext geöffnet', help: 'Aufklappen des Rohtexts.', sign: 'nonNegative' },
  favorite: { label: 'Favorit', help: 'Solange der Artikel Favorit ist.', sign: 'nonNegative' },
  bookmark: { label: 'Lesezeichen', help: 'Solange der Artikel in der Leseliste ist, auch nachdem er gelesen wurde.', sign: 'nonNegative' },
  outbox: { label: 'Zum Weitergeben markiert', help: 'Auch nachdem das externe System den Artikel abgeholt hat.', sign: 'nonNegative' },
  skip: { label: 'Gelesen ohne Öffnen', help: 'Als gelesen markiert, ohne den Artikel aufzuklappen. Höchstens 0; spätere Aktionen oder Öffnen heben es auf.', sign: 'nonPositive' },
};
const signText = { positive: 'größer als null', nonNegative: 'mindestens null', nonPositive: 'höchstens null' } as const;
const signOk = (sign: keyof typeof signText, value: number) => sign === 'positive' ? value > 0 : sign === 'nonNegative' ? value >= 0 : value <= 0;
const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';

/**
 * The appearance (per device, no request), the preference half-life and the signal strengths. A read that started before or during
 * a save never replaces the saved value.
 */
export function GeneralSettings({ online, theme, onTheme, onHalfLifeSaved }: { online: boolean; theme: ThemeMode; onTheme(mode: ThemeMode): void; onHalfLifeSaved: () => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [halfLifeDraft, setHalfLifeDraft] = useState<string | undefined>();
  const [error, setError] = useState('');
  const [weightDrafts, setWeightDrafts] = useState<Partial<Record<WeightKey, string>>>({});
  const [notes, setNotes] = useState<{ halfLife?: Note; weights?: Note }>({});
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const saves = useRef(0);
  const halfLifeSave = useRef<HTMLButtonElement>(null);
  const weightsSave = useRef<HTMLButtonElement>(null);
  const focus = useFocusRestore(busy);
  const ready = !!data && !error;
  const locked = !online || !navigator.onLine || busy || !ready;

  useEffect(() => {
    if (!online) return;
    let active = true;
    const generation = saves.current;
    // Odd generations mean a save is in flight; neither its concurrent nor older reads may update the form.
    const current = () => active && generation % 2 === 0 && generation === saves.current;
    request<Loaded>('/api/v1/settings/preferences').then(preferences => {
      if (current()) { setData({ halfLifeDays: preferences.halfLifeDays, weights: preferences.weights }); setError(''); }
    }).catch(e => { if (current()) setError(message(e)); });
    return () => { active = false; };
  }, [online, retry]);

  /** Runs one save with the focus and read guards; `send` throws on failure and applies the confirmed value on success. */
  async function write(event: FormEvent<HTMLFormElement>, block: 'halfLife' | 'weights', button: HTMLButtonElement | null, send: () => Promise<void>) {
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
  useUnsavedChanges(!!data && ((halfLifeDraft !== undefined && halfLifeDraft !== String(data.halfLifeDays)) || Object.entries(weightDrafts).some(([key, value]) => value !== String(data.weights?.[key as WeightKey] ?? ''))));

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
        <h2 id="half-life-heading" className="text-lg font-semibold text-slate-900">Präferenzen aus Stimmen und Signalen</h2>
        <p className="mt-1 text-sm text-slate-600">Stimmen und Lesesignale ergeben deine Präferenz für Quellen, Kategorien und Schlagwörter (−1 bis +1, gemessen am Durchschnitt deiner Artikel). Alles verliert mit der Zeit an Gewicht: nach der Halbwertszeit zählt es nur noch halb.</p>
      </div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => void write(event, 'halfLife', halfLifeSave.current, async () => {
        const value = Number(halfLife);
        if (!halfLife.trim() || !Number.isFinite(value) || value <= 0) throw new Error('Die Halbwertszeit muss größer als null sein.');
        const result = await request<Loaded>('/api/v1/settings/preferences', mutation('PATCH', { halfLifeDays: value }));
        setData({ halfLifeDays: result.halfLifeDays, weights: result.weights }); setHalfLifeDraft(undefined); onHalfLifeSaved();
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
      <form aria-labelledby="signal-weights-heading" className="space-y-3" onSubmit={event => void write(event, 'weights', weightsSave.current, async () => {
        const weights = {} as SignalWeights;
        for (const key of SIGNAL_WEIGHT_KEYS) {
          const text = weightDrafts[key] ?? String(data?.weights?.[key] ?? '');
          const value = Number(text);
          if (!text.trim() || !Number.isFinite(value) || !signOk(strengths[key].sign, value)) throw new Error(`„${strengths[key].label}“ muss ${signText[strengths[key].sign]} sein.`);
          weights[key] = value;
        }
        const result = await request<Loaded>('/api/v1/settings/preferences', mutation('PATCH', { weights }));
        setData({ halfLifeDays: result.halfLifeDays, weights: result.weights }); setWeightDrafts({}); onHalfLifeSaved();
        setNotes(current => ({ ...current, weights: { tone: 'ok', text: 'Stärken gespeichert.' } }));
      })}>
        <div>
          <h3 id="signal-weights-heading" className="text-base font-semibold text-slate-900">Stärke der Signale</h3>
          <p className="mt-1 text-sm text-slate-600">Je Artikel zählt nur das stärkste zutreffende Signal: eigene Stimme, sonst Artikel-👍/👎, sonst das stärkste positive Signal, sonst „gelesen ohne Öffnen“. Bestehende Bewertungen werden nicht neu berechnet.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {SIGNAL_WEIGHT_KEYS.map(key => <div key={key} className={field}>
            <SettingHelp topic={strengths[key].label} beside={<label htmlFor={`signal-weight-${key}`}>{strengths[key].label}</label>}>{strengths[key].help}</SettingHelp>
            <input id={`signal-weight-${key}`} type="number" step="any" {...(strengths[key].sign === 'nonPositive' ? { max: '0' } : { min: '0' })} required
              value={weightDrafts[key] ?? String(data?.weights?.[key] ?? '')} disabled={locked} onChange={event => setWeightDrafts(current => ({ ...current, [key]: event.target.value }))} className={input} />
          </div>)}
        </div>
        <button ref={weightsSave} type="submit" disabled={locked} className={primary}>Stärken speichern</button>
        <NoteText note={notes.weights} />
      </form>
    </section>
  </div>;
}
