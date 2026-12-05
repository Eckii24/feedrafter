import { useCallback, useEffect, useRef, useState } from 'react';
import { HttpError, request, type SavedSummary } from './api';
import { errorText } from './labels';

const pending = ['queued', 'running'];

/** Shared state so the request button can live in the action bar above long content. */
export function useSummary(articleId: string, online: boolean, refresh: number) {
  const [summary, setSummary] = useState<SavedSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [poll, setPoll] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setSummary(null); setNotice(''); setNeedsConfirmation(false); setUnavailable(false); }, [articleId]);
  useEffect(() => {
    if (!online) return;
    let active = true;
    setFailed(false);
    request<SavedSummary>(`/api/v1/articles/${encodeURIComponent(articleId)}/summary`)
      .then(value => { if (active) setSummary(value); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [articleId, online, refresh, poll]);
  const running = !!summary?.request && pending.includes(summary.request.state);
  // Poll only while a request is open; a 202 alone is never shown as success.
  useEffect(() => {
    if (!running || !online) return;
    const timer = window.setTimeout(() => setPoll(n => n + 1), 2000);
    return () => window.clearTimeout(timer);
  }, [running, online, summary]);
  const requestSummary = useCallback(async (confirmRetry = false) => {
    if (!online || busy) return;
    setBusy(true); setNotice('');
    try {
      await request(`/api/v1/articles/${encodeURIComponent(articleId)}/summary`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(confirmRetry ? { confirmRetry: true } : {}) });
      if (alive.current) { setNeedsConfirmation(false); setPoll(n => n + 1); }
    } catch (error) {
      if (!alive.current) return;
      const kind = error instanceof HttpError && error.body && typeof error.body === 'object' ? (error.body as { kind?: string }).kind : undefined;
      if (kind === 'confirmation_required') setNeedsConfirmation(true);
      else if (kind === 'content_missing') setNotice('Es gibt noch keinen gespeicherten Text, der zusammengefasst werden kann.');
      else if (error instanceof HttpError && error.status === 503) { setUnavailable(true); setNotice('Zusammenfassungen sind auf diesem Server nicht verfügbar (KI-Verarbeitung aus).'); }
      else setNotice('Anfrage nicht bestätigt. Bitte den Status prüfen, bevor du erneut anforderst.');
    } finally { if (alive.current) setBusy(false); }
  }, [articleId, online, busy]);
  return { summary, failed, busy: busy || running, running, notice, needsConfirmation, unavailable, requestSummary };
}
export type SummaryState = ReturnType<typeof useSummary>;

export function SummaryRequestButton({ state, online }: { state: SummaryState; online: boolean }) {
  const label = state.running ? 'Zusammenfassung läuft…' : state.summary && state.summary.status !== 'missing' ? 'Zusammenfassung neu anfordern' : 'Zusammenfassung anfordern';
  return <button type="button" disabled={!online || state.busy || state.unavailable} onClick={() => void state.requestSummary()}>{label}</button>;
}

export function Summary({ state, online }: { state: SummaryState; online: boolean }) {
  const { summary, failed, notice, needsConfirmation } = state;
  const request = summary?.request ?? null;
  const lastFailed = request && !pending.includes(request.state) && request.state !== 'succeeded' ? request : null;
  // Nothing to show yet: the request button in the action bar is enough; keep long content close.
  if (online && !failed && summary?.status === 'missing' && !request && !notice && !needsConfirmation) return null;
  return <section aria-label="Zusammenfassung" className="summary"><h3>Zusammenfassung</h3>
    <div role="status" aria-live="polite">
      {!online ? <p>Nur online verfügbar.</p> : failed ? <p>Zusammenfassung konnte nicht geladen werden.</p> : !summary ? <p>Lädt…</p> : null}
      {state.running && <p>Wird erstellt… Das kann bis zu einigen Minuten dauern.</p>}
      {lastFailed && <p className="error-text">Letzte Anforderung fehlgeschlagen: {errorText(lastFailed.errorCode)}</p>}
      {notice && <p>{notice}</p>}
    </div>
    {needsConfirmation && <div className="confirm" role="alertdialog" aria-label="Wiederholung bestätigen">
      <p>Die letzte Anforderung kam eventuell schon beim Anbieter an. Eine Wiederholung sendet den Artikel erneut und kann zusätzliche Kosten verursachen.</p>
      <button type="button" disabled={!online || state.busy} onClick={() => void state.requestSummary(true)}>Trotzdem erneut anfordern</button>
    </div>}
    {summary && summary.status !== 'missing' ? <>
      {summary.status === 'outdated' && <p className="muted">Veraltet: Der Artikeltext hat sich seit der Zusammenfassung geändert.</p>}
      <div className="summary-text">{summary.text}</div>
      <p className="muted">Erstellt <time dateTime={summary.completedAt}>{new Date(summary.completedAt).toLocaleString()}</time>{summary.model && <> · {summary.model}</>}{summary.limitation && <> · Grundlage: {summary.limitation}</>}</p>
    </> : summary && !state.running && !lastFailed && <p className="muted">Noch keine Zusammenfassung. Sie wird nur auf Anforderung erstellt.</p>}
  </section>;
}
