import type { Database } from '../../src/server/kernel/db/client.js';
import { articleScores } from '../../src/server/kernel/db/schema/enrichment.js';

export type SeedScore = Omit<typeof articleScores.$inferInsert, 'inputSnapshot'>;

/**
 * Writes a score row directly, as fixture data. Production publishes scores only through
 * ScoreStore.publishCandidate, with its revision and epoch fence; seeds skip that on purpose.
 */
export async function seedScore(db: Database, score: SeedScore): Promise<void> {
  const { value, calculatedAt, contentRevision, assignmentRevision, condensed = false, limited = false } = score;
  await db.insert(articleScores).values({ ...score, inputSnapshot: null })
    .onConflictDoUpdate({ target: [articleScores.articleId, articleScores.scoreId], set: { value, calculatedAt, contentRevision, assignmentRevision, condensed, limited, inputSnapshot: null } });
}
