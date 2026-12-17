import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Database } from '../../../kernel/db/client.js';
import type { PublicWeb } from '../../../kernel/net/public-web.js';
import { articleContents } from '../../../kernel/db/schema/enrichment.js';
import { articles } from '../../../kernel/db/schema/import.js';
import { fetchYouTubeDuration } from '../infra/youtube-transcript.js';

/**
 * One-time completion of the video length for unread videos whose text was prepared before it was recorded. Only the
 * player details are fetched (no captions, no model calls); one video at a time. A video that cannot be looked up stays
 * without a length. The reading time of articles needs no backfill: it follows from the stored text.
 */
export async function backfillVideoDurations(db: Database, web: PublicWeb, options: { pauseMs?: number } = {}): Promise<{ updated: number; failed: number }> {
  const pending = await db.select({ id: articles.id, url: articles.url }).from(articles)
    .innerJoin(articleContents, eq(articleContents.articleId, articles.id))
    .where(and(eq(articles.kind, 'video'), eq(articles.isRead, false), isNull(articleContents.mediaSeconds), isNotNull(articles.url)));
  let updated = 0, failed = 0;
  for (const [index, { id, url }] of pending.entries()) {
    if (index && options.pauseMs) await new Promise(resolve => setTimeout(resolve, options.pauseMs));
    let seconds: number;
    try { seconds = await fetchYouTubeDuration(web, url!); } catch { failed++; continue; }
    const rows = await db.update(articleContents).set({ mediaSeconds: seconds })
      .where(and(eq(articleContents.articleId, id), isNull(articleContents.mediaSeconds))).returning({ id: articleContents.articleId });
    updated += rows.length;
  }
  return { updated, failed };
}
