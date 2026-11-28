import { useEffect, useState } from 'react';
import { request } from './api';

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
  return <section aria-label="Article content" className="reader-content"><h3>Article content</h3>
    {!online ? <p>Content is unavailable offline.</p> : failed ? <p role="status">Could not load article content.</p> : !content ? <p role="status">Loading article content…</p> : content.status === 'missing' ? <p>Article content is not available.</p> : <>
      {content.status === 'outdated' && <p>Outdated content: a newer revision exists.</p>}
      <p className="muted">Quality: {content.quality}{content.limitation && ` · ${content.limitation}`} · Captured: <time dateTime={content.capturedAt}>{content.capturedAt}</time></p>
      {content.text.trim() ? <div className="reader-text" style={{ whiteSpace: 'pre-wrap' }}>{content.text}</div> : <p>Article content is empty.</p>}
    </>}
  </section>;
}
