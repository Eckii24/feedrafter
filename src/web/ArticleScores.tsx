import { formatScore } from './formatScore';
import { stateText } from './labels';

type Definition = { id: string; name: string; active: boolean; deletedAt: string | null };
export type ListScoreResult = { scoreTargetId: string; value: number | null; stale: boolean | null; latestTask: { state: string } | null };

export function ArticleScores({ results, definitions, unavailable, online }: { results: ListScoreResult[] | null; definitions: Definition[]; unavailable: boolean; online: boolean }) {
  const active = definitions.filter(item => item.active && !item.deletedAt);
  if (!online || unavailable) return <small>Bewertungen nicht verfügbar</small>;
  if (!results) return <small>Bewertungen laden…</small>;
  if (!active.length) return <small>Keine aktiven Bewertungen</small>;
  return <span className="article-scores">{active.map(definition => {
    const result = results.find(item => item.scoreTargetId === definition.id);
    const taskState = result?.latestTask?.state;
    const value = result?.value == null ? (taskState && taskState !== 'succeeded' ? stateText(taskState) : '–') : `${formatScore(result.value)}${result.stale ? ' (veraltet)' : ''}`;
    return <small key={definition.id}>{definition.name}: {value}</small>;
  })}</span>;
}
