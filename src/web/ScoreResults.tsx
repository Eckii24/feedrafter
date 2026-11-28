import { useEffect, useState } from 'react';
import { request } from './api';
import { formatScore } from './formatScore';

type ScoreResult = {
  scoreTargetId: string; name: string; active: boolean; deleted: boolean;
  value: number | null; calculatedAt: string | null; contentRevision: number | null; assignmentRevision: number | null;
  stale: boolean | null; condensed: boolean | null; limited: boolean | null;
  latestTask: { generation: number; state: string; errorCode: string | null } | null;
};

function ScoreResultItem({ item }: { item: ScoreResult }) {
  const [open, setOpen] = useState(false);
  const label = item.value === null ? `No result${item.latestTask ? `, ${item.latestTask.state}` : ''}` : `${formatScore(item.value)}${item.stale ? ', stale' : ''}`;
  return <li><details onToggle={event => setOpen(event.currentTarget.open)}><summary role="button" aria-expanded={open} aria-label={`${item.name} score details: ${label}`}>
    <span className="score-summary"><span className="score-name">{item.name}</span><span className="score-value">{item.value === null ? <>No result{item.latestTask ? ` · ${item.latestTask.state}` : ''}</> : <>{formatScore(item.value)}{item.stale && <small>stale</small>}</>}</span></span>
  </summary>
    {item.value !== null && <p>{item.stale ? 'Previous result (stale)' : 'Current result'}: {formatScore(item.value)}</p>}
    <p>Definition: {item.deleted ? 'Deleted' : item.active ? 'Active' : 'Inactive'}</p>
    {item.value !== null && <p>Content revision: {item.contentRevision} · Assignment revision: {item.assignmentRevision} · Calculated: <time dateTime={item.calculatedAt ?? undefined}>{item.calculatedAt}</time></p>}
    {item.condensed && <p>Condensed</p>}{item.limited && <p>Limited</p>}
    {item.latestTask && <p>Latest processing: generation {item.latestTask.generation} · State: {item.latestTask.state} · Error code: {item.latestTask.errorCode ?? 'None'}</p>}
  </details></li>;
}

export function ScoreResults({ articleId, online, refresh }: { articleId: string; online: boolean; refresh: number }) {
  const [items, setItems] = useState<ScoreResult[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!online) return;
    let active = true;
    setItems(null); setFailed(false);
    request<{ items: ScoreResult[] }>(`/api/v1/articles/${encodeURIComponent(articleId)}/scores`)
      .then(result => { if (active) setItems(result.items); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [articleId, online, refresh]);
  return <section aria-label="Score results"><h3>Score results</h3>
    {!online ? <p>Score results available online only.</p> : failed ? <p role="status">Could not load score results.</p> : !items ? <p role="status">Loading score results…</p> : items.length === 0 ? <p>No score definitions.</p> :
      <ul className="score-grid">{items.map(item => <ScoreResultItem key={item.scoreTargetId} item={item} />)}</ul>}
  </section>;
}
