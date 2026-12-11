import { formatScore } from './formatScore';
import type { ScoreThresholds } from '../../../shared/grouping';
import { stateText } from '../../lib/labels';
import { badgeTone, dotTone } from './score-colors';

type Definition = { id: string; name: string; invertColors?: boolean };
export type ListScoreResult = { scoreTargetId: string; value: number | null; stale: boolean | null; latestTask: { state: string } | null };

const pendingStates = ['queued', 'running', 'retry_wait', 'waiting_dependency'];
const badge = 'inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-xs ring-1';

/** Colour of one score of a row: its value's level (see score-colors.ts), else the state of its latest task. */
function describe(definition: Definition, scores: ListScoreResult[], thresholds: ScoreThresholds) {
  const result = scores.find(item => item.scoreTargetId === definition.id);
  const state = result?.latestTask?.state;
  const value = result?.value;
  const stale = value != null && !!result?.stale;
  if (value != null) return { badge: badgeTone(value, thresholds, definition.invertColors), dot: dotTone(value, thresholds, definition.invertColors), text: `${formatScore(value)}${stale ? ' (veraltet)' : ''}`, stale };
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
export function ArticleScores({ scores, definitions, thresholds, unavailable, dots = false }: { scores: ListScoreResult[] | undefined; definitions: Definition[]; thresholds: ScoreThresholds; unavailable: boolean; dots?: boolean }) {
  if (unavailable) return <span className={dots ? 'sr-only' : 'text-xs text-slate-500'}>Bewertungen nicht verfügbar</span>;
  if (!scores) return <span className={dots ? 'sr-only' : 'text-xs text-slate-500'}>Bewertungen laden…</span>;
  if (dots) return <span className="inline-flex items-center gap-1 align-middle">{definitions.map(definition => {
    const { dot, text, stale } = describe(definition, scores, thresholds);
    return <span key={definition.id} title={`${definition.name}: ${text}`} className={`size-2.5 shrink-0 rounded-full ${dot} ${stale ? 'opacity-45' : ''}`}>
      <span className="sr-only">{definition.name}: {text}</span>
    </span>;
  })}</span>;
  return <span className="flex flex-wrap gap-1.5">{definitions.map(definition => {
    const { badge: tone, text, stale } = describe(definition, scores, thresholds);
    return <span key={definition.id} className={`${badge} ${tone} ${stale ? 'border border-dashed' : ''}`}><span className="truncate">{definition.name}:</span>{' '}<span className="font-semibold tabular-nums">{text}</span></span>;
  })}</span>;
}
