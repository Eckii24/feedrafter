/** Bookmarks live in Feedrafter. Karakeep only mirrors new bookmarks: enabled here and configured in the deployment. */
export type ReadingListConfig = { karakeepMirror: boolean; karakeepAvailable: boolean };
export type ReadingListState = 'none' | 'saved';
