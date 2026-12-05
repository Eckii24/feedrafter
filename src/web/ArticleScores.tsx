import { formatScore } from './formatScore';
import { stateText } from './labels';

type Definition = { id: string; name: string };
export type ListScoreResult = { scoreTargetId: string; value: number | null; stale: boolean | null; latestTask: { state: string } | null };

const pendingStates = ['queued', 'running', 'retry_wait', 'waiting_dependency'];
const badge = 'inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-xs ring-1';

/** Score badges for a list row: colour by value; stale values dashed; pending and failed states named. */
export function ArticleScores({ scores, definitions, unavailable }: { scores: ListScoreResult[] | undefined; definitions: Definition[]; unavailable: boolean }) {
  if (unavailable) return <span className="text-xs text-slate-500">Bewertungen nicht verfügbar</span>;
  if (!scores) return <span className="text-xs text-slate-500">Bewertungen laden…</span>;
  return <span className="flex flex-wrap gap-1.5">{definitions.map(definition => {
    const result = scores.find(item => item.scoreTargetId === definition.id);
    const state = result?.latestTask?.state;
    const value = result?.value;
    let tone = 'bg-slate-50 text-slate-500 ring-slate-200';
    let text = '–';
    if (value != null) {
      tone = value >= 70 ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : value >= 40 ? 'bg-amber-50 text-amber-900 ring-amber-200' : 'bg-slate-100 text-slate-700 ring-slate-200';
      text = `${formatScore(value)}${result?.stale ? ' (veraltet)' : ''}`;
    } else if (state && pendingStates.includes(state)) {
      tone = 'bg-sky-50 text-sky-800 ring-sky-200'; text = 'läuft';
    } else if (state === 'failed') {
      tone = 'bg-red-50 text-red-800 ring-red-200'; text = 'fehlgeschlagen';
    } else if (state) {
      text = stateText(state);
    }
    return <span key={definition.id} className={`${badge} ${tone} ${result?.stale ? 'border border-dashed' : ''}`}><span className="truncate">{definition.name}:</span>{' '}<span className="font-semibold tabular-nums">{text}</span></span>;
  })}</span>;
}
