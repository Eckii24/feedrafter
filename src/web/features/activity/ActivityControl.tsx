import { useEffect, useRef, useState } from 'react';
import type { Tone } from './activity';
import { isAbort, request, type Activity, type ActivityItem } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { errorText, runPhaseText, runStatusText, stateText, stepText } from '../../lib/labels';

/** Polls the worker state every 15 s and whenever `pulse` changes (live events). */
export function useActivity(online: boolean, pulse: number) {
  const [activity, setActivity] = useState<Activity | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!online) return;
    const timer = window.setInterval(() => setTick(n => n + 1), 15000);
    return () => window.clearInterval(timer);
  }, [online]);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<Activity>('/api/v1/activity', { signal: controller.signal })
      .then(value => { setActivity(value); setFailed(false); })
      .catch(e => { if (!isAbort(e)) setFailed(true); });
    return () => controller.abort();
  }, [online, pulse, tick]);
  return { activity, failed };
}

const dot: Record<Tone, string> = { ok: 'bg-emerald-400', idle: 'bg-slate-400', warn: 'bg-amber-400', error: 'bg-red-500' };

export function ActivityButton({ summary, open, onToggle }: { summary: { tone: Tone; label: string }; open: boolean; onToggle(): void }) {
  return <button id="nav-activity" type="button" aria-expanded={open} aria-controls="activity-panel" onClick={onToggle}
    className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-3 text-sm text-white hover:bg-white/10 sm:px-2">
    <span aria-hidden="true" className={`mx-[0.3125rem] size-2.5 shrink-0 rounded-full ${dot[summary.tone]}`} />
    <span className="truncate"><span className="sm:sr-only">Aktivität: </span>{summary.label}</span>
  </button>;
}

type PanelProps = { activity: Activity | null; failed: boolean; onClose(): void };

/** Activity panel: worker, latest import, counts and the individual steps (running first, then recent failures). */
export function ActivityPanel({ activity, failed, onClose }: PanelProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [onClose]);
  const run = activity?.import;
  return <section id="activity-panel" role="dialog" aria-modal="false" aria-labelledby="activity-heading"
    className="absolute inset-x-2 top-full z-40 mt-2 max-h-[75vh] overflow-y-auto rounded-xl border border-slate-200 bg-surface p-4 text-slate-900 shadow-xl sm:inset-x-auto sm:right-6 sm:w-[30rem]">
    <div className="flex items-start justify-between gap-3">
      <h2 id="activity-heading" tabIndex={-1} className="text-base font-semibold focus:outline-none">Aktivität</h2>
      <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-3 text-sm text-brand-800 hover:bg-brand-50">Schließen</button>
    </div>
    {!activity ? <p role="status" className="mt-3 text-sm text-slate-600">{failed ? 'Aktivität konnte nicht geladen werden.' : 'Lädt…'}</p> : <>
      <div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
        <p className={`font-medium ${activity.worker.state === 'offline' ? 'text-red-700' : activity.worker.state === 'online' ? 'text-emerald-800' : 'text-amber-800'}`}>
          {activity.worker.state === 'online' ? 'Worker läuft' : activity.worker.state === 'offline' ? 'Worker offline' : 'Worker-Status unbekannt'}
        </p>
        <p className="mt-1 text-slate-600">
          {activity.worker.lastSeenAt ? `Zuletzt gesehen ${relativeTime(activity.worker.lastSeenAt)}.` : 'Noch kein Herzschlag empfangen.'}
          {activity.worker.state === 'offline' && ' Verarbeitung und Importe laufen erst wieder, wenn der Worker läuft.'}
          {activity.worker.processing === 'disabled' && ' KI-Verarbeitung ist ausgeschaltet.'}
          {activity.worker.processing === 'refused' && ' Der Worker hat die KI-Verarbeitung verweigert.'}
        </p>
      </div>
      <div className="mt-3 text-sm">
        <h3 className="font-semibold">Import</h3>
        {run ? <p className="mt-1 text-slate-700">
          {runStatusText[run.status] ?? run.status} · {runPhaseText[run.phase] ?? run.phase} · abgerufen {run.fetchedCount}, bestätigt {run.confirmedCount}, ausstehend {run.pendingCount}
          {run.errorCode && <span className="block text-red-700">{errorText(run.errorCode, true)}</span>}
        </p> : <p className="mt-1 text-slate-600">Noch kein Import.</p>}
      </div>
      <dl className="mt-3 grid grid-cols-4 gap-2 text-center text-xs">
        {([['aktiv', activity.counts.running], ['wartend', activity.counts.queued + activity.counts.waiting], ['pausiert', activity.counts.paused], ['Fehler 24 h', activity.counts.failedRecent]] as const).map(([label, value]) =>
          <div key={label} className="rounded-lg border border-slate-200 p-2"><dt className="text-slate-600">{label}</dt><dd className="text-lg font-semibold tabular-nums">{value}</dd></div>)}
      </dl>
      {(activity.failures?.length ?? 0) > 0 && <FailureList failures={activity.failures!} />}
      <h3 className="mt-4 text-sm font-semibold">Schritte</h3>
      {activity.items.length === 0 ? <p className="mt-1 text-sm text-slate-600">Gerade nichts zu tun.</p> :
        <ul className="mt-2 divide-y divide-slate-100 text-sm">{activity.items.map(item => <li key={item.taskId} className="py-2">
          <p className="break-words font-medium">{item.articleTitle || 'Ohne Titel'}</p>
          <p className="text-slate-600">{stepText(item.action, item.scoreName)} · {stateText(item.state)} · {relativeTime(item.updatedAt)}</p>
          {item.errorCode && <p className="text-red-700">{errorText(item.errorCode, true)}</p>}
        </li>)}</ul>}
    </>}
  </section>;
}

/**
 * Failures of the last 24 hours, collapsible: grouped by cause (step and error) with their count, each group opening to
 * the articles concerned, newest first. The raw error code stays visible for diagnosis.
 */
function FailureList({ failures }: { failures: ActivityItem[] }) {
  const groups = new Map<string, ActivityItem[]>();
  for (const failure of failures) {
    const key = `${failure.action}|${failure.errorCode ?? ''}`;
    groups.set(key, [...groups.get(key) ?? [], failure]);
  }
  return <details className="group mt-4 rounded-lg border border-red-200 bg-red-50/60 text-sm">
    <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 font-semibold text-red-900">
      <span aria-hidden="true" className="transition-transform group-open:rotate-90">›</span>Fehler der letzten 24 Stunden ({failures.length}{failures.length >= 200 ? '+' : ''})
    </summary>
    <ul className="space-y-1 px-3 pb-3">
      {[...groups.values()].sort((a, b) => b.length - a.length).map(items => {
        const first = items[0]!;
        return <li key={`${first.action}|${first.errorCode}`}>
          <details className="group/item rounded-md bg-surface ring-1 ring-red-100">
            <summary className="flex min-h-11 cursor-pointer items-start gap-2 px-2 py-1.5">
              <span className="min-w-0 flex-1">
                <span className="font-medium text-slate-900">{stepText(first.action, null)}: {items.length}×</span>
                <span className="block text-red-800">{errorText(first.errorCode)}</span>
                {first.errorCode && <code className="text-xs text-slate-500">{first.errorCode}</code>}
              </span>
            </summary>
            <ul className="divide-y divide-slate-100 border-t border-slate-100 px-2">
              {items.map(item => <li key={item.taskId} className="py-1.5">
                <p className="break-words text-slate-800">{item.articleTitle || 'Ohne Titel'}</p>
                <p className="text-xs text-slate-500">{stepText(item.action, item.scoreName)} · {relativeTime(item.updatedAt)}</p>
              </li>)}
            </ul>
          </details>
        </li>;
      })}
    </ul>
  </details>;
}
