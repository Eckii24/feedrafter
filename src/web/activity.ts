export type Tone = 'ok' | 'idle' | 'warn' | 'error';

/** Only the fields the header summary reads; keeps this module free of DOM and React types. */
export type ActivityLike = { worker: { state: 'online' | 'offline' | 'unknown' }; counts: { running: number; queued: number; waiting: number; paused: number } };

/** Header summary: worker state first, then active and waiting work. */
export function activitySummary(activity: ActivityLike | null, failed: boolean, online: boolean, live: 'connecting' | 'open' | 'closed'): { tone: Tone; label: string } {
  if (!online) return { tone: 'error', label: 'Offline' };
  if (!activity) return failed ? { tone: 'warn', label: 'Status nicht verfügbar' } : { tone: 'idle', label: 'Status wird geladen…' };
  if (activity.worker.state === 'offline') return { tone: 'error', label: 'Worker offline' };
  if (activity.worker.state === 'unknown') return { tone: 'warn', label: 'Worker-Status unbekannt' };
  const { running, queued, waiting, paused } = activity.counts;
  const parts = [];
  if (running) parts.push(`${running} aktiv`);
  if (queued + waiting) parts.push(`${queued + waiting} wartend`);
  if (paused) parts.push(`${paused} pausiert`);
  const label = parts.length ? parts.join(' · ') : 'Leerlauf';
  const tone: Tone = paused ? 'warn' : running || queued + waiting ? 'ok' : 'idle';
  return { tone, label: live === 'open' ? label : `${label} · ohne Live-Updates` };
}
