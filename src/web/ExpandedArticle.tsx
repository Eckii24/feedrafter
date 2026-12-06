import { useState } from 'react';
import type { Article } from './api';
import { ArticleCatalog } from './ArticleCatalog';
import { ArticleContent } from './ArticleContent';
import { ArticleProcessing } from './ArticleProcessing';
import { FeedbackPicker } from './FeedbackPicker';
import { ScoreReevaluation } from './ScoreReevaluation';
import { ScoreResults } from './ScoreResults';
import { Summary, SummaryRequestAction, useSummary } from './Summary';
import { karakeepStatus, suitableKarakeepUrl, type useKarakeep } from './useKarakeep';

const section = 'border-t border-slate-200 pt-4 mt-4 first:mt-0 first:border-t-0 first:pt-0';
const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50';

type Props = {
  article: Article; online: boolean; token: number;
  scores: { id: string; name: string }[];
  karakeep: ReturnType<typeof useKarakeep>;
  onCategoryChanged(category: { id: string; label: string }): void;
  onFeedbackChanged(): void;
};

/**
 * Detail under a list row. Read, mail and the original link live in the row, so they are not repeated here;
 * this view holds what needs room: summary, scores, category and tags, feedback, processing and rare actions.
 */
export function ExpandedArticle({ article, online, token, scores, karakeep, onCategoryChanged, onFeedbackChanged }: Props) {
  const summary = useSummary(article.id, online, token, article.hasSummary);
  const [rawOpen, setRawOpen] = useState(false);
  const karakeepAvailable = karakeep.available && suitableKarakeepUrl(article.url) && !karakeep.entry?.invalid;
  return <div className="space-y-4">
    <div className={section}><ScoreResults articleId={article.id} online={online} token={token} /></div>
    <div className={section}><Summary state={summary} online={online} /></div>
    <div className={section}><ArticleCatalog articleId={article.id} online={online} token={token} onCategoryChanged={onCategoryChanged} /></div>
    <div className={section}><FeedbackPicker articleId={article.id} online={online} onFeedbackChanged={onFeedbackChanged} /></div>
    <div className={section}><ArticleProcessing articleId={article.id} online={online} token={token} scores={scores} /></div>
    <div className={section}>
      <button type="button" className={button} aria-expanded={rawOpen} aria-controls={`raw-${article.id}`} onClick={() => setRawOpen(open => !open)}>{rawOpen ? 'Rohtext ausblenden' : 'Rohtext anzeigen'}</button>
      {rawOpen && <div id={`raw-${article.id}`} className="mt-3"><ArticleContent articleId={article.id} online={online} token={token} /></div>}
    </div>
    <details className={`${section} group`}>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-brand-700">Weitere Aktionen</summary>
      <div className="mt-3 space-y-4">
        {summary.hasSavedSummary && <SummaryRequestAction state={summary} online={online} />}
        <ScoreReevaluation articleId={article.id} online={online} token={token} />
        {karakeepAvailable
          ? <button type="button" className={button} disabled={!online || karakeep.submitting || !!karakeep.entry?.taskId} onClick={() => void karakeep.save(article.id)}>In Karakeep speichern</button>
          : !summary.hasSavedSummary && <p className="text-sm text-slate-500">Keine weiteren Aktionen für diesen Artikel verfügbar.</p>}
        <p role="status" aria-live="polite" className="text-sm text-slate-700">{karakeepStatus(karakeep.entry)}{karakeep.entry?.error && <span> {karakeep.entry.error}</span>}</p>
      </div>
    </details>
  </div>;
}
