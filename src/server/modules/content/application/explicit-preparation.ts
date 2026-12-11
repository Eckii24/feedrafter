/**
 * Outcome of recording an explicit (user-requested) first-time preparation or its retry.
 * The content routes offer these requests; the enrichment pipeline records and runs them.
 */
export type ExplicitEnqueueResult =
  | { articleId: string; kind: 'not_found' | 'ineligible' | 'already_started' }
  | { articleId: string; kind: 'queued'; prepareTaskId: string };
