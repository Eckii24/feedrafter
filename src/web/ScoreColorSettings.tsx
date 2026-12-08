import { useEffect, useState, type FormEvent } from 'react';
import { defaultScoreThresholds, validThresholds, type ScoreLevel, type ScoreThresholds } from '../shared/grouping';
import { mutation, request } from './api';
import { colorNames, levelDot, levelRange } from './score-colors';
import { field, input, NoteText, primary, secondary, SectionHeader, type Note } from './settings-ui';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
const levels: ScoreLevel[] = [4, 3, 2, 1, 0];

/**
 * The colour levels of score values: four lower bounds split 0–100 into five levels from red to green. They colour the
 * scores in the list and are the bands of a grouping by score. A score can invert them in its own settings.
 */
export function ScoreColorSettings({ online }: { online: boolean }) {
  const [saved, setSaved] = useState<ScoreThresholds | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  useEffect(() => {
    if (!online) return;
    let active = true;
    request<{ thresholds: number[] }>('/api/v1/settings/score-colors')
      .then(result => { const valid = validThresholds(result.thresholds) ?? defaultScoreThresholds; if (active) { setSaved(valid); setDraft(valid.map(String)); } })
      .catch(e => { if (active) setNote({ tone: 'error', text: `Nicht geladen: ${message(e)}` }); });
    return () => { active = false; };
  }, [online]);
  const parsed = validThresholds(draft.map(value => value.trim() === '' ? Number.NaN : Number(value)));
  const preview = parsed ?? saved ?? defaultScoreThresholds;
  const changed = !!saved && draft.some((value, index) => Number(value) !== saved[index]);
  const locked = !online || busy || !saved;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || !parsed) return;
    setBusy(true); setNote(null);
    try {
      const result = await request<{ thresholds: number[] }>('/api/v1/settings/score-colors', mutation('PUT', { thresholds: parsed }));
      const valid = validThresholds(result.thresholds) ?? parsed;
      setSaved(valid); setDraft(valid.map(String));
      setNote({ tone: 'ok', text: 'Farbcodierung gespeichert. Die Liste zeigt sie nach dem nächsten Aktualisieren.' });
    } catch (e) { setNote({ tone: 'error', text: `Nicht gespeichert: ${message(e)}` }); }
    finally { setBusy(false); }
  }

  return <section aria-labelledby="score-colors-heading" className="space-y-3">
    <SectionHeader id="score-colors-heading" title="Farbcodierung" description="Fünf Stufen von Rot bis Grün färben die Bewertungen in der Liste; eine Gruppierung nach Bewertung nutzt dieselben Stufen. Bei einer Bewertung mit „Farben umkehren“ gilt die Skala andersherum." />
    <form onSubmit={event => void submit(event)} className="space-y-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[1, 2, 3, 4].map(level => <label key={level} className={field}>
          <span className="flex items-center gap-1.5"><span aria-hidden="true" className={`size-2.5 rounded-full ${levelDot(level as ScoreLevel)}`} />{colorNames[level]} ab</span>
          <input type="number" min={0} max={100} step="any" inputMode="decimal" required disabled={locked} value={draft[level - 1] ?? ''}
            onChange={event => setDraft(current => current.map((value, index) => index === level - 1 ? event.target.value : value))} className={input} />
        </label>)}
      </div>
      <ul aria-label="Vorschau der Stufen" className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
        {levels.map(level => <li key={level} className="flex items-center gap-1.5"><span aria-hidden="true" className={`size-2.5 rounded-full ${levelDot(level)}`} />{colorNames[level]}: {levelRange(level, preview)}</li>)}
      </ul>
      {!parsed && draft.length > 0 && <p role="alert" className="text-sm text-red-800">Die Grenzen müssen aufsteigen, die erste über 0 und die letzte höchstens 100.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={locked || !parsed || !changed} className={primary}>Farbcodierung speichern</button>
        <button type="button" disabled={locked} onClick={() => setDraft(defaultScoreThresholds.map(String))} className={secondary}>Standard (20/40/60/80)</button>
        <NoteText note={note} />
      </div>
    </form>
  </section>;
}
