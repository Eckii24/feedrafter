import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { defaultScoreColors, defaultScoreThresholds, validColors, validThresholds, type ScoreColors, type ScoreLevel, type ScoreThresholds } from '../../../shared/grouping';
import { mutation, request } from '../../lib/api';
import { applyScoreColors, colorNames, levelRange } from '../reader/score-colors';
import { input, NoteText, primary, secondary, SectionHeader, type Note } from './settings-ui';
import { useUnsavedChanges } from '../../lib/unsaved';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
const levels: ScoreLevel[] = [4, 3, 2, 1, 0];
type Saved = { thresholds: ScoreThresholds; colors: ScoreColors };
type Response = { thresholds: number[]; colors?: string[] };
const fromResponse = (result: Response, fallback?: Saved): Saved => ({
  thresholds: validThresholds(result.thresholds) ?? fallback?.thresholds ?? defaultScoreThresholds,
  colors: validColors(result.colors) ?? fallback?.colors ?? defaultScoreColors,
});
const swatch = (color: string) => ({ '--score': color }) as CSSProperties;

/**
 * The colour levels of score values: four lower bounds split 0–100 into five levels, each with its own colour (red to
 * green by default). They colour the scores in the list and are the bands of a grouping by score. A score can invert
 * them in its own settings.
 */
export function ScoreColorSettings({ online }: { online: boolean }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [colors, setColors] = useState<string[]>([...defaultScoreColors]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const take = (next: Saved) => { setSaved(next); setDraft(next.thresholds.map(String)); setColors([...next.colors]); };
  useEffect(() => {
    if (!online) return;
    let active = true;
    request<Response>('/api/v1/settings/score-colors')
      .then(result => { if (active) take(fromResponse(result)); })
      .catch(e => { if (active) setNote({ tone: 'error', text: `Nicht geladen: ${message(e)}` }); });
    return () => { active = false; };
  }, [online]);
  const parsed = validThresholds(draft.map(value => value.trim() === '' ? Number.NaN : Number(value)));
  const parsedColors = validColors(colors);
  const preview = parsed ?? saved?.thresholds ?? defaultScoreThresholds;
  const changed = !!saved && (draft.some((value, index) => Number(value) !== saved.thresholds[index]) || colors.some((color, index) => color.toLowerCase() !== saved.colors[index]));
  const locked = !online || busy || !saved;
  useUnsavedChanges(changed);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || !parsed || !parsedColors) return;
    setBusy(true); setNote(null);
    try {
      const result = fromResponse(await request<Response>('/api/v1/settings/score-colors', mutation('PUT', { thresholds: parsed, colors: parsedColors })), { thresholds: parsed, colors: parsedColors });
      take(result);
      applyScoreColors(result.colors);
      setNote({ tone: 'ok', text: 'Farbcodierung gespeichert.' });
    } catch (e) { setNote({ tone: 'error', text: `Nicht gespeichert: ${message(e)}` }); }
    finally { setBusy(false); }
  }

  return <section aria-labelledby="score-colors-heading" className="space-y-3">
    <SectionHeader id="score-colors-heading" title="Farbcodierung" description="Fünf Stufen färben die Bewertungen in der Liste; eine Gruppierung nach Bewertung nutzt dieselben Stufen. Grenzen und Farben legst du hier fest. Bei einer Bewertung mit „Farben umkehren“ gilt die Skala andersherum." />
    <form onSubmit={event => void submit(event)} className="space-y-3">
      <ul aria-label="Stufen" className="max-w-md divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-surface">
        {levels.map(level => <li key={level} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
          <label className="flex min-h-11 min-w-36 flex-1 items-center gap-2 text-sm font-medium text-slate-700">
            <input type="color" aria-label={`Farbe ${colorNames[level]}`} disabled={locked} value={colors[level] ?? defaultScoreColors[level]}
              onChange={event => setColors(current => current.map((color, index) => index === level ? event.target.value : color))}
              className="h-9 w-12 shrink-0 cursor-pointer rounded-md border border-slate-300 bg-surface p-0.5 disabled:cursor-default" />
            {colorNames[level]}
          </label>
          {level > 0
            ? <label className="flex w-32 shrink-0 items-center gap-2 text-sm">
              <span className="flex items-center gap-2"><span aria-hidden="true" className="shrink-0 text-slate-500">ab</span>
                <input type="number" aria-label={`${colorNames[level]} ab`} min={0} max={100} step="any" inputMode="decimal" required disabled={locked} value={draft[level - 1] ?? ''}
                  onChange={event => setDraft(current => current.map((value, index) => index === level - 1 ? event.target.value : value))} className={input} /></span>
            </label>
            : <span className="w-32 shrink-0 pl-1 text-sm text-slate-500">darunter</span>}
        </li>)}
      </ul>
      <ul aria-label="Vorschau der Stufen" className="flex flex-wrap gap-1.5">
        {levels.map(level => <li key={level} style={swatch(colors[level] ?? defaultScoreColors[level])} className="score-badge inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs ring-1">
          <span aria-hidden="true" className="score-dot size-2.5 rounded-full" />{colorNames[level]}: <span className="font-semibold tabular-nums">{levelRange(level, preview)}</span></li>)}
      </ul>
      {!parsed && draft.length > 0 && <p role="alert" className="text-sm text-red-800">Die Grenzen müssen aufsteigen, die erste über 0 und die letzte höchstens 100.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={locked || !parsed || !parsedColors || !changed} className={primary}>Farbcodierung speichern</button>
        <button type="button" disabled={locked} onClick={() => { setDraft(defaultScoreThresholds.map(String)); setColors([...defaultScoreColors]); }} className={secondary}>Standard (20/40/60/80, Rot bis Grün)</button>
        <NoteText note={note} />
      </div>
    </form>
  </section>;
}
