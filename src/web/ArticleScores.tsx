import { formatScore } from './formatScore';
import { stateText } from './labels';

type Definition = { id: string; name: string };
export type ListScoreResult = { scoreTargetId: string; value: number | null; stale: boolean | null; latestTask: { state: string } | null };

const pendingStates = ['queued', 'running', 'retry_wait', 'waiting_dependency'];
const badge = 'inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-xs ring-1';

type Level = 'high' | 'mid' | 'low' | 'pending' | 'failed' | 'none';
const badgeTone: Record<Level, string> = {
  high: 'bg-emerald-50 text-emerald-800 ring-emerald-200', mid: 'bg-amber-50 text-amber-900 ring-amber-200', low: 'bg-slate-100 text-slate-700 ring-slate-200',
  pending: 'bg-sky-50 text-sky-800 ring-sky-200', failed: 'bg-red-50 text-red-800 ring-red-200', none: 'bg-slate-50 text-slate-500 ring-slate-200',
};
const dotTone: Record<Level, string> = {
  high: 'bg-emerald-500', mid: 'bg-amber-400', low: 'bg-slate-400',
  pending: 'animate-pulse bg-sky-400', failed: 'bg-red-500', none: 'ring-1 ring-inset ring-slate-400',
};

/** One score of a row: colour level by value (≥ 70, ≥ 40, below), else the state of its latest task. */
function describe(definition: Definition, scores: ListScoreResult[]) {
  const result = scores.find(item => item.scoreTargetId === definition.id);
  const state = result?.latestTask?.state;
  const value = result?.value;
  const stale = value != null && !!result?.stale;
  if (value != null) return { level: (value >= 70 ? 'high' : value >= 40 ? 'mid' : 'low') as Level, text: `${formatScore(value)}${stale ? ' (veraltet)' : ''}`, stale };
  if (state && pendingStates.includes(state)) return { level: 'pending' as Level, text: 'läuft', stale };
  if (state === 'failed') return { level: 'failed' as Level, text: 'fehlgeschlagen', stale };
  return { level: 'none' as Level, text: state ? stateText(state) : '–', stale };
}

/**
 * Score badges for a list row: colour by value; stale values dashed; pending and failed states named.
 * `dots` is the compact form for narrow screens: one coloured dot per score, in the order of the definitions,
 * with name and value as text for assistive technology and as tooltip.
 */
export function ArticleScores({ scores, definitions, unavailable, dots = false }: { scores: ListScoreResult[] | undefined; definitions: Definition[]; unavailable: boolean; dots?: boolean }) {
  if (unavailable) return <span className={dots ? 'sr-only' : 'text-xs text-slate-500'}>Bewertungen nicht verfügbar</span>;
  if (!scores) return <span className={dots ? 'sr-only' : 'text-xs text-slate-500'}>Bewertungen laden…</span>;
  if (dots) return <span className="inline-flex items-center gap-1 align-middle">{definitions.map(definition => {
    const { level, text, stale } = describe(definition, scores);
    return <span key={definition.id} title={`${definition.name}: ${text}`} className={`size-2.5 shrink-0 rounded-full ${dotTone[level]} ${stale ? 'opacity-45' : ''}`}>
      <span className="sr-only">{definition.name}: {text}</span>
    </span>;
  })}</span>;
  return <span className="flex flex-wrap gap-1.5">{definitions.map(definition => {
    const { level, text, stale } = describe(definition, scores);
    return <span key={definition.id} className={`${badge} ${badgeTone[level]} ${stale ? 'border border-dashed' : ''}`}><span className="truncate">{definition.name}:</span>{' '}<span className="font-semibold tabular-nums">{text}</span></span>;
  })}</span>;
}
