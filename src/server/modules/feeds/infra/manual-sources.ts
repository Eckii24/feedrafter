import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { PublicWeb } from '../../../kernel/net/public-web.js';
import { publicUrl } from '../../../kernel/net/public-url.js';
import { startPollLoop } from '../../../kernel/queue/poll-loop.js';
import { parsePageMetadata, plausibleDate, siteHost } from '../application/page-metadata.js';
import { ICON_CONTENT_TYPES, ICON_MAX_BYTES, type FetchedIcon } from './freshrss/icons.js';

const youtubeHosts = ['youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com'];
type Found = { title: string | null; sourceKey: string; sourceTitle: string; iconUrls: string[]; publishedAt: Date | null };

async function lookup(web: PublicWeb, url: string, signal: AbortSignal): Promise<Found> {
  const page = publicUrl(url);
  if (youtubeHosts.includes(page.hostname.toLowerCase())) {
    // oEmbed names the video and its channel; the channel is the source, with YouTube's icon.
    const endpoint = new URL('https://www.youtube.com/oembed');
    endpoint.searchParams.set('url', page.href); endpoint.searchParams.set('format', 'json');
    const response = await web.get(endpoint.href, signal, { maxBytes: 64 * 1024, timeoutMs: 10_000, maxRedirects: 2 });
    if (response.status !== 200) throw new Error('oembed_failed');
    const data = JSON.parse(response.body.toString('utf8')) as { title?: unknown; author_name?: unknown; author_url?: unknown };
    const channel = typeof data.author_name === 'string' && data.author_name.trim() ? data.author_name.trim().slice(0, 120) : null;
    const channelUrl = typeof data.author_url === 'string' ? data.author_url.slice(0, 300) : channel;
    return { title: typeof data.title === 'string' && data.title.trim() ? data.title.trim().slice(0, 300) : null,
      sourceKey: channel ? `site:youtube:${channelUrl}` : 'site:youtube.com', sourceTitle: channel ?? 'YouTube', iconUrls: ['https://www.youtube.com/favicon.ico'],
      publishedAt: await youtubeDate(web, page.href, signal) };
  }
  const response = await web.get(page.href, signal, { maxBytes: 2 * 1024 * 1024, timeoutMs: 15_000 });
  if (response.status < 200 || response.status >= 300) throw new Error('fetch_failed');
  const type = String(response.headers['content-type'] ?? '');
  const host = siteHost(response.finalUrl);
  if (!/^\s*(text\/html|application\/xhtml\+xml)/i.test(type)) return { title: null, sourceKey: `site:${host}`, sourceTitle: host, iconUrls: [new URL('/favicon.ico', response.finalUrl).href], publishedAt: null };
  const meta = parsePageMetadata(response.body.toString('utf8'), response.finalUrl);
  return { title: meta.title, sourceKey: `site:${host}`, sourceTitle: meta.siteName ?? host, iconUrls: meta.iconUrls, publishedAt: meta.publishedAt };
}

/** The upload date from a video's watch page (oEmbed has none); null when the page cannot be read. */
async function youtubeDate(web: PublicWeb, url: string, signal: AbortSignal): Promise<Date | null> {
  try {
    const response = await web.get(url, signal, { maxBytes: 4 * 1024 * 1024, timeoutMs: 15_000, maxRedirects: 3 });
    if (response.status !== 200) return null;
    const html = response.body.toString('utf8');
    return plausibleDate(html.match(/itemprop="(?:datePublished|uploadDate)"\s+content="([^"]+)"/)?.[1]
      ?? html.match(/"(?:publishDate|uploadDate)"\s*:\s*"([^"]{8,40})"/)?.[1]);
  } catch { return null; }
}

async function fetchIcon(web: PublicWeb, urls: string[], signal: AbortSignal): Promise<FetchedIcon | null> {
  for (const url of urls) {
    try {
      const response = await web.get(publicUrl(url).href, signal, { maxBytes: ICON_MAX_BYTES, timeoutMs: 5_000, maxRedirects: 3 });
      const contentType = String(response.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (response.status === 200 && ICON_CONTENT_TYPES.has(contentType) && response.body.length > 0 && response.body.length <= ICON_MAX_BYTES) return { contentType, bytes: response.body };
    } catch { /* try the next candidate */ }
  }
  return null;
}

/**
 * Gives one manually added article (a link or a Karakeep takeover) its page title, when it still shows its URL, and
 * a source of its own: the site (YouTube: the channel) with its favicon, shared by every article of that site. Each
 * article is looked up once; a failure keeps "Manuell hinzugefügt" and is recorded, not retried.
 */
export async function runNextManualSource(pool: pg.Pool, web: PublicWeb, signal: AbortSignal): Promise<boolean> {
  const { rows: [next] } = await pool.query<{ id: string; url: string | null; context_id: string }>(`
    select a.id, a.url, a.context_id from articles a join import_contexts c on c.id = a.context_id
    where c.kind = 'manual' and not exists (select 1 from manual_page_metadata m where m.article_id = a.id)
      -- Title and source are inputs of category, tags and scores: never change them while one of those is under way.
      and not exists (select 1 from processing_tasks x where x.article_id = a.id and (
        (x.action in ('category', 'tags', 'scores') and x.state in ('waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input'))
        or (x.action = 'prepare' and x.state = 'running')))
    order by a.imported_at, a.id limit 1`);
  if (!next) return false;
  const record = (outcome: string) => pool.query('insert into manual_page_metadata (article_id, checked_at, outcome) values ($1, now(), $2) on conflict (article_id) do nothing', [next.id, outcome]);
  if (!next.url) { await record('no_url'); return true; }
  let found: Found;
  try { found = await lookup(web, next.url, signal); }
  catch (error) { if (signal.aborted) throw error; await record(error instanceof Error && /^[a-z_]{1,60}$/.test(error.message) ? error.message : 'lookup_failed'); return true; }
  const icon = await fetchIcon(web, found.iconUrls, signal);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows: [source] } = await client.query<{ id: string; icon_key: string | null }>(`
      insert into sources (context_id, external_feed_id, title) values ($1, $2, $3)
      on conflict (context_id, external_feed_id) do update set title = coalesce(sources.title, excluded.title) returning id, icon_key`, [next.context_id, found.sourceKey, found.sourceTitle]);
    if (icon && !source!.icon_key) {
      const key = createHash('sha256').update(icon.bytes).digest('hex');
      await client.query('update sources set icon_key = $2 where id = $1', [source!.id, key]);
      await client.query(`insert into source_icons (source_id, icon_key, content_type, bytes, failed, fetched_at) values ($1, $2, $3, $4, false, now())
        on conflict (source_id) do update set icon_key = excluded.icon_key, content_type = excluded.content_type, bytes = excluded.bytes, failed = false, fetched_at = excluded.fetched_at`, [source!.id, key, icon.contentType, icon.bytes]);
    }
    // The URL stood in for a title until now; a real title (e.g. from Karakeep) stays.
    // The page's publication date where the article has none; the import time stays the fallback for sorting.
    await client.query(`update articles set source_id = $2, title = case when (title is null or title = url) and $3::text is not null then $3 else title end,
      published_at = coalesce(published_at, $4::timestamptz) where id = $1`, [next.id, source!.id, found.title, found.publishedAt]);
    await client.query('insert into manual_page_metadata (article_id, checked_at, outcome) values ($1, now(), $2) on conflict (article_id) do nothing', [next.id, 'done']);
    await client.query('commit');
  } catch (error) { await client.query('rollback').catch(() => undefined); throw error; } finally { client.release(); }
  return true;
}

export function startManualSourceWorker(pool: pg.Pool, web: PublicWeb): { close(): Promise<void> } {
  return startPollLoop(signal => runNextManualSource(pool, web, signal), { intervalMs: 5000, failure: 'Page metadata of a manual article failed unexpectedly' });
}
