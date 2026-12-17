import type pg from 'pg';
import { InvalidRequest } from '../../../kernel/http/errors.js';
import { summarizableContentQualities } from '../../catalog/index.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Cursor = { v: 1; markedAt: string; id: string };
function decodeCursor(value: string): Cursor {
  try {
    if (!/^[A-Za-z0-9_-]{1,1024}$/.test(value)) throw new Error();
    const c = JSON.parse(Buffer.from(value, 'base64url').toString()) as Cursor;
    if (c.v !== 1 || typeof c.id !== 'string' || !uuidPattern.test(c.id) || typeof c.markedAt !== 'string' || c.markedAt.startsWith('0000-') || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(c.markedAt) || !Number.isFinite(Date.parse(c.markedAt)) || new Date(c.markedAt).toISOString().slice(0, 23) !== c.markedAt.slice(0, 23)) throw new Error();
    return c;
  } catch { throw new InvalidRequest('Invalid cursor'); }
}

export type OutboxState = 'none' | 'marked' | 'done';

/**
 * SQL (over `a` = articles) that is true while a marked article's summary can still come: a summary request is
 * queued or running, or none was made since the marking and the text is summarizable or still being prepared
 * (or not yet asked for). Without a summary the article is held back until this turns false.
 */
const summaryPending = `not exists (select 1 from article_summaries sm where sm.article_id = a.id) and (
  exists (select 1 from processing_tasks t where t.article_id = a.id and t.action = 'summary' and t.state in ('queued', 'running'))
  or (not exists (select 1 from processing_tasks t where t.article_id = a.id and t.action = 'summary' and t.created_at >= a.outbox_marked_at) and (
    exists (select 1 from article_contents c where c.article_id = a.id and c.revision = a.content_revision and c.quality = any($QUALITIES::text[]))
    or exists (select 1 from processing_tasks t where t.article_id = a.id and t.action = 'prepare'
      and t.state in ('waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input'))
    or (not exists (select 1 from article_contents c where c.article_id = a.id)
      and not exists (select 1 from processing_tasks t where t.article_id = a.id and t.action = 'prepare')
      and a.kind in ('article', 'video') and a.url is not null))))`;

export class OutboxStore {
  constructor(private readonly pool: pg.Pool) {}

  /** Marks or unmarks one article. Marking again after `done` starts a new round. */
  async mark(id: string, marked: boolean): Promise<OutboxState | 'not_found'> {
    const next: OutboxState = marked ? 'marked' : 'none';
    const result = await this.pool.query<{ outbox_state: OutboxState }>(`update articles set outbox_state = $2,
        outbox_marked_at = case when $2 = 'marked' then case when outbox_state = 'marked' then outbox_marked_at else clock_timestamp() end else null end
      where id = $1::uuid returning outbox_state`, [id, next]);
    return result.rows[0]?.outbox_state ?? 'not_found';
  }

  async acknowledge(articleIds: string[]) {
    const ids = [...new Set(articleIds.map(id => id.toLowerCase()))];
    // Reimports lock in feed order; retry the entire transaction if PostgreSQL
    // chooses this acknowledgement as the deadlock victim.
    for (let attempt = 0; ; attempt++) {
      const client = await this.pool.connect();
      try {
        await client.query('begin');
        // UUID order prevents deadlocks between acknowledgement batches.
        const rows = await client.query<{ id: string; outbox_state: string }>('select id, outbox_state from articles where id = any($1::uuid[]) order by id for update', [ids]);
        const states = new Map(rows.rows.map(row => [row.id, row.outbox_state]));
        const confirmed: string[] = [], alreadyConfirmed: string[] = [];
        const rejected: { id: string; code: string }[] = [];
        for (const id of ids) {
          const state = states.get(id);
          if (state === 'marked') confirmed.push(id);
          else if (state === 'done') alreadyConfirmed.push(id);
          else rejected.push({ id, code: state ? 'NOT_MARKED' : 'NOT_FOUND' });
        }
        if (confirmed.length) await client.query("update articles set outbox_state = 'done' where id = any($1::uuid[])", [confirmed]);
        await client.query('commit');
        return { confirmed, alreadyConfirmed, rejected };
      } catch (error) {
        await client.query('rollback');
        if (attempt >= 2 || !(error instanceof Error) || !('code' in error) || error.code !== '40P01') throw error;
      } finally { client.release(); }
    }
  }

  /** Acknowledge one observed generation only while its bookmark and exact summary still exist. */
  async acknowledgeConditional(id: string, markedAt: string, summaryText: string) {
    for (let attempt = 0; ; attempt++) {
      const client = await this.pool.connect();
      try {
        await client.query('begin');
        const article = await client.query<{ state: OutboxState; markedAt: string | null }>(`select outbox_state as state,
          to_char(outbox_marked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "markedAt"
          from articles where id = $1::uuid for update`, [id]);
        const row = article.rows[0];
        let status: 'confirmed' | 'already_confirmed' | 'not_found' | 'not_marked' | 'stale' | 'not_bookmarked' | 'summary_changed';
        if (!row) status = 'not_found';
        else if (row.markedAt !== markedAt) status = 'stale';
        else if (row.state === 'done') status = 'already_confirmed';
        else if (row.state !== 'marked') status = 'not_marked';
        else {
          // Lock the actual bookmark row: an archive concurrent with this transaction must serialize.
          const bookmark = await client.query<{ archived_at: Date | null }>('select archived_at from reading_list_items where article_id = $1::uuid for update', [id]);
          if (!bookmark.rows[0] || bookmark.rows[0].archived_at !== null) status = 'not_bookmarked';
          else {
            const summary = await client.query<{ text: string }>('select text from article_summaries where article_id = $1::uuid for update', [id]);
            if (!summaryText.trim() || summary.rows[0]?.text !== summaryText) status = 'summary_changed';
            else {
              await client.query("update articles set outbox_state = 'done' where id = $1::uuid", [id]);
              status = 'confirmed';
            }
          }
        }
        await client.query('commit');
        return { status };
      } catch (error) {
        await client.query('rollback');
        if (attempt >= 2 || !(error instanceof Error) || !('code' in error) || error.code !== '40P01') throw error;
      } finally { client.release(); }
    }
  }

  /**
   * Marked articles ready for pick-up, oldest marking first. With summaries enabled, an article waits until its
   * summary exists or can no longer come (request failed, text missing or unusable); `waiting` counts those held back.
   * Filters (also applied to `waiting`): `readingList` true/false keeps only articles with/without an active bookmark,
   * `read` only read or unread ones.
   */
  async list(limit: number, cursor: string | undefined, summariesEnabled: boolean, filter: { readingList?: boolean | undefined; read?: 'read' | 'unread' | 'all' } = {}) {
    const anchor = cursor ? decodeCursor(cursor) : null;
    const bookmark = (filter.readingList === undefined ? '' : ` and ${filter.readingList ? '' : 'not '}exists (select 1 from reading_list_items r where r.article_id = a.id and r.archived_at is null)`)
      + (filter.read === 'read' ? ' and a.is_read' : filter.read === 'unread' ? ' and not a.is_read' : '');
    const pending = summariesEnabled ? summaryPending.replace('$QUALITIES', '$4') : 'false';
    const params = [anchor?.markedAt ?? null, anchor?.id ?? null, limit + 1, ...(summariesEnabled ? [summarizableContentQualities] : [])];
    const result = await this.pool.query(`select a.id, a.url, a.title, a.source_id as "sourceId", s.title as "sourceTitle", a.author,
      a.published_at as "publishedAt", a.imported_at as "importedAt", a.kind,
      to_char(a.outbox_marked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "markedAt",
      c.text as "contentText", c.quality as "contentQuality", c.limitation as "contentLimitation", c.failure_code as "contentFailureCode", c.source_url as "contentSourceUrl", c.captured_at as "contentCapturedAt",
      fc.text as "formattedText",
      sm.text as "summaryText", sm.limitation as "summaryLimitation", sm.content_revision as "summaryRevision", a.content_revision as "contentRevision",
      (select t.error_code from processing_tasks t where t.article_id = a.id and t.action = 'summary' and t.state <> 'succeeded' and t.created_at >= a.outbox_marked_at order by t.generation desc limit 1) as "summaryFailure"
      from articles a left join sources s on s.id = a.source_id left join article_contents c on c.article_id = a.id
      left join article_formatted_contents fc on fc.article_id = a.id and fc.content_revision = a.content_revision
      left join article_summaries sm on sm.article_id = a.id
      where a.outbox_state = 'marked'${bookmark} and not (${pending}) and ($1::timestamptz is null or (a.outbox_marked_at, a.id) > ($1::timestamptz, $2::uuid))
      order by a.outbox_marked_at, a.id limit $3`, params);
    const waiting = summariesEnabled ? Number((await this.pool.query<{ n: number }>(`select count(*)::int as n from articles a where a.outbox_state = 'marked'${bookmark} and (${summaryPending.replace('$QUALITIES', '$1')})`, [summarizableContentQualities])).rows[0]?.n ?? 0) : 0;
    const rows = result.rows; const page = rows.slice(0, limit); const last = page.at(-1);
    return {
      items: page.map(row => ({ id: row.id, url: row.url, title: row.title, sourceId: row.sourceId, sourceTitle: row.sourceTitle, author: row.author, publishedAt: row.publishedAt, importedAt: row.importedAt, kind: row.kind, markedAt: row.markedAt,
        content: { status: row.contentText === null ? 'missing' : row.contentLimitation || row.contentFailureCode || row.contentQuality !== 'usable' ? 'limited' : 'available', text: row.contentText, formattedText: row.formattedText ?? null, quality: row.contentQuality, limitation: row.contentLimitation, failureCode: row.contentFailureCode, sourceUrl: row.contentSourceUrl, capturedAt: row.contentCapturedAt },
        summary: row.summaryText === null
          ? { status: 'missing', text: null, failureCode: row.summaryFailure ?? null }
          : { status: row.summaryLimitation || row.summaryRevision !== row.contentRevision ? 'limited' : 'available', text: row.summaryText, failureCode: null } })),
      nextCursor: rows.length > limit && last ? Buffer.from(JSON.stringify({ v: 1, markedAt: last.markedAt, id: last.id })).toString('base64url') : null,
      waiting,
    };
  }

  /**
   * Marked articles whose summary has to be asked for (worker sweep): text summarizable, no summary, no summary request
   * since the marking; or no text and no preparation yet. One summary request per marking, so failures do not loop.
   */
  async needingWork(limit = 20): Promise<{ summarize: string[]; prepare: string[] }> {
    const { rows } = await this.pool.query<{ id: string; ready: boolean }>(`select a.id,
        exists (select 1 from article_contents c where c.article_id = a.id and c.revision = a.content_revision and c.quality = any($1::text[])) as ready
      from articles a where a.outbox_state = 'marked'
        and not exists (select 1 from article_summaries sm where sm.article_id = a.id)
        and not exists (select 1 from processing_tasks t where t.article_id = a.id and t.action = 'summary' and (t.created_at >= a.outbox_marked_at or t.state in ('queued', 'running')))
        and (exists (select 1 from article_contents c where c.article_id = a.id and c.revision = a.content_revision and c.quality = any($1::text[]))
          or (not exists (select 1 from article_contents c where c.article_id = a.id) and not exists (select 1 from processing_tasks t where t.article_id = a.id and t.action = 'prepare')
            and a.kind in ('article', 'video') and a.url is not null))
      order by a.outbox_marked_at limit $2`, [summarizableContentQualities, limit]);
    return { summarize: rows.filter(row => row.ready).map(row => row.id), prepare: rows.filter(row => !row.ready).map(row => row.id) };
  }
}
