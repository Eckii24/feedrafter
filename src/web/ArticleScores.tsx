import { formatScore } from './formatScore';

type Definition = { id: string; name: string; active: boolean; deletedAt: string | null };
export type ListScoreResult = { scoreTargetId: string; value: number | null; stale: boolean | null; latestTask: { state: string } | null };

export function ArticleScores({ results, definitions, unavailable, online }: { results: ListScoreResult[] | null; definitions: Definition[]; unavailable: boolean; online: boolean }) {
  const active = definitions.filter(item => item.active && !item.deletedAt);
  if (!online || unavailable) return <small>Scores unavailable</small>;
  if (!results) return <small>Loading scores…</small>;
  if (!active.length) return <small>No active scores</small>;
  return <span className="article-scores">{active.map(definition => {
    const result = results.find(item => item.scoreTargetId === definition.id);
    const taskState = result?.latestTask?.state;
    const value = result?.value == null ? (taskState && taskState !== 'succeeded' ? taskState.replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase()) : 'Not scored') : `${formatScore(result.value)}${result.stale ? ' (stale)' : ''}`;
    return <small key={definition.id}>{definition.name}: {value}</small>;
  })}</span>;
}
