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
  const task = item.latestTask;
  const value = item.value;
  const status = value === null ? (task ? (pendingStates.includes(task.state) ? 'läuft' : stateText(task.state)) : 'nicht bewertet') : `${formatScore(value)}${item.stale ? ', veraltet' : ''}`;
  return <li>
    <details className="group">
      <summary aria-label={`${item.name}: ${status}. Details`} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 py-1 text-sm sm:min-h-8">
        <span className="min-w-0 truncate text-slate-700">{item.name}</span>
        <span className="shrink-0 font-semibold tabular-nums text-slate-900">{value === null ? <span className="font-normal text-slate-500">{status}</span> : <>{formatScore(value)}{item.stale && <span className="ml-1 text-xs font-normal text-amber-800">veraltet</span>}</>}</span>
      </summary>
      <div className="space-y-1 pb-2 text-sm text-slate-600">
        {value !== null && <p>{item.stale ? 'Älteres Ergebnis (Grundlage hat sich geändert)' : 'Aktuelles Ergebnis'} · berechnet <time dateTime={item.calculatedAt ?? undefined}>{item.calculatedAt ? new Date(item.calculatedAt).toLocaleString('de-DE') : ''}</time></p>}
        {item.model && <p>Modell: {item.model}{item.model.includes('luna') ? ' (Langtext-Pfad: nicht identisch kalibriert)' : ''}</p>}
        {item.tagsUnavailable && <p>Ohne neue Schlagwörter berechnet: Die Schlagwort-Erzeugung war nicht verfügbar.</p>}
        {(item.limited || item.condensed) && <p>{item.limited ? `Eingeschränkte Grundlage${item.condensed ? ' (verdichtet)' : ''}` : 'Verdichtete Grundlage'}: Nicht der ganze Text wurde direkt bewertet.</p>}
        {!item.active && <p>Bewertung ist {item.deleted ? 'gelöscht' : 'deaktiviert'}.</p>}
        {task && task.state !== 'succeeded' && <p>Letzter Versuch: {stateText(task.state)}{task.errorCode && ` – ${errorText(task.errorCode)}`}</p>}
        <p className="text-xs text-slate-500">Die Bewertung ist eine Einschätzung des Modells, keine unabhängige Faktenprüfung.</p>
      </div>
    </details>
  </li>;
}

export function ScoreResults({ articleId, online, token }: { articleId: string; online: boolean; token: number }) {
  const [items, setItems] = useState<ScoreResult[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<{ items: ScoreResult[] }>(`/api/v1/articles/${encodeURIComponent(articleId)}/scores`, { signal: controller.signal })
      .then(result => { setItems(result.items); setFailed(false); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [articleId, online, token]);
  // All active scores, plus inactive ones that still have a saved value.
  const visible = items?.filter(item => (item.active && !item.deleted) || item.value !== null) ?? null;
  return <section aria-labelledby={`scores-${articleId}`}>
    <h3 id={`scores-${articleId}`} className="mb-2 text-sm font-semibold text-slate-900">Bewertungen</h3>
    {!online ? <p className="text-sm text-slate-600">Bewertungen nur online verfügbar.</p> : failed ? <p role="status" className="text-sm text-red-800">Bewertungen konnten nicht geladen werden.</p> : !visible ? <p role="status" className="text-sm text-slate-600">Bewertungen werden geladen…</p> : visible.length === 0 ? <p className="text-sm text-slate-600">Keine Bewertungen eingerichtet.</p> :
      <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-surface px-3">{visible.map(item => <ScoreResultItem key={item.scoreTargetId} item={item} />)}</ul>}
  </section>;
}
