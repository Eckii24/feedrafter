import { useEffect, useState } from 'react';
import { request } from './api';
import { qualityText } from './labels';

type Content = { status: 'missing' } | { status: 'available' | 'outdated'; text: string; revision: number; quality: string; limitation: string | null; capturedAt: string };

export function ArticleContent({ articleId, online, refresh }: { articleId: string; online: boolean; refresh: number }) {
  const [content, setContent] = useState<Content | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!online) return;
    let active = true;
    setContent(null); setFailed(false);
    request<Content>(`/api/v1/articles/${encodeURIComponent(articleId)}/content`)
      .then(value => { if (active) setContent(value); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [articleId, online, refresh]);
  return <section aria-label="Artikeltext" className="reader-content"><h3>Artikeltext</h3>
    {!online ? <p>Der Text ist offline nicht verfügbar.</p> : failed ? <p role="status">Text konnte nicht geladen werden.</p> : !content ? <p role="status">Text wird geladen…</p> : content.status === 'missing' ? <p>Noch kein Text gespeichert. Den Verarbeitungsstatus findest du oben.</p> : <>
      {content.status === 'outdated' && <p className="muted">Veraltet: Es gibt eine neuere Fassung.</p>}
      <p className="muted"><span className={`quality quality-${content.quality}`}>{qualityText[content.quality] ?? content.quality}</span> · abgerufen <time dateTime={content.capturedAt}>{new Date(content.capturedAt).toLocaleString()}</time>{content.limitation && <> · {content.limitation}</>}</p>
      {content.text.trim() ? <div className="reader-text">{content.text}</div> : <p>Der gespeicherte Text ist leer.</p>}
    </>}
  </section>;
}
