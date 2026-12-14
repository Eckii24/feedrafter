export type SaveArticleResult =
  | { kind: 'not_found' }
  | { kind: 'saved'; reused: boolean; karakeepTaskId: string | null };
