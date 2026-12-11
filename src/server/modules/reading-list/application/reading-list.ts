import type { ReadingListBackend } from '../../../../shared/reading-list.js';

export type SaveArticleResult =
  | { kind: 'not_found' | 'invalid_url' }
  | { kind: 'saved'; reused: boolean }
  | { kind: 'queued'; taskId: string; state: string; reused: boolean; markedRead: boolean };

/** Accepts imported article IDs only. Adapters keep their own state and side effects. */
export interface ReadingList {
  readonly backend: ReadingListBackend;
  saveArticle(id: string): Promise<SaveArticleResult>;
}
