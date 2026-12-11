/** Feed source port (today FreshRSS via its Google Reader API): unread entries, subscriptions, read state. */
export interface FeedEntry {
  id: string;
  title: string | null;
  url: string | null;
  author: string | null;
  publishedAt: Date | null;
  feedId: string | null;
  feedTitle: string | null;
  /** Plain text of the body FreshRSS delivered; may be a teaser. Absent or null when there is none. */
  feedText?: string | null;
}

export interface FeedPage {
  items: FeedEntry[];
  continuation: string | null;
}

export interface FeedSubscription {
  /** Stream ID as in `FeedEntry.feedId`, e.g. `feed/12`. */
  feedId: string;
  title: string | null;
  /** Validated favicon hash; null when FreshRSS advertises no usable icon. The advertised URL is never kept. */
  iconKey: string | null;
}

export interface FeedSource {
  listUnreadPage(continuation?: string, signal?: AbortSignal): Promise<FeedPage>;
  /** Read-only feed metadata. Optional: callers treat it as best effort. */
  listSubscriptions?(signal?: AbortSignal): Promise<FeedSubscription[]>;
  markRead(ids: readonly string[], signal: AbortSignal): Promise<void>;
  getReadState(ids: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, boolean>>;
}
