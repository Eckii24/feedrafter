import { useCallback, useEffect, useRef, useState } from 'react';
import { HttpError, isAbort, mutation, request, type SavedSummary } from './api';
import { errorText } from './labels';
import { Markdown } from './Markdown';

const pending = ['queued', 'running'];

/**
 * Saved summary plus the explicit request. The worker executes requests; progress arrives as live
 * updates (`token`), so nothing polls here.
 */
export function useSummary(articleId: string, online: boolean, token: number, hasSummary: boolean) {
  const [summary, setSummary] = useState<SavedSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [reload, setReload] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setSummary(null); setNotice(''); setNeedsConfirmation(false); setUnavailable(false); }, [articleId]);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    setFailed(false);
    request<SavedSummary>(`/api/v1/articles/${encodeURIComponent(articleId)}/summary`, { signal: controller.signal })
      .then(value => setSummary(value))
      .catch(e => { if (!isAbort(e)) setFailed(true); });
    return () => controller.abort();
  }, [articleId, online, token, reload]);
  const running = !!summary?.request && pending.includes(summary.request.state);
  const requestSummary = useCallback(async (confirmRetry = false) => {
    if (!online || busy) return;
    setBusy(true); setNotice('');
    try {
      await request(`/api/v1/articles/${encodeURIComponent(articleId)}/summary`, mutation('POST', confirmRetry ? { confirmRetry: true } : {}));
      if (alive.current) { setNeedsConfirmation(false); setReload(n => n + 1); }
    } catch (error) {
      if (!alive.current) return;
      const kind = error instanceof HttpError && error.body && typeof error.body === 'object' ? (error.body as { kind?: string }).kind : undefined;
      if (kind === 'confirmation_required') setNeedsConfirmation(true);
      else if (kind === 'content_missing') setNotice('Es gibt noch keinen gespeicherten Text, der zusammengefasst werden kann.');
      else if (error instanceof HttpError && error.status === 503) { setUnavailable(true); setNotice('Zusammenfassungen sind auf diesem Server nicht verfügbar (KI-Verarbeitung aus).'); }
      else setNotice('Anfrage nicht bestätigt. Bitte den Status prüfen, bevor du erneut anforderst.');
    } finally { if (alive.current) setBusy(false); }
  }, [articleId, online, busy]);
  const hasSavedSummary = summary ? summary.status !== 'missing' : hasSummary;
  return { summary, hasSavedSummary, failed, busy: busy || running, running, notice, needsConfirmation, unavailable, requestSummary };
}
export type SummaryState = ReturnType<typeof useSummary>;

export function SummaryRequestAction({ state, online }: { state: SummaryState; online: boolean }) {
  const label = state.running ? 'Zusammenfassung läuft…' : state.hasSavedSummary ? 'Zusammenfassung neu anfordern' : 'Zusammenfassung anfordern';
  return <div className="space-y-2">
    <button type="button" disabled={!online || state.busy || state.unavailable} onClick={() => void state.requestSummary()}
      className="inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50">{label}</button>
    {state.notice && <p role="status" className="text-sm text-slate-700">{state.notice}</p>}
    {state.needsConfirmation && <div role="alertdialog" aria-label="Wiederholung bestätigen" className="rounded-lg bg-amber-50 p-3 text-sm ring-1 ring-amber-200">
      <p>Die letzte Anforderung kam eventuell schon beim Anbieter an. Eine Wiederholung sendet den Artikel erneut und kann zusätzliche Kosten verursachen.</p>
      <button type="button" className="mt-2 min-h-11 rounded-lg border border-amber-400 bg-surface px-3 font-medium disabled:opacity-50" disabled={!online || state.busy} onClick={() => void state.requestSummary(true)}>Trotzdem erneut anfordern</button>
    </div>}
  </div>;
}

export function Summary({ state, online }: { state: SummaryState; online: boolean }) {
  const [open, setOpen] = useState(false);
  const { summary, failed } = state;
  const saved = summary && summary.status !== 'missing' ? summary : null;
  const request = summary?.request ?? null;
  const lastFailed = request && !pending.includes(request.state) && request.state !== 'succeeded' ? request : null;
  return <section aria-labelledby="summary-heading" className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="summary-heading" className="text-sm font-semibold text-slate-900">{saved
        ? <button type="button" aria-expanded={open} aria-controls="summary-body" onClick={() => setOpen(value => !value)}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg pr-3 text-brand-800 hover:bg-brand-50">
            <span aria-hidden="true">{open ? '▾' : '▸'}</span>Zusammenfassung
          </button>
        : 'Zusammenfassung'}</h3>
      {!state.hasSavedSummary && <SummaryRequestAction state={state} online={online} />}
    </div>
    <div role="status" aria-live="polite" className="text-sm text-slate-700">
      {!online ? <p>Nur online verfügbar.</p> : failed ? <p>Zusammenfassung konnte nicht geladen werden.</p> : !summary ? <p>Lädt…</p> : null}
      {state.running && <p>Wird erstellt… Das kann bis zu einigen Minuten dauern.</p>}
      {lastFailed && <p className="text-red-800">Letzte Anforderung fehlgeschlagen: {errorText(lastFailed.errorCode)}</p>}
    </div>
    {saved ? <div id="summary-body" hidden={!open} className="space-y-2">
      {saved.status === 'outdated' && <p className="text-xs text-slate-500">Veraltet: Der Artikeltext hat sich seit der Zusammenfassung geändert.</p>}
      {open && <div className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200"><Markdown text={saved.text} /></div>}
      <p className="text-xs text-slate-500">Erstellt <time dateTime={saved.completedAt}>{new Date(saved.completedAt).toLocaleString('de-DE')}</time>{saved.model && <> · {saved.model}</>}{saved.limitation && <> · Grundlage: {saved.limitation}</>}</p>
    </div> : summary && !state.running && !lastFailed && <p className="text-sm text-slate-600">Noch keine Zusammenfassung. Sie wird nur auf Anforderung erstellt.</p>}
  </section>;
}
