import type pg from 'pg';
import { fetchFreshRssIcon, ICON_CONTENT_TYPES, isIconKey, type FetchedIcon } from './freshrss/icons.js';

export const ICON_TTL_MS = 7 * 86_400_000;
const ICON_FAILURE_TTL_MS = 15 * 60_000;

/**
 * Lazy favicon cache. Only the configured FreshRSS host is contacted, with a key that was validated
 * on write and again here. A cached row for another key than the source's current one is stale.
 */
export class SourceIcons {
  private readonly inflight = new Map<string, Promise<FetchedIcon | null>>();
  constructor(private readonly pool: pg.Pool, private readonly apiBaseUrl: string | null, private readonly transport?: typeof fetch, private readonly now: () => Date = () => new Date()) {}

  get(sourceId: string): Promise<FetchedIcon | null> {
    const running = this.inflight.get(sourceId);
    if (running) return running;
    const next = this.load(sourceId).finally(() => { this.inflight.delete(sourceId); });
    this.inflight.set(sourceId, next);
    return next;
  }

  private async load(sourceId: string): Promise<FetchedIcon | null> {
    const { rows: [row] } = await this.pool.query<{ icon_key: string | null; cached_key: string | null; content_type: string | null; bytes: Buffer | null; failed: boolean | null; fetched_at: Date | null; manual: boolean }>(
      `select s.icon_key, i.icon_key as cached_key, i.content_type, i.bytes, i.failed, i.fetched_at, c.kind = 'manual' as manual
       from sources s join import_contexts c on c.id = s.context_id left join source_icons i on i.source_id = s.id where s.id = $1`, [sourceId]);
    const key = row?.icon_key;
    if (!row || !isIconKey(key)) return null;
    // A manual source's icon was fetched from its own site once and is kept; FreshRSS knows nothing about it.
    if (row.manual) return row.cached_key === key && row.bytes && row.content_type && ICON_CONTENT_TYPES.has(row.content_type) ? { contentType: row.content_type, bytes: row.bytes } : null;
    if (!this.apiBaseUrl) return null;
    if (row.cached_key === key && row.fetched_at) {
      const age = this.now().getTime() - row.fetched_at.getTime();
      if (row.failed) { if (age < ICON_FAILURE_TTL_MS) return null; }
      else if (age < ICON_TTL_MS && row.bytes && row.content_type && ICON_CONTENT_TYPES.has(row.content_type)) return { contentType: row.content_type, bytes: row.bytes };
    }
    const icon = await fetchFreshRssIcon(this.apiBaseUrl, key, this.transport);
    await this.pool.query(
      `insert into source_icons (source_id, icon_key, content_type, bytes, failed, fetched_at) values ($1, $2, $3, $4, $5, $6)
       on conflict (source_id) do update set icon_key = excluded.icon_key, content_type = excluded.content_type, bytes = excluded.bytes, failed = excluded.failed, fetched_at = excluded.fetched_at`,
      [sourceId, key, icon?.contentType ?? null, icon?.bytes ?? null, icon === null, this.now()]);
    return icon;
  }
}
