import { useEffect, useId, useState } from 'react';
import type { PreferenceExplanation as Explanation, PreferenceSignal } from '../../../shared/preference-explanation';
import { request } from '../../lib/api';
import { dateText, signedPreference } from '../../lib/format';
import type { PreferenceKind } from './preferences';

const labels: Record<PreferenceSignal, string> = {
  target: 'Stimme für diesen Eintrag', article: 'Artikelstimme', summaryOpened: 'Zusammenfassung geöffnet',
  contentOpened: 'Rohtext geöffnet', favorite: 'Favorit', karakeep: 'In Karakeep gespeichert',
  mail: 'Für Mail ausgewählt', skip: 'Ungelesen übersprungen', neutral: 'Gelesen ohne weiteres Signal',
};
const number = new Intl.NumberFormat('de-DE', { maximumSignificantDigits: 4 });

function Breakdown({ data }: { data: Explanation }) {
  const n = (value: number) => number.format(value);
  return <div className="space-y-3 rounded-lg border border-slate-200 bg-surface p-3 text-sm text-slate-800">
    <p><strong>Präferenz {signedPreference(data.preference)}</strong> · Stand <time dateTime={data.asOf}>{new Date(data.asOf).toLocaleString('de-DE')}</time></p>
    <p>{data.deviation === null ? 'Es gibt keine gewichteten Artikel und keinen Ausgleich. Deshalb ist die Präferenz 0.'
      : data.deviation === 0 ? 'Der berechnete Wert entspricht dem Durchschnitt. Deshalb ist die Präferenz 0.'
      : `Der berechnete Wert liegt ${n(Math.abs(data.deviation))} ${data.deviation > 0 ? 'über' : 'unter'} dem Durchschnitt. Die Präferenz ist der relative Rang unter den ${data.deviation > 0 ? 'überdurchschnittlichen' : 'unterdurchschnittlichen'} Einträgen desselben Typs, nicht die Summe der Stimmen.`}</p>
    <ol className="list-decimal space-y-2 pl-5">
      <li>Pro Artikel zählt eine Aktion: diese Einzelstimme vor der Artikelstimme, sonst das stärkste positive Signal, dann Überspringen. Nach {n(data.halfLifeDays)} Tagen zählt eine Aktion noch halb so viel. Neutral gelesene Artikel zählen nur beim Teilen mit.</li>
      <li>Beiträge addieren ({n(data.signalTotal)}), manuellen Ausgleich einrechnen ({n(data.manualOffset)} → {n(data.offsetContribution)}). Der Betrag des Ausgleichs erhöht auch die gewichtete Artikelzahl ({n(data.exposure)} vor Ausgleich).</li>
      <li>Zur Glättung zählen {n(data.smoothing)} zusätzliche Artikel mit dem Durchschnitt ({n(data.baseline)}) mit. Dann die Summe der Beiträge durch die gesamte gewichtete Artikelzahl teilen. Ergebnis vor der Rangbildung: {data.smoothedRate === null ? 'nicht berechenbar' : n(data.smoothedRate)}.</li>
    </ol>
    {data.signals.length > 0 && <ul aria-label="Signalaufteilung" className="space-y-1">
      {data.signals.map(item => <li key={item.signal}>{labels[item.signal]}: {item.count} · Beitrag {n(item.contribution)} · gewichtete Anzahl {n(item.exposure)}</li>)}
    </ul>}
    {data.articles.length > 0 && <details>
      <summary className="min-h-11 cursor-pointer py-3 font-medium">Artikelbeiträge{data.truncated ? ` (stärkste ${data.articles.length})` : ` (${data.articles.length})`}</summary>
      <ul className="divide-y divide-slate-200">
        {data.articles.map(item => <li key={item.articleId} className="wrap-anywhere py-2">
          <span className="font-medium">{item.title || 'Ohne Titel'}</span><br />
          {labels[item.signal]} · <time dateTime={item.at}>{dateText(item.at)}</time> · {n(item.value)} × {n(item.decay)} (Alter) = {n(item.contribution)}
        </li>)}
      </ul>
    </details>}
  </div>;
}

export function PreferenceExplanation({ kind, id, online }: { kind: PreferenceKind; id: string; online: boolean }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Explanation | 'error' | null>(null);
  const panel = useId();
  useEffect(() => {
    if (!online || !open) return;
    const controller = new AbortController();
    request<Explanation>(`/api/v1/preferences/${kind}/${encodeURIComponent(id)}/explanation`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult(data); })
      .catch(() => { if (!controller.signal.aborted) setResult('error'); });
    return () => controller.abort();
  }, [online, open, kind, id, attempt]);
  const button = 'min-h-11 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50';
  return <div className="space-y-2">
    <button type="button" className={button} aria-controls={panel} aria-expanded={open} disabled={!online && !open} onClick={() => { setResult(null); setOpen(!open); }}>Präferenz erklären</button>
    <div id={panel} hidden={!open}>
      {open && (result === 'error' ? <div className="space-y-2"><p role="alert">Die Erklärung konnte nicht geladen werden.</p><button type="button" disabled={!online} className={button} onClick={() => { setResult(null); setAttempt(value => value + 1); }}>Erneut versuchen</button></div>
        : result ? <Breakdown data={result} /> : <p role="status">{online ? 'Erklärung wird geladen…' : 'Keine Verbindung.'}</p>)}
    </div>
  </div>;
}
