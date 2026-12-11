import type { PgBoss } from 'pg-boss';
import { provisionFeedQueues } from './modules/feeds/index.js';
import { provisionReadingListQueues } from './modules/reading-list/index.js';
import { provisionEnrichmentQueues } from './modules/enrichment/index.js';

// Administrative provisioning only. Keep the existing order and provision even disabled modules.
const queues = [provisionFeedQueues, provisionReadingListQueues, provisionEnrichmentQueues];

export async function provisionQueues(boss: PgBoss): Promise<void> {
  for (const provision of queues) await provision(boss);
}
