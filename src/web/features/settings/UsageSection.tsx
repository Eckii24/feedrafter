import { useEffect, useState } from 'react';
import { request } from '../../lib/api';
import { bucketTexts, dayLabel, type Usage } from './processing-logic';
import { secondary } from './settings-ui';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
const count = (value: number) => value.toLocaleString('de-DE');
const cell = 'wrap-anywhere px-1.5 py-2 text-right align-top tabular-nums';

/**
 * Read-only request counts of today and the last days, one column per bucket, today against its limit.
 * Reloads when `revision` changes (a limit was saved) and on request; counts are admitted requests, not costs.
 */
export function UsageSection({ online, revision }: { online: boolean; revision: number }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!online) return;
    let active = true;
    setLoading(true);
    request<Usage>('/api/v1/usage?days=7')
      .then(value => { if (active) { setUsage(value); setError(''); } })
      .catch(e => { if (active) setError(message(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [online, revision, reload]);

  return <section aria-labelledby="usage-heading" className="space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1 basis-64 space-y-2">
        <h2 id="usage-heading" className="text-lg font-semibold text-slate-900">Verbrauch</h2>
        <p className="text-sm text-slate-600">Anfragen pro UTC-Tag. Heute steht neben dem Tageslimit. Gezählt werden gestartete Anfragen, auch wiederholte und fehlgeschlagene. Das sind Aufrufzahlen, keine Kosten.</p>
      </div>
      <button type="button" disabled={!online || loading} onClick={() => setReload(r => r + 1)} className={secondary}>Aktualisieren</button>
    </div>
    {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>
      {online && <button type="button" onClick={() => setReload(r => r + 1)} className={secondary}>Erneut laden</button>}</div>}
    {online && loading && !usage && <p role="status" className="text-sm text-slate-600">Verbrauch wird geladen …</p>}
    {usage && (usage.items.length === 0 ? <p className="text-sm text-slate-600">Noch keine Anfragen gezählt.</p> : <UsageTable usage={usage} />)}
  </section>;
}

function UsageTable({ usage }: { usage: Usage }) {
  // Narrow screens (about 360px and below) scroll the table inside this box instead of the page; the day column stays in view.
  return <div tabIndex={0} className="overflow-x-auto rounded-lg border border-slate-200 bg-surface">
    <table className="w-full text-sm">
      <caption className="sr-only">Anfragen pro UTC-Tag und Gruppe; heute gegen das Tageslimit</caption>
      <thead className="bg-slate-50 text-xs font-semibold text-slate-700">
        <tr>
          <th scope="col" className="sticky left-0 bg-slate-50 px-1.5 py-2 text-left">Tag (UTC)</th>
          {usage.items.map(item => <th key={item.bucket} scope="col" className="break-words px-1.5 py-2 text-right">{bucketTexts[item.bucket].short}</th>)}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {usage.days.map(day => <tr key={day} className={day === usage.today ? 'bg-brand-50 font-medium' : ''}>
          <th scope="row" className={`sticky left-0 whitespace-nowrap px-1.5 py-2 text-left align-top font-medium text-slate-800 ${day === usage.today ? 'bg-brand-50' : 'bg-surface'}`}>
            {day === usage.today ? <>Heute<span className="block text-xs font-normal text-slate-600"><time dateTime={day}>{dayLabel(day)}</time></span></> : <time dateTime={day}>{dayLabel(day)}</time>}
          </th>
          {usage.items.map(item => {
            const requests = item.days.find(entry => entry.dayUtc === day)?.requests ?? 0;
            if (day !== usage.today) return <td key={item.bucket} className={cell}>{count(requests)}</td>;
            const reached = item.dailyLimit !== null && requests >= item.dailyLimit;
            return <td key={item.bucket} className={cell}>
              {item.dailyLimit === null ? count(requests) : `${count(requests)} / ${count(item.dailyLimit)}`}
              {item.dailyLimit === null && <span className="block text-xs font-normal text-slate-600">{item.bucket === 'classifier' ? 'kein Tageslimit' : 'unbegrenzt'}</span>}
              {reached && <span className="block text-xs font-semibold text-amber-900">Limit erreicht</span>}
            </td>;
          })}
        </tr>)}
      </tbody>
      <tfoot className="border-t border-slate-300 bg-slate-50 text-slate-800">
        <tr>
          <th scope="row" className="sticky left-0 bg-slate-50 px-1.5 py-2 text-left align-top font-semibold">Summe ({usage.days.length} Tage)</th>
          {usage.items.map(item => <td key={item.bucket} className={`${cell} font-semibold`}>{count(item.days.reduce((sum, entry) => sum + entry.requests, 0))}</td>)}
        </tr>
      </tfoot>
    </table>
  </div>;
}
