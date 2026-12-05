import { safeLink, type Article } from './api';
import { ArticleCatalog } from './ArticleCatalog';
import { ArticleContent } from './ArticleContent';
import { ArticleProcessing } from './ArticleProcessing';
import { FeedbackPicker } from './FeedbackPicker';
import { kindText } from './labels';
import { ScoreReevaluation } from './ScoreReevaluation';
import { ScoreResults } from './ScoreResults';
import { Summary, SummaryRequestButton, useSummary } from './Summary';
import { karakeepStatus, suitableKarakeepUrl, type useKarakeep } from './useKarakeep';

type Props = {
  detail: Article; online: boolean; refresh: number; busy: boolean;
  scores: { id: string; name: string }[]; sourceName: string; dateText: string;
  karakeep: ReturnType<typeof useKarakeep>; catalogChanges: number;
  onToggleRead(): void; onToggleMail(): void; onCatalogChanged(): void;
};

/**
 * Reading order: what it is, the frequent decisions, the scores, then the text.
 * Frequent actions stay above long content; rarely used ones sit in named disclosures.
 */
export function ArticleDetail({ detail, online, refresh, busy, scores, sourceName, dateText, karakeep, catalogChanges, onToggleRead, onToggleMail, onCatalogChanged }: Props) {
  const summary = useSummary(detail.id, online, refresh);
  const link = safeLink(detail.url);
  return <article>
    <p className="eyebrow">{kindText(detail.kind)} · {sourceName} · {dateText}{detail.author && <> · {detail.author}</>}</p>
    <h2>{detail.title || 'Ohne Titel'}</h2>
    <div className="action-bar" role="toolbar" aria-label="Artikelaktionen">
      {link && <a className="button-link" href={link} target="_blank" rel="noopener noreferrer">Original öffnen ↗</a>}
      <button type="button" disabled={!online || busy} onClick={onToggleRead}>{detail.isRead ? 'Als ungelesen markieren' : 'Als gelesen markieren'}</button>
      {detail.mailState === 'sent'
        ? <span className="pill">Per Mail versendet</span>
        : <button type="button" aria-pressed={detail.mailState === 'selected'} disabled={!online || busy} onClick={onToggleMail}>{detail.mailState === 'selected' ? 'Aus Mail-Zusammenfassung entfernen' : 'Für Mail-Zusammenfassung auswählen'}</button>}
      <SummaryRequestButton state={summary} online={online} />
    </div>
    <ScoreResults key={`ScoreResults:${detail.id}`} articleId={detail.id} online={online} refresh={refresh} />
    <Summary state={summary} online={online} />
    <ArticleProcessing key={`ArticleProcessing:${detail.id}`} articleId={detail.id} online={online} refresh={refresh} scores={scores} />
    <ArticleContent key={`content:${detail.id}`} articleId={detail.id} online={online} refresh={refresh} />
    <details className="article-actions"><summary>Weitere Aktionen</summary>
      {karakeep.available && suitableKarakeepUrl(detail.url) && !karakeep.entry?.invalid ? <button type="button" disabled={!online || karakeep.submitting || !!karakeep.entry?.taskId} onClick={() => void karakeep.save(detail.id)}>In Karakeep speichern</button> : <p className="muted">Keine weiteren Aktionen verfügbar.</p>}
    </details>
    <div className="karakeep-status" role="status" aria-live="polite">{karakeepStatus(karakeep.entry)}{karakeep.entry?.error && <span> {karakeep.entry.error}</span>}</div>
    <details key={`reevaluation:${detail.id}`} className="article-actions"><summary>Neu bewerten</summary><ScoreReevaluation articleId={detail.id} online={online} refresh={refresh} /></details>
    <ArticleCatalog key={`ArticleCatalog:${detail.id}`} articleId={detail.id} online={online} refresh={refresh} onChanged={onCatalogChanged} />
    <FeedbackPicker key={`${detail.id}:${catalogChanges}`} articleId={detail.id} online={online} />
  </article>;
}
