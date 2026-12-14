import { useEffect, useState } from 'react';
import { isAbort, request } from '../../lib/api';
import { qualityText } from '../../lib/labels';
import { Markdown } from './Markdown';

type Formatted = { text: string; current: boolean; completedAt: string; model: string | null };
type Content = { status: 'missing' } | { status: 'available' | 'outdated'; text: string; revision: number; quality: string; limitation: string | null; capturedAt: string;
  formatted?: Formatted | null; formatting?: { state: string; errorCode: string | null } | null };

/** What a running or failed formatting means for the reader; empty when there is nothing to say. */
export function formattingStatus(formatting: { state: string; errorCode: string | null } | null | undefined, hasFormatted: boolean): string {
  if (!formatting) return '';
  if (['queued', 'running'].includes(formatting.state)) return 'Der Text wird gerade aufbereitet.';
  if (formatting.state === 'failed' || formatting.state === 'needs_input')
    return formatting.errorCode === 'unfaithful_format_output' ? 'Die Aufbereitung wich zu stark vom Text ab und wurde verworfen.'
      : hasFormatted ? 'Die letzte Aufbereitung ist fehlgeschlagen.' : 'Die Aufbereitung ist fehlgeschlagen; angezeigt wird der Rohtext.';
  return '';
}

/**
 * The stored text: formatted Markdown (bookmarked articles) and the raw text it came from. Mounted only when the
 * reader opens it; loads on open and on live updates.
 */
export function ArticleContent({ articleId, online, token }: { articleId: string; online: boolean; token: number }) {
  const [content, setContent] = useState<Content | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<'formatted' | 'raw'>('formatted');
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    setFailed(false);
    request<Content>(`/api/v1/articles/${encodeURIComponent(articleId)}/content`, { signal: controller.signal })
      .then(value => setContent(value))
      .catch(e => { if (!isAbort(e)) setFailed(true); });
    return () => controller.abort();
  }, [articleId, online, token]);
  if (!online) return <section aria-label="Text" className="text-sm text-slate-700"><p>Der Text ist offline nicht verfügbar.</p></section>;
  if (failed) return <section aria-label="Text" className="text-sm text-slate-700"><p role="status">Text konnte nicht geladen werden.</p></section>;
  if (!content) return <section aria-label="Text" className="text-sm text-slate-700"><p role="status">Text wird geladen…</p></section>;
  if (content.status === 'missing') return <section aria-label="Text" className="text-sm text-slate-700"><p>Noch kein Text gespeichert. Den Verarbeitungsstatus findest du weiter oben.</p></section>;
  const formatted = content.formatted ?? null;
  const shown = formatted && view === 'formatted' ? 'formatted' : 'raw';
  const status = formattingStatus(content.formatting, !!formatted);
  const tab = (value: 'formatted' | 'raw', label: string) => <button type="button" role="tab" aria-selected={shown === value} onClick={() => setView(value)}
    className={`min-h-9 rounded-md px-3 text-sm font-medium ${shown === value ? 'bg-surface text-slate-900 shadow-sm ring-1 ring-slate-200' : 'text-slate-600 hover:text-slate-900'}`}>{label}</button>;
  return <section aria-label="Text" className="space-y-2 text-sm text-slate-700">
    {formatted && <div role="tablist" aria-label="Textfassung" className="inline-flex gap-1 rounded-lg bg-slate-100 p-1">{tab('formatted', 'Aufbereitet')}{tab('raw', 'Rohtext')}</div>}
    {status && <p role="status" className="text-xs text-slate-500">{status}</p>}
    {shown === 'formatted' && formatted ? <>
      <p className="text-xs text-slate-500">Vom Modell formatiert, Inhalt unverändert{formatted.current ? '' : ' · veraltet: der Rohtext ist neuer'} · <time dateTime={formatted.completedAt}>{new Date(formatted.completedAt).toLocaleString('de-DE')}</time></p>
      <div role="tabpanel" aria-label="Aufbereitet" className="max-h-[70vh] overflow-auto rounded-lg bg-slate-50 p-3 text-[0.95rem] leading-relaxed text-slate-800 ring-1 ring-slate-200"><Markdown text={formatted.text} /></div>
    </> : <>
      {content.status === 'outdated' && <p className="text-xs text-slate-500">Veraltet: Es gibt eine neuere Fassung.</p>}
      <p className="text-xs text-slate-500"><span className={`rounded px-1.5 py-0.5 ${content.quality === 'usable' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>{qualityText[content.quality] ?? content.quality}</span> · abgerufen <time dateTime={content.capturedAt}>{new Date(content.capturedAt).toLocaleString('de-DE')}</time>{content.limitation && <> · {content.limitation}</>}</p>
      {content.text.trim() ? <div {...formatted ? { role: 'tabpanel', 'aria-label': 'Rohtext' } : {}} className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800 ring-1 ring-slate-200">{content.text}</div> : <p>Der gespeicherte Text ist leer.</p>}
    </>}
  </section>;
}
