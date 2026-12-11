import { useEffect, useState } from 'react';
import { isAbort, request } from '../../lib/api';
import { qualityText } from '../../lib/labels';

type Content = { status: 'missing' } | { status: 'available' | 'outdated'; text: string; revision: number; quality: string; limitation: string | null; capturedAt: string };

/** Raw stored text. Mounted only when the reader opens it; loads on open and on live updates. */
export function ArticleContent({ articleId, online, token }: { articleId: string; online: boolean; token: number }) {
  const [content, setContent] = useState<Content | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    setFailed(false);
    request<Content>(`/api/v1/articles/${encodeURIComponent(articleId)}/content`, { signal: controller.signal })
      .then(value => setContent(value))
      .catch(e => { if (!isAbort(e)) setFailed(true); });
    return () => controller.abort();
  }, [articleId, online, token]);
  return <section aria-label="Rohtext" className="space-y-2 text-sm text-slate-700">
    {!online ? <p>Der Text ist offline nicht verfügbar.</p> : failed ? <p role="status">Text konnte nicht geladen werden.</p> : !content ? <p role="status">Text wird geladen…</p> : content.status === 'missing' ? <p>Noch kein Text gespeichert. Den Verarbeitungsstatus findest du weiter oben.</p> : <>
      {content.status === 'outdated' && <p className="text-xs text-slate-500">Veraltet: Es gibt eine neuere Fassung.</p>}
      <p className="text-xs text-slate-500"><span className={`rounded px-1.5 py-0.5 ${content.quality === 'usable' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>{qualityText[content.quality] ?? content.quality}</span> · abgerufen <time dateTime={content.capturedAt}>{new Date(content.capturedAt).toLocaleString('de-DE')}</time>{content.limitation && <> · {content.limitation}</>}</p>
      {content.text.trim() ? <div className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800 ring-1 ring-slate-200">{content.text}</div> : <p>Der gespeicherte Text ist leer.</p>}
    </>}
  </section>;
}
