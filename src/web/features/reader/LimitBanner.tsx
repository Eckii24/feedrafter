import { useEffect, useState } from 'react';
import { isAbort, request } from '../../lib/api';
import type { UsageBucket } from '../../../shared/settings';
import { bucketTexts, type Budget } from '../settings/processing-logic';
import { canGrantToday, grantTodayExtra, todayExtraStep } from '../settings/today-extra';

type Usage = { today: string; items: { bucket: UsageBucket; dailyLimit: number | null; days: { dayUtc: string; requests: number }[] }[] };
type Reached = { bucket: UsageBucket; requests: number; limit: number; budget: Budget | undefined };

/**
 * Above the list: a warning for every bucket whose daily limit is used up today, with "+25 für heute freischalten" where
 * that helps. Read again whenever `version` changes (activity updates) and after a grant.
 */
export function LimitBanner({ online, version }: { online: boolean; version: unknown }) {
  const [reached, setReached] = useState<Reached[]>([]);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState<UsageBucket | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    Promise.all([
      request<Usage>('/api/v1/usage?days=1', { signal: controller.signal }),
      request<{ items: Budget[] }>('/api/v1/settings/budgets', { signal: controller.signal }),
    ]).then(([usage, budgets]) => {
      setReached(usage.items.flatMap(item => {
        const requests = item.days.find(day => day.dayUtc === usage.today)?.requests ?? 0;
        return item.dailyLimit !== null && requests >= item.dailyLimit
          ? [{ bucket: item.bucket, requests, limit: item.dailyLimit, budget: budgets.items.find(budget => budget.bucket === item.bucket) }] : [];
      }));
    }).catch(e => { if (!isAbort(e)) setReached([]); });
    return () => controller.abort();
  }, [online, version, reload]);

  async function grant(bucket: UsageBucket) {
    setBusy(bucket); setError('');
    try { await grantTodayExtra(bucket); setReload(n => n + 1); }
    catch { setError('Nicht freigeschaltet. Bitte erneut versuchen.'); }
    finally { setBusy(null); }
  }

  if (!reached.length) return null;
  return <div role="status" className="space-y-2 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200">
    {reached.map(item => <div key={item.bucket} className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="min-w-0 flex-1">
        <span className="font-semibold">Tageslimit „{bucketTexts[item.bucket].name}“ erreicht</span> ({item.requests} von {item.limit} Anfragen).
        {' '}Diese Arbeit pausiert bis Mitternacht UTC (01:00 Uhr MEZ).
      </p>
      {item.budget && canGrantToday(item.budget) && <button type="button" disabled={!online || busy !== null} onClick={() => void grant(item.bucket)}
        className="min-h-11 shrink-0 rounded-lg bg-amber-600 px-3 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50 sm:min-h-9">
        +{todayExtraStep} Anfragen für heute freischalten
      </button>}
    </div>)}
    {error && <p role="alert" className="text-red-800">{error}</p>}
  </div>;
}
