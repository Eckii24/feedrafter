export const readingListBackends = ['native', 'karakeep'] as const;
export type ReadingListBackend = typeof readingListBackends[number];
export type ReadingListConfig = { backend: ReadingListBackend; karakeepAvailable: boolean };
