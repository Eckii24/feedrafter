import { useCallback, useEffect, useRef, useState } from 'react';
import { HttpError, isAbort, mutation, request, type SavedSummary } from '../../lib/api';
import { errorText } from '../../lib/labels';
import { ChevronIcon } from '../../lib/icons';
import { Markdown } from './Markdown';
import { reportOpened } from './signals';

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
  /** Set by a request made here (not the bulk action): the summary opens once it is ready. */
  const [openWhenReady, setOpenWhenReady] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setSummary(null); setNotice(''); setNeedsConfirmation(false); setUnavailable(false); setOpenWhenReady(false); }, [articleId]);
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
      if (alive.current) { setNeedsConfirmation(false); setOpenWhenReady(true); setReload(n => n + 1); }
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
  const consumeOpenWhenReady = useCallback(() => setOpenWhenReady(false), []);
  return { articleId, summary, hasSavedSummary, failed, busy: busy || running, running, notice, needsConfirmation, unavailable, requestSummary, openWhenReady, consumeOpenWhenReady };
}
export type SummaryState = ReturnType<typeof useSummary>;

const requestButton = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9';

/** Label of the request action, also used by the article's action menu. */
export function summaryActionLabel(state: SummaryState): string {
  return state.running ? 'Zusammenfassung läuft…' : state.hasSavedSummary ? 'Zusammenfassung neu anfordern' : 'Zusammenfassung anfordern';
}

/** Result of a request (notice) and the confirmation a possibly delivered earlier request needs. */
function RequestFeedback({ state, online }: { state: SummaryState; online: boolean }) {
  return <>
    {state.notice && <p role="status" className="text-sm text-slate-700">{state.notice}</p>}
    {state.needsConfirmation && <div role="alertdialog" aria-label="Wiederholung bestätigen" className="rounded-lg bg-amber-50 p-3 text-sm ring-1 ring-amber-200">
      <p>Die letzte Anforderung kam eventuell schon beim Anbieter an. Eine Wiederholung sendet den Artikel erneut und kann zusätzliche Kosten verursachen.</p>
      <button type="button" className="mt-2 min-h-11 rounded-lg border border-amber-400 bg-surface px-3 font-medium disabled:opacity-50" disabled={!online || state.busy} onClick={() => void state.requestSummary(true)}>Trotzdem erneut anfordern</button>
    </div>}
  </>;
}

/**
 * The saved summary, collapsed until the reader opens it; the first opening is reported as implicit feedback. A summary
 * requested here opens (and counts as opened) once it is ready. Without one only the request button shows (requesting
 * again lives in the article's action menu); progress, failures and the retry confirmation appear below.
 */
export function Summary({ state, online }: { state: SummaryState; online: boolean }) {
  const { summary, failed, articleId, openWhenReady, consumeOpenWhenReady } = state;
  const saved = summary && summary.status !== 'missing' ? summary : null;
  const [open, setOpen] = useState(false);
  const readyToOpen = openWhenReady && !!saved && !state.running;
  useEffect(() => {
    if (!readyToOpen) return;
    consumeOpenWhenReady();
    setOpen(true);
    reportOpened(articleId, 'summary-opened', online);
  }, [readyToOpen, consumeOpenWhenReady, articleId, online]);
  const request = summary?.request ?? null;
  const lastFailed = request && !pending.includes(request.state) && request.state !== 'succeeded' ? request : null;
  const status = <div role="status" aria-live="polite" className="text-sm text-slate-600 empty:hidden">
    {!online ? <p>Zusammenfassung nur online verfügbar.</p> : failed ? <p>Zusammenfassung konnte nicht geladen werden.</p> : null}
    {state.running && <p>Zusammenfassung wird erstellt… Das kann einige Minuten dauern.</p>}
    {lastFailed && <p className="text-red-800">Letzte Anforderung fehlgeschlagen: {errorText(lastFailed.errorCode)}</p>}
  </div>;
  if (!saved) return <section aria-label="Zusammenfassung" className="space-y-2">
    {summary && !state.running && <button type="button" disabled={!online || state.busy || state.unavailable} onClick={() => void state.requestSummary()} className={requestButton}>{summaryActionLabel(state)}</button>}
    {status}
    <RequestFeedback state={state} online={online} />
  </section>;
  return <section aria-label="Zusammenfassung">
    <details open={open} onToggle={event => {
      const next = event.currentTarget.open;
      setOpen(next);
      if (next) reportOpened(articleId, 'summary-opened', online);
    }} className="group">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-slate-900 sm:min-h-9 [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="text-slate-500 transition-transform group-open:rotate-90"><ChevronIcon /></span>Zusammenfassung
        {saved.status === 'outdated' && <span className="ml-1 text-xs font-normal text-amber-800">veraltet</span>}
      </summary>
      <div className="space-y-2 pt-1 pl-6.5">
        <Markdown text={saved.text} collapsible />
        <p className="text-xs text-slate-500">Erstellt <time dateTime={saved.completedAt}>{new Date(saved.completedAt).toLocaleString('de-DE')}</time>{saved.model && <> · {saved.model}</>}{saved.limitation && <> · Grundlage: {saved.limitation}</>}{saved.status === 'outdated' && <> · Der Artikeltext hat sich seitdem geändert.</>}</p>
      </div>
    </details>
    {status}
    <RequestFeedback state={state} online={online} />
  </section>;
}
