import { useEffect, useState } from 'react';
import { request } from './api';
import { formatScore } from './formatScore';
import { errorText, stateText } from './labels';

type ScoreResult = {
  scoreTargetId: string; name: string; active: boolean; deleted: boolean;
  value: number | null; calculatedAt: string | null; contentRevision: number | null; assignmentRevision: number | null;
  stale: boolean | null; condensed: boolean | null; limited: boolean | null; model?: string | null; tagsUnavailable?: boolean | null;
  latestTask: { generation: number; state: string; errorCode: string | null } | null;
};

const pendingStates = ['queued', 'running', 'retry_wait', 'waiting_dependency'];
function ScoreResultItem({ item }: { item: ScoreResult }) {
  const [open, setOpen] = useState(false);
  const task = item.latestTask;
  const status = item.value === null ? (task ? (pendingStates.includes(task.state) ? 'läuft' : stateText(task.state)) : 'nicht bewertet') : `${formatScore(item.value)}${item.stale ? ', veraltet' : ''}`;
  return <li><details onToggle={event => setOpen(event.currentTarget.open)}><summary role="button" aria-expanded={open} aria-label={`${item.name}: ${status}. Details`}>
    <span className="score-summary"><span className="score-name">{item.name}</span><span className="score-value">{item.value === null ? <small>{status}</small> : <>{formatScore(item.value)}{item.stale && <small>veraltet</small>}</>}</span></span>
  </summary>
    {item.value !== null && <p>{item.stale ? 'Älteres Ergebnis (Grundlage hat sich geändert)' : 'Aktuelles Ergebnis'} · berechnet <time dateTime={item.calculatedAt ?? undefined}>{item.calculatedAt ? new Date(item.calculatedAt).toLocaleString() : ''}</time></p>}
    {item.model && <p>Modell: {item.model}{item.model.includes('luna') ? ' (Langtext-Pfad: nicht identisch kalibriert)' : ''}</p>}
    {item.tagsUnavailable && <p>Ohne neue Schlagwörter berechnet: Die Schlagwort-Erzeugung war nicht verfügbar.</p>}
    {(item.limited || item.condensed) && <p>{item.limited ? `Eingeschränkte Grundlage${item.condensed ? ' (verdichtet)' : ''}` : 'Verdichtete Grundlage'}: Nicht der ganze Text wurde direkt bewertet.</p>}
    {!item.active && <p>Bewertung ist {item.deleted ? 'gelöscht' : 'deaktiviert'}.</p>}
    {task && task.state !== 'succeeded' && <p>Letzter Versuch: {stateText(task.state)}{task.errorCode && ` – ${errorText(task.errorCode)}`}</p>}
    <p className="muted">Die Bewertung ist eine Einschätzung des Modells, keine unabhängige Faktenprüfung.</p>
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
  // All active scores, plus inactive ones that still have a saved value.
  const visible = items?.filter(item => (item.active && !item.deleted) || item.value !== null) ?? null;
  return <section aria-label="Bewertungen"><h3>Bewertungen</h3>
    {!online ? <p>Bewertungen nur online verfügbar.</p> : failed ? <p role="status">Bewertungen konnten nicht geladen werden.</p> : !visible ? <p role="status">Bewertungen werden geladen…</p> : visible.length === 0 ? <p>Keine Bewertungen eingerichtet.</p> :
      <ul className="score-grid">{visible.map(item => <ScoreResultItem key={item.scoreTargetId} item={item} />)}</ul>}
  </section>;
}
