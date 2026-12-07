import { useState } from 'react';
import type { Article } from './api';
import { ArticleCatalog } from './ArticleCatalog';
import { ArticleContent } from './ArticleContent';
import { ArticleProcessing } from './ArticleProcessing';
import { ScoreReevaluation } from './ScoreReevaluation';
import { ScoreResults } from './ScoreResults';
import type { Filters, OnFilter } from './filters';
import { Summary, SummaryRequestAction, useSummary } from './Summary';
import { BookmarkIcon } from './icons';
import { karakeepStatus, suitableKarakeepUrl, type useKarakeep } from './useKarakeep';
import { VideoPlayer } from './VideoPlayer';
import { VoteChips } from './VoteChips';

const section = 'border-t border-slate-200 pt-4 mt-4 first:mt-0 first:border-t-0 first:pt-0';
const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50';

type Props = {
  article: Article; online: boolean; token: number;
  scores: { id: string; name: string }[];
  karakeep: ReturnType<typeof useKarakeep>;
  filters: Filters; sourceIcon: string | null; onFilter: OnFilter;
  onCategoryChanged(category: { id: string; label: string }): void;
  onFeedbackChanged(): void;
};

/**
 * Detail under a list row. Read, mail and the original link live in the row, so they are not repeated here;
 * this view holds what needs room: the video player for YouTube links, saving to Karakeep, scores with source, category and
 * tags (votes, weights, list filters), summary, processing and rare actions.
 */
export function ExpandedArticle({ article, online, token, scores, karakeep, filters, sourceIcon, onFilter, onCategoryChanged, onFeedbackChanged }: Props) {
  const summary = useSummary(article.id, online, token, article.hasSummary);
  const [rawOpen, setRawOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  // Bumped when the category or tags were edited, so the chips above show the new assignment.
  const [catalogVersion, setCatalogVersion] = useState(0);
  const karakeepAvailable = karakeep.available && suitableKarakeepUrl(article.url) && !karakeep.entry?.invalid;
  const karakeepText = `${karakeepStatus(karakeep.entry)}${karakeep.entry?.error ? ` ${karakeep.entry.error}` : ''}`.trim();
  return <div className="space-y-4">
    {article.kind === 'video' && <div className={section}><VideoPlayer url={article.url} title={article.title} /></div>}
    {(karakeepAvailable || karakeepText) && <div className={`${section} flex flex-wrap items-center gap-x-3 gap-y-2`}>
      {karakeepAvailable && <button type="button" className={`${button} gap-2`} disabled={!online || karakeep.submitting || !!karakeep.entry?.taskId} onClick={() => void karakeep.save(article.id)}>
        <BookmarkIcon />In Karakeep speichern
      </button>}
      <p role="status" aria-live="polite" className="text-sm text-slate-700">{karakeepText}</p>
    </div>}
    <div className={section}>
      <ScoreResults articleId={article.id} online={online} token={token} />
      <div className="mt-3"><VoteChips article={article} online={online} token={token} version={catalogVersion} filters={filters} sourceIcon={sourceIcon} onFilter={onFilter} onFeedbackChanged={onFeedbackChanged} /></div>
      <button type="button" className={`${button} mt-2`} aria-expanded={editOpen} aria-controls={`catalog-${article.id}`} onClick={() => setEditOpen(open => !open)}>Kategorie &amp; Schlagwörter bearbeiten</button>
      {editOpen && <div id={`catalog-${article.id}`} className="mt-3"><ArticleCatalog articleId={article.id} online={online} token={token} onCategoryChanged={onCategoryChanged} onChanged={() => setCatalogVersion(n => n + 1)} /></div>}
    </div>
    <div className={section}><Summary state={summary} online={online} /></div>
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
      </div>
    </details>
  </div>;
}
