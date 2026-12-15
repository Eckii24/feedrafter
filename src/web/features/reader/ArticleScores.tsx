import { useEffect, useState } from 'react';
import type { ScoreInputSnapshot } from '../../../shared/score-input-snapshot';
import { request } from '../../lib/api';
import { formatScore } from './formatScore';
import type { ScoreThresholds } from '../../../shared/grouping';
import { stateText } from '../../lib/labels';
import { badgeTone, dotTone } from './score-colors';
import { compositeBreakdown, type ScoreDefinitionView, type ListScoreResult } from './composite-breakdown';
export { compositeBreakdown, type ListScoreResult } from './composite-breakdown';

type Definition = ScoreDefinitionView;


const pendingStates = ['queued', 'running', 'retry_wait', 'waiting_dependency'];
const badge = 'inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-xs ring-1';

/** Colour of one score of a row: its value's level (see score-colors.ts), else the state of its latest task. */
function describe(definition: Definition, scores: ListScoreResult[], thresholds: ScoreThresholds) {
  const result = scores.find(item => item.scoreTargetId === definition.id);
  const state = result?.latestTask?.state;
  const value = result?.value;
  const stale = value != null && !!result?.stale;
  if (value != null) return { badge: badgeTone(value, thresholds, definition.lowerIsBetter), dot: dotTone(value, thresholds, definition.lowerIsBetter), text: `${result?.provisional ? '~' : ''}${formatScore(value)}${stale ? ' (veraltet)' : ''}`, stale };
  if (state && pendingStates.includes(state)) return { badge: 'bg-sky-50 text-sky-800 ring-sky-200', dot: 'animate-pulse bg-sky-400', text: 'läuft', stale };
  if (state === 'failed') return { badge: 'bg-slate-50 text-red-800 ring-red-300', dot: 'ring-2 ring-inset ring-red-500', text: 'fehlgeschlagen', stale };
  return { badge: 'bg-slate-50 text-slate-500 ring-slate-200', dot: 'ring-1 ring-inset ring-slate-400', text: state ? stateText(state) : '–', stale };
}

/**
 * Score badges for a list row: colour by the value's level (five levels from the settings, per score invertible);
 * stale values dashed; pending and failed states named.
 * `dots` is the compact form for narrow screens: one coloured dot per score, in the order of the definitions,
 * with name and value as text for assistive technology and as tooltip.
 */
export function ArticleScores({ scores, definitions, all = definitions, thresholds, unavailable, dots = false }: { scores: ListScoreResult[] | undefined; definitions: Definition[];
  /** Every active score, for the breakdown of the total; defaults to `definitions`. */
  all?: Definition[]; thresholds: ScoreThresholds; unavailable: boolean; dots?: boolean }) {
  /** The total is Σ; its tooltip names the parts. */
  const label = (definition: Definition) => definition.kind === 'composite' ? 'Σ' : `${definition.name}:`;
  const tooltip = (definition: Definition, text: string) => {
    if (definition.kind !== 'composite' || !scores) return `${definition.name}: ${text}`;
    const breakdown = compositeBreakdown(all, scores);
    const provisional = scores.find(item => item.scoreTargetId === definition.id)?.provisional;
    return [`${definition.name}: ${text}${provisional ? ' (vorläufig, Bewertungen laufen noch)' : ''}`, ...(breakdown?.lines ?? [])].join('\n');
  };
  if (unavailable) return <span className={dots ? 'sr-only' : 'text-xs text-slate-500'}>Bewertungen nicht verfügbar</span>;
  if (!scores) return <span className={dots ? 'sr-only' : 'text-xs text-slate-500'}>Bewertungen laden…</span>;
  if (dots) return <span className="inline-flex items-center gap-1 align-middle">{definitions.map(definition => {
    const { dot, text, stale } = describe(definition, scores, thresholds);
    return <span key={definition.id} title={tooltip(definition, text)} className={`${definition.kind === 'composite' ? 'size-3 ring-1 ring-slate-700/40' : 'size-2.5'} shrink-0 rounded-full ${dot} ${stale ? 'opacity-45' : ''}`}>
      <span className="sr-only">{definition.name}: {text}</span>
    </span>;
  })}</span>;
  return <span className="flex flex-wrap gap-1.5">{definitions.map(definition => {
    const { badge: tone, text, stale } = describe(definition, scores, thresholds);
    return <span key={definition.id} title={tooltip(definition, text)} className={`${badge} ${tone} ${stale ? 'border border-dashed' : ''} ${definition.kind === 'composite' ? 'font-semibold' : ''}`}>
      {definition.kind === 'composite' ? <><span aria-hidden="true">Σ</span><span className="sr-only">{definition.name}:</span></> : <span className="truncate">{label(definition)}</span>}{' '}<span className="font-semibold tabular-nums">{text}</span>
    </span>;
  })}</span>;
}

type DetailedScore = ListScoreResult & { name: string; model: string | null; kind?: 'model' | 'composite'; inputSnapshot?: ScoreInputSnapshot | null };
const preferenceNumber = new Intl.NumberFormat('de-DE', { maximumSignificantDigits: 3, signDisplay: 'exceptZero' });
function preferenceText(weight: NonNullable<ScoreInputSnapshot['categoryWeight']> | null) {
  return weight === null ? 'nicht verfügbar' : `${preferenceNumber.format(weight.preference)} (${weight.signals} ${weight.signals === 1 ? 'Signal' : 'Signale'})`;
}

/** Mounted only when the reader opens the explanation; the list request stays unchanged. */
export function ArticleScoreExplanations({ articleId, online, token, definitions = [] }: { articleId: string; online: boolean; token: number;
  /** Active scores with weight and direction, for the breakdown of the total. */
  definitions?: Definition[] }) {
  const [scores, setScores] = useState<DetailedScore[] | null>();
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<{ items: DetailedScore[] }>(`/api/v1/articles/${encodeURIComponent(articleId)}/scores`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setScores(result.items.filter(score => score.value !== null)); })
      .catch(() => { if (!controller.signal.aborted) setScores(null); });
    return () => controller.abort();
  }, [articleId, online, token]);

  const status = !online ? 'Offline: Bewertungsgrundlagen nicht verfügbar.' : scores === undefined ? 'Bewertungsgrundlagen werden geladen…' : scores === null ? 'Bewertungsgrundlagen nicht verfügbar.' : !scores.length ? 'Noch keine gespeicherten Bewertungen.' : null;
  if (status) return <p role="status" className="pb-2 pl-6.5 text-sm text-slate-600">{status}</p>;
  return <div className="space-y-2 pb-2 pl-6.5 text-sm text-slate-700">
    <p>Das KI-Modell bewertet nach den damaligen Kriterien und den übermittelten Daten. Die Präferenzen sind Hinweise, keine Rechenformel für den Wert.</p>
    <ul className="space-y-2">{scores?.map(score => <li key={score.scoreTargetId}>
      <h3 className="font-semibold text-slate-900">{score.name}: {score.provisional ? '~' : ''}{formatScore(score.value!)}{score.stale && ' (veraltet)'}{score.provisional && ' (vorläufig)'}</h3>
      {score.kind === 'composite' ? <CompositeDetails breakdown={compositeBreakdown(definitions, scores ?? [])} />
        : score.inputSnapshot ? <ScoreInputDetails input={score.inputSnapshot} model={score.model} /> : <p>Für diese Bewertung wurden keine Eingaben gespeichert.</p>}
    </li>)}</ul>
  </div>;
}

/** The total: weighted mean of the scores, lower-is-better ones turned (100 − value). */
function CompositeDetails({ breakdown }: { breakdown: ReturnType<typeof compositeBreakdown> }) {
  if (!breakdown) return <p>Keine gewichteten Bewertungen vorhanden.</p>;
  return <>
    <p>Gewichteter Mittelwert der Bewertungen:</p>
    <ul className="list-disc pl-5">{breakdown.lines.map(line => <li key={line} className="break-words">{line}</li>)}</ul>
  </>;
}

function ScoreInputDetails({ input, model }: { input: ScoreInputSnapshot; model: string | null }) {
  const metadata = [input.titleIncluded && 'Titel', input.contentIncluded && 'vollständiger vorbereiteter Text'].filter(Boolean).join(', ');
  const hasPreferences = input.categoryWeight !== undefined || input.sourceWeight !== undefined || input.tagWeights !== undefined;
  return <>
    <p className="break-words">{input.mode === 'classifier' ? 'Direkte Bewertung' : 'Bewertung mit dem Langtextmodell'}{model && ` · ${model}`}</p>
    <p>Titel und Text: {metadata || 'nicht übermittelt'}</p>
    {input.category !== undefined && <p className="break-words">Kategorie: {input.category ?? 'nicht verfügbar'}</p>}
    {hasPreferences && <p>Präferenzskala: −1 bis +1, 0 bedeutet durchschnittlich oder keine Signale.</p>}
    {input.categoryWeight !== undefined && <p>Kategorie-Präferenz: {preferenceText(input.categoryWeight)}</p>}
    {input.sourceWeight !== undefined && <p>Quellen-Präferenz: {preferenceText(input.sourceWeight)}</p>}
    {input.tagWeights && <div>
      <p>Schlagwort-Präferenzen: {input.tagWeights.total === 0 ? 'keine' : input.tagWeights.total > input.tagWeights.items.length ? `${input.tagWeights.items.length} von ${input.tagWeights.total} angezeigt` : input.tagWeights.total}</p>
      {input.tagWeights.items.length > 0 && <ul className="list-disc pl-5">{input.tagWeights.items.map((tag, index) => <li className="break-words" key={index}>{tag.tag}: {preferenceText(tag)}</li>)}</ul>}
    </div>}
  </>;
}
