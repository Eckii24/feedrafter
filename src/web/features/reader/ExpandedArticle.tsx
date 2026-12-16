import { useState, type ReactNode } from 'react';
import { useWide } from './media';
import { safeLink, type Article } from '../../lib/api';
import { ArticleContent } from './ArticleContent';
import { ArticleProcessing } from './ArticleProcessing';
import { ArticleScoreExplanations } from './ArticleScores';
import type { Filters, OnFilter } from './filters';
import { ChevronIcon, ExternalLinkIcon } from '../../lib/icons';
import { reportOpened } from './signals';
import { Summary, useSummary } from './Summary';
import { karakeepStatus, type ReadingListApi } from '../reading-list/useReadingList';
import { VideoPlayer } from './VideoPlayer';
import { VoteChips } from '../preferences/VoteChips';
import type { ScoreOption } from './data';

type Props = {
  article: Article; online: boolean; token: number;
  /** Row actions shown at the top on narrow screens, where the collapsed row only keeps the read toggle and the menu. */
  actions?: ReactNode;
  scores: ScoreOption[];
  /** The score badges with their values. Shown on narrow screens only, where the collapsed row has just coloured dots. */
  scoreBadges?: ReactNode;
  readingList: ReadingListApi;
  filters: Filters; sourceIcon: string | null; onFilter: OnFilter;
  onCategoryChanged(category: { id: string; label: string }): void;
  onFeedbackChanged(): void;
};

const disclosure = 'flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-slate-900 sm:min-h-9 [&::-webkit-details-marker]:hidden';
const linkButton = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-brand-800 hover:bg-brand-50 sm:min-h-9';

/**
 * Detail under a list row, in sections divided by lines: the actions (narrow screens: favourite, outbox, reading list; always:
 * the original and the reading list status), the video, the summary (or the button to request one) with the text right below
 * it (collapsed), the metadata (scores on narrow screens, the article vote, source, category and tags), then the score
 * explanations and the history (both collapsed).
 * The other actions live in the row's "Weitere Aktionen" menu.
 */
export function ExpandedArticle({ article, online, token, actions, scores, scoreBadges, readingList, filters, sourceIcon, onFilter, onCategoryChanged, onFeedbackChanged }: Props) {
  const summary = useSummary(article.id, online, token, article.hasSummary);
  const [rawOpen, setRawOpen] = useState(false);
  const [scoresOpen, setScoresOpen] = useState(false);
  const wide = useWide();
  // Bumped when the category or tags were edited, so the chips show the new assignment.
  const [catalogVersion, setCatalogVersion] = useState(0);
  const state = readingList.stateOf(article);
  const statusText = state === 'saved' ? `In der Leseliste gespeichert. ${karakeepStatus(article.karakeepState)}`.trim() : '';
  const link = safeLink(article.url);
  const section = 'py-3';

  return <div className="divide-y divide-slate-200">
    {(actions || link || statusText) && <div className={`${section} space-y-1`}>
      <div role="group" aria-label="Aktionen" className="-my-1 flex flex-wrap items-center gap-1">
        {actions}
        {link && <a href={link} target="_blank" rel="noopener noreferrer" title="Original öffnen (neuer Tab)" className={`${linkButton} ${actions ? 'ml-auto' : '-ml-2'}`}>
          <ExternalLinkIcon /><span>Original öffnen</span>
        </a>}
      </div>
      <p role="status" aria-live="polite" className="text-sm text-slate-600 empty:hidden">{statusText}</p>
    </div>}
    {article.kind === 'video' && <div className={section}><VideoPlayer url={article.url} title={article.title} /></div>}
    <div className={`${section} space-y-1`}>
      <Summary state={summary} online={online} />
      <details onToggle={event => {
        const next = event.currentTarget.open;
        setRawOpen(next);
        if (next) reportOpened(article.id, 'content-opened', online);
      }} className="group">
        <summary className={disclosure}><span aria-hidden="true" className="text-slate-500 transition-transform group-open:rotate-90"><ChevronIcon /></span>Text</summary>
        {rawOpen && <div id={`raw-${article.id}`} className="pt-1 pl-6.5"><ArticleContent articleId={article.id} online={online} token={token} /></div>}
      </details>
    </div>
    <div className={`${section} space-y-2`}>
      {!wide && scoreBadges && <div role="group" aria-label="Bewertungen" className="flex flex-wrap items-center gap-1.5">{scoreBadges}</div>}
      <VoteChips article={article} online={online} token={token} version={catalogVersion} filters={filters} sourceIcon={sourceIcon} onFilter={onFilter} onFeedbackChanged={onFeedbackChanged}
        onCategoryChanged={onCategoryChanged} onCatalogChanged={() => setCatalogVersion(n => n + 1)} />
    </div>
    <div className={`${section} space-y-1`}>
      <details className="group" onToggle={event => setScoresOpen(event.currentTarget.open)}>
        <summary className={disclosure}><span aria-hidden="true" className="text-slate-500 transition-transform group-open:rotate-90"><ChevronIcon /></span>Bewertungen erklären</summary>
        {scoresOpen && <ArticleScoreExplanations articleId={article.id} online={online} token={token} definitions={scores} />}
      </details>
      <ArticleProcessing articleId={article.id} importedAt={article.importedAt} online={online} token={token} scores={scores} />
    </div>
  </div>;
}
