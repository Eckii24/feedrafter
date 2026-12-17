import { createHash } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import type { Database } from '../../../kernel/db/client.js';
import { InvalidRequest } from '../../../kernel/http/errors.js';
import { articleHasFeedback, articleInNativeReadingList, articleDurationSeconds, articleKarakeepState, articleReadingListState } from './reader-store.js';
import { fallbackCategoryId } from '../../../../shared/taxonomy.js';
import { bandRange, parseGroupKey, scoreBands, type GroupBy, type ScoreBand } from '../../../../shared/grouping.js';
import { articles, articleScores, articleSearch, articleSummaries, articleTags, categories, importContexts, scoreDefinitions, sources as sourceTable, tags as tagTable } from '../../../kernel/db/schema/index.js';

export interface ReaderQuery {
  read: 'unread' | 'read' | 'all'; sort: 'date' | 'title' | 'score'; direction: 'asc' | 'desc'; limit: number;
  source?: string; kind?: 'article' | 'video'; title?: string; cursor?: string; scoreId?: string; favorite?: boolean; feedback?: boolean;
  tag?: string; category?: string; summary?: boolean;
  /** true: only bookmarked articles; false: only articles without a bookmark. */
  readingList?: boolean;
  /** Only articles whose value of score `minScoreId` is at least `minScore` (both or neither). */
  minScoreId?: string; minScore?: number;
  /** Only articles published (or imported) within the last this many days. */
  since?: number;
  /** Full-text search over title, summary and text: every word must occur (as a word prefix); `-word` excludes. */
  q?: string;
  /** Skips this many matching articles; an alternative to `cursor` for jumping to a page (e.g. the last one). */
  offset?: number;
  /** Restricts the list to one group of a grouped reader; see `groupKeyPattern`. */
  group?: string;
  /** IANA time zone of day groups (`by=day`, `group=day:…`); UTC when absent. */
  tz?: string;
}
type Cursor = { v: 1; fingerprint: string; date: string; id: string; title: string | null }
  | { v: 2; fingerprint: string; date: string; id: string; titleHash: string | null }
  | { v: 3; fingerprint: string; date: string; id: string; score: number | null };
/** Invalid reader cursor, filter or sort combination. */
export class InvalidCursor extends InvalidRequest {}
const dateKey = sql`coalesce(${articles.publishedAt}, ${articles.importedAt})`;
const titleKey = sql`lower(${articles.title})`;
/** The distinct IDs of a comma-separated filter value, sorted so the cursor fingerprint ignores their order. */
function idList(value: string | undefined): string[] {
  return value ? [...new Set(value.toLowerCase().split(','))].sort() : [];
}
const uuids = (ids: string[]) => sql`(${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})`;
const articleHasSummary = sql<boolean>`exists (select 1 from ${articleSummaries} where ${articleSummaries.articleId} = ${articles.id})`;
function fingerprint(query: ReaderQuery): string {
  return createHash('sha256').update(JSON.stringify([query.read, query.sort, query.direction, idList(query.source).join(',') || null, query.kind ?? null, query.title ?? null, ...(query.sort === 'score' || query.scoreId ? [query.scoreId ?? null] : []), ...(query.favorite ? ['favorite'] : []), ...(query.feedback === undefined ? [] : ['feedback', query.feedback]), ...(query.tag ? ['tag', idList(query.tag).join(',')] : []), ...(query.category ? ['category', idList(query.category).join(',')] : []), ...(query.summary === undefined ? [] : ['summary', query.summary]), ...(query.group ? ['group', query.group.toLowerCase()] : []), ...(query.group?.startsWith('day:') ? ['tz', query.tz ?? 'UTC'] : []), ...(query.readingList === undefined ? [] : ['readingList', query.readingList]), ...(query.minScoreId ? ['minScore', query.minScoreId.toLowerCase(), query.minScore ?? null] : []), ...(query.since ? ['since', query.since] : []), ...(query.q ? ['q', searchQuery(query.q)] : [])])).digest('hex');
}
function decode(value: string, query: ReaderQuery): Cursor {
  try {
    if (!/^[A-Za-z0-9_-]{1,4096}$/.test(value)) throw new Error();
    const c: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!c || typeof c !== 'object') throw new Error();
    const x = c as Record<string, unknown>;
    if (x.fingerprint !== fingerprint(query) || typeof x.date !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(x.date) || !Number.isFinite(Date.parse(x.date)) || typeof x.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x.id)) throw new Error();
    if (x.v === 1) {
      if (!(x.title === null || typeof x.title === 'string')) throw new Error();
    } else if (x.v === 2) {
      if (query.sort !== 'title' || !(x.titleHash === null || (typeof x.titleHash === 'string' && /^[0-9a-f]{64}$/.test(x.titleHash)))) throw new Error();
    } else if (x.v === 3) {
      if (query.sort !== 'score' || !(x.score === null || (typeof x.score === 'number' && Number.isFinite(x.score) && x.score >= 0 && x.score <= 100))) throw new Error();
    } else throw new Error();
    if ((query.sort === 'score') !== (x.v === 3)) throw new Error();
    if (new Date(x.date as string).toISOString().slice(0, 23) !== (x.date as string).slice(0, 23)) throw new Error();
    return x as Cursor;
  } catch { throw new InvalidCursor('Invalid cursor'); }
}
function titleHash(title: string | null): string | null {
  return title === null ? null : createHash('sha256').update(title).digest('hex');
}
/** Articles matching a filter (no sort, cursor or grouping). */
export async function countReaderArticles(db: Pick<Database, 'execute'>, query: Omit<FilterQuery, 'group'>): Promise<number> {
  const predicates = filterPredicates(query);
  const counted = await db.execute(sql`select count(*)::int as total from ${articles} ${predicates.length ? sql`where ${sql.join(predicates, sql` and `)}` : sql``}`);
  return Number(counted.rows[0]?.total ?? 0);
}

export async function listReaderArticles(db: Database, query: ReaderQuery) {
  if (query.sort === 'score') return db.transaction(tx => listReaderArticlesInTransaction(tx, query));
  return listReaderArticlesInTransaction(db, query);
}
async function listReaderArticlesInTransaction(db: Pick<Database, 'execute'>, query: ReaderQuery) {
  if (query.sort === 'score') {
    if (!query.scoreId) throw new InvalidCursor('Score ID required');
    const definition = await db.execute(sql`select 1 from ${scoreDefinitions} where ${scoreDefinitions.id} = ${query.scoreId}::uuid and ${scoreDefinitions.active} and ${scoreDefinitions.deletedAt} is null for share`);
    if (!definition.rows.length) throw new InvalidCursor('Invalid score ID');
  } else if (query.scoreId) throw new InvalidCursor('Score ID requires score sort');
  if (query.group?.startsWith('day:')) await checkTimeZone(db, query.tz);
  const predicates = filterPredicates(query);
  if (query.cursor && query.offset) throw new InvalidCursor('Cursor and offset cannot be combined');
  // All matches, before the cursor narrows the predicates: the reader shows "page x of y".
  const counted = await db.execute(sql`select count(*)::int as total from ${articles} ${predicates.length ? sql`where ${sql.join(predicates, sql` and `)}` : sql``}`);
  const total = Number(counted.rows[0]?.total ?? 0);
  if (query.cursor) {
    const c = decode(query.cursor, query);
    const tie = sql`(${dateKey} < ${c.date}::timestamptz or (${dateKey} = ${c.date}::timestamptz and ${articles.id} < ${c.id}::uuid))`;
    if (query.sort === 'date') predicates.push(query.direction === 'desc' ? tie : sql`(${dateKey} > ${c.date}::timestamptz or (${dateKey} = ${c.date}::timestamptz and ${articles.id} < ${c.id}::uuid))`);
    else if (query.sort === 'score') {
      if (c.v !== 3) throw new InvalidCursor('Invalid cursor');
      if (c.score === null) predicates.push(sql`${articleScores.value} is null and ${tie}`);
      else {
        const compared = query.direction === 'asc' ? sql`${articleScores.value} > ${c.score}` : sql`${articleScores.value} < ${c.score}`;
        predicates.push(sql`(${articleScores.value} is null or ${compared} or (${articleScores.value} = ${c.score} and ${tie}))`);
      }
    } else {
      if (c.v === 3) throw new InvalidCursor('Invalid cursor');
      let title: string | null;
      if (c.v === 1) title = c.title;
      else {
        // Recover the full SQL sort key without placing an unbounded title in the cursor.
        const anchor = await db.execute(sql`select ${titleKey} as title from ${articles} where ${articles.id} = ${c.id}::uuid`);
        if (anchor.rows.length !== 1) throw new InvalidCursor('Invalid cursor');
        title = anchor.rows[0]!.title as string | null;
        if (titleHash(title) !== c.titleHash) throw new InvalidCursor('Invalid cursor');
      }
      if (title === null) predicates.push(sql`${titleKey} is null and ${tie}`);
      else {
        const compared = query.direction === 'asc' ? sql`${titleKey} > ${title}` : sql`${titleKey} < ${title}`;
        predicates.push(sql`(${titleKey} is null or ${compared} or (${titleKey} = ${title} and ${tie}))`);
      }
    }
  }
  const order = query.sort === 'date'
    ? (query.direction === 'asc' ? sql`${dateKey} asc, ${articles.id} desc` : sql`${dateKey} desc, ${articles.id} desc`)
    : query.sort === 'score'
      ? (query.direction === 'asc' ? sql`${articleScores.value} asc nulls last, ${dateKey} desc, ${articles.id} desc` : sql`${articleScores.value} desc nulls last, ${dateKey} desc, ${articles.id} desc`)
      : (query.direction === 'asc' ? sql`${titleKey} asc nulls last, ${dateKey} desc, ${articles.id} desc` : sql`${titleKey} desc nulls last, ${dateKey} desc, ${articles.id} desc`);
  const where = predicates.length ? sql`where ${sql.join(predicates, sql` and `)}` : sql``;
  const scoreJoin = query.sort === 'score' ? sql`left join ${articleScores} on ${articleScores.articleId} = ${articles.id} and ${articleScores.scoreId} = ${query.scoreId}::uuid` : sql``;
  const scoreValue = query.sort === 'score' ? sql`${articleScores.value}` : sql`null::float8`;
  const result = await db.execute(sql`select ${articles.id} as id, ${articles.contextId} as "contextId", ${importContexts.kind} as origin, ${articles.freshrssId} as "freshrssId", ${articles.sourceId} as "sourceId", ${articles.title} as title, ${articles.url} as url, ${articles.author} as author, ${articles.publishedAt} as "publishedAt", ${articles.importedAt} as "importedAt", ${articles.kind} as kind, ${articles.isRead} as "isRead", ${articles.isFavorite} as "isFavorite", ${articles.outboxState} as "outboxState", ${articleHasSummary} as "hasSummary", ${articleHasFeedback} as "hasFeedback", ${articleKarakeepState} as "karakeepState", ${articleReadingListState} as "readingListState", ${articleDurationSeconds} as "durationSeconds", to_char(${dateKey} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "cursorDate", ${titleKey} as "cursorTitle", ${scoreValue} as "scoreValue", ${categories.id} as "categoryId", ${categories.label} as "categoryLabel" from ${articles} join ${importContexts} on ${importContexts.id} = ${articles.contextId} ${scoreJoin} left join ${categories} on ${categories.id} = ${articles.categoryId} ${where} order by ${order} limit ${query.limit + 1}${query.offset ? sql` offset ${query.offset}` : sql``}`);
  const rows = result.rows as Array<Record<string, unknown> & { id: string; cursorDate: string; cursorTitle: string | null; scoreValue: number | null; categoryId: string | null; categoryLabel: string | null }>;
  const more = rows.length > query.limit;
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  const nextCursor = more && last ? Buffer.from(JSON.stringify(query.sort === 'title'
    ? { v: 2, fingerprint: fingerprint(query), date: last.cursorDate, id: last.id, titleHash: titleHash(last.cursorTitle) }
    : query.sort === 'score' ? { v: 3, fingerprint: fingerprint(query), date: last.cursorDate, id: last.id, score: last.scoreValue }
    : { v: 1, fingerprint: fingerprint(query), date: last.cursorDate, id: last.id, title: null })).toString('base64url') : null;
  const items = page.map(row => ({ id: row.id, contextId: row.contextId, origin: row.origin, freshrssId: row.freshrssId, sourceId: row.sourceId, title: row.title, url: row.url, author: row.author, publishedAt: row.publishedAt, importedAt: row.importedAt, kind: row.kind, isRead: row.isRead, isFavorite: row.isFavorite, outboxState: row.outboxState, hasSummary: row.hasSummary, hasFeedback: row.hasFeedback, karakeepState: row.karakeepState, readingListState: row.readingListState, durationSeconds: row.durationSeconds, scoreValue: row.scoreValue, category: row.categoryId === null ? null : { id: row.categoryId, label: row.categoryLabel }, preparation: 'unavailable' }));
  return { items, nextCursor, total };
}

/**
 * The tsquery of a search text: words (letters and digits) as prefixes, all required; a leading `-` excludes a word.
 * Only word characters reach the query, so no input can change its syntax. Null when no required word is left.
 */
export function searchQuery(text: string): string | null {
  const terms = text.normalize('NFKC').toLowerCase().match(/-?[\p{L}\p{N}]+/gu)?.slice(0, 20) ?? [];
  const required = terms.filter(term => !term.startsWith('-')).map(term => `${term}:*`);
  const excluded = terms.filter(term => term.startsWith('-') && term.length > 1).map(term => `!${term.slice(1)}`);
  return required.length ? [...required, ...excluded].join(' & ') : null;
}

/** Filter conditions shared by the list and the group counts (everything except sort, cursor and limit). */
type FilterQuery = Pick<ReaderQuery, 'read' | 'favorite' | 'feedback' | 'summary' | 'tag' | 'category' | 'source' | 'kind' | 'title' | 'group' | 'tz' | 'readingList' | 'minScoreId' | 'minScore' | 'since' | 'q'>;
function filterPredicates(query: FilterQuery): SQL[] {
  const predicates: SQL[] = [];
  if (query.read !== 'all') predicates.push(sql`${articles.isRead} = ${query.read === 'read'}`);
  if (query.favorite) predicates.push(sql`${articles.isFavorite}`);
  if (query.readingList !== undefined) predicates.push(query.readingList ? articleInNativeReadingList : sql`not ${articleInNativeReadingList}`);
  if (Boolean(query.minScoreId) !== (query.minScore !== undefined)) throw new InvalidCursor('minScore and minScoreId go together');
  if (query.minScoreId && query.minScore !== undefined) predicates.push(sql`${scoreOf(query.minScoreId)} >= ${query.minScore}`);
  if (query.since) predicates.push(sql`${dateKey} >= now() - make_interval(days => ${query.since})`);
  const search = query.q ? searchQuery(query.q) : null;
  if (search) predicates.push(sql`exists (select 1 from ${articleSearch} where ${articleSearch.articleId} = ${articles.id} and ${articleSearch.document} @@ to_tsquery('simple', ${search}))`);
  if (query.feedback !== undefined) predicates.push(sql`${articleHasFeedback} = ${query.feedback}`);
  if (query.summary !== undefined) predicates.push(sql`${articleHasSummary} = ${query.summary}`);
  // Within one filter the IDs are alternatives (OR); different filters narrow each other (AND).
  const tags = idList(query.tag), categoryIds = idList(query.category), sources = idList(query.source);
  if (tags.length) predicates.push(sql`exists (select 1 from ${articleTags} where ${articleTags.articleId} = ${articles.id} and ${articleTags.tagId} in ${uuids(tags)})`);
  if (categoryIds.length) predicates.push(sql`${articles.categoryId} in ${uuids(categoryIds)}`);
  if (sources.length) predicates.push(sql`${articles.sourceId} in ${uuids(sources)}`);
  if (query.kind) predicates.push(sql`${articles.kind} = ${query.kind}`);
  if (query.title) predicates.push(sql`${articles.title} ilike ${'%' + query.title.replace(/[\\%_]/g, '\\$&') + '%'} escape '\\'`);
  if (query.group) predicates.push(groupPredicate(query.group, query.tz ?? 'UTC'));
  return predicates;
}

/** Score value of one score for the current article, or null when it has none. */
const scoreOf = (scoreId: string) => sql`(select ${articleScores.value} from ${articleScores} where ${articleScores.articleId} = ${articles.id} and ${articleScores.scoreId} = ${scoreId}::uuid)`;

/** Values in one band of ten of a score (see `bandRange`), or without a value. */
function bandCondition(score: SQL, band: ScoreBand): SQL {
  if (band === 'none') return sql`${score} is null`;
  const [min, max] = bandRange(band);
  return sql.join([sql`${score} >= ${min}`, ...(max === null ? [] : [sql`${score} < ${max}`])], sql` and `);
}

/** Calendar day of the article date (published, else imported) in a time zone. */
const dayOf = (tz: string) => sql`(${dateKey} at time zone ${tz})::date`;

/** A time zone PostgreSQL does not know would fail the query; it is rejected as a bad request instead. */
async function checkTimeZone(db: Pick<Database, 'execute'>, tz: string | undefined): Promise<void> {
  if (!tz) return;
  const known = await db.execute(sql`select 1 from pg_timezone_names where name = ${tz} limit 1`);
  if (!known.rows.length) throw new InvalidCursor('Unknown time zone');
}

function groupPredicate(value: string, tz: string): SQL {
  const key = parseGroupKey(value);
  if (!key) throw new InvalidCursor('Invalid group');
  if (key.by === 'score') return bandCondition(scoreOf(key.scoreId), key.band);
  if (key.by === 'day') return sql`${dayOf(tz)} = ${key.day}::date`;
  if (key.by === 'tag') {
    const tagged = sql`exists (select 1 from ${articleTags} where ${articleTags.articleId} = ${articles.id}${key.id ? sql` and ${articleTags.tagId} = ${key.id}::uuid` : sql``})`;
    return key.id ? tagged : sql`not ${tagged}`;
  }
  const column = key.by === 'category' ? articles.categoryId : articles.sourceId;
  return key.id ? sql`${column} = ${key.id}::uuid` : sql`${column} is null`;
}

export type ReaderGroup = { key: string; id: string | null; label: string | null; count: number };
/** At most this many groups; tags can be numerous. The largest groups win, the rest is reported as truncated. */
export const MAX_READER_GROUPS = 200;

/**
 * Groups of the filtered list with their article counts, over the whole result (not one page). Category, source and
 * tag groups are ordered by label with the group without one (and the fallback category) last; an article with several tags counts in each.
 * Score groups are the bands of ten (90–100 first) and none, in that order, always all eleven. Day groups are the
 * calendar days of the article date in `tz`, newest first; when there are too many, the oldest are left out.
 */
export async function listReaderGroups(db: Pick<Database, 'execute'>, query: FilterQuery & { by: GroupBy; scoreId?: string }): Promise<{ items: ReaderGroup[]; truncated: boolean }> {
  if (query.by === 'day' || query.group?.startsWith('day:')) await checkTimeZone(db, query.tz);
  const predicates = filterPredicates(query);
  const where = predicates.length ? sql`where ${sql.join(predicates, sql` and `)}` : sql``;
  if (query.by === 'score') {
    if (!query.scoreId) throw new InvalidCursor('Score ID required');
    const definition = await db.execute(sql`select 1 from ${scoreDefinitions} where ${scoreDefinitions.id} = ${query.scoreId}::uuid and ${scoreDefinitions.active} and ${scoreDefinitions.deletedAt} is null`);
    if (!definition.rows.length) throw new InvalidCursor('Invalid score ID');
    const score = scoreOf(query.scoreId);
    const counts = sql.join(scoreBands.map(band => sql`count(*) filter (where ${bandCondition(score, band)})::int as ${sql.raw(`b_${band}`)}`), sql`, `);
    const result = await db.execute(sql`select ${counts} from ${articles} ${where}`);
    const row = result.rows[0] as Record<string, number>;
    return { items: scoreBands.map(band => ({ key: `score:${query.scoreId!.toLowerCase()}:${band}`, id: band, label: null, count: row[`b_${band}`] ?? 0 })), truncated: false };
  }
  const limit = MAX_READER_GROUPS + 1;
  if (query.by === 'day') {
    const day = dayOf(query.tz ?? 'UTC');
    const days = await db.execute(sql`select to_char(${day}, 'YYYY-MM-DD') as id, count(*)::int as count from ${articles} ${where} group by 1 order by 1 desc limit ${limit}`);
    const rows = days.rows as Array<{ id: string; count: number }>;
    return { items: rows.slice(0, MAX_READER_GROUPS).map(row => ({ key: `day:${row.id}`, id: row.id, label: null, count: row.count })), truncated: rows.length > MAX_READER_GROUPS };
  }
  const result = query.by === 'tag'
    ? await db.execute(sql`select * from (
        select ${tagTable.id}::text as id, ${tagTable.label} as label, count(*)::int as count from ${articles} join ${articleTags} on ${articleTags.articleId} = ${articles.id} join ${tagTable} on ${tagTable.id} = ${articleTags.tagId} ${where} group by ${tagTable.id}, ${tagTable.label}
        union all
        select null, null, count(*)::int from ${articles} ${predicates.length ? sql`${where} and` : sql`where`} not exists (select 1 from ${articleTags} where ${articleTags.articleId} = ${articles.id})
      ) groups where count > 0 order by count desc, lower(label) limit ${limit}`)
    : query.by === 'category'
      ? await db.execute(sql`select ${categories.id}::text as id, ${categories.label} as label, count(*)::int as count from ${articles} left join ${categories} on ${categories.id} = ${articles.categoryId} ${where} group by ${categories.id}, ${categories.label} order by count desc, lower(${categories.label}) limit ${limit}`)
      : await db.execute(sql`select ${sourceTable.id}::text as id, ${sourceTable.title} as label, count(*)::int as count from ${articles} left join ${sourceTable} on ${sourceTable.id} = ${articles.sourceId} ${where} group by ${sourceTable.id}, ${sourceTable.title} order by count desc, lower(${sourceTable.title}) limit ${limit}`);
  const rows = result.rows as Array<{ id: string | null; label: string | null; count: number }>;
  // Articles without a value and the fallback category ("Nicht zugeordnet") come after the named groups.
  const isLast = (id: string | null) => id === null || id === fallbackCategoryId;
  const kept = rows.slice(0, MAX_READER_GROUPS)
    .sort((a, b) => Number(isLast(a.id)) - Number(isLast(b.id)) || (a.label ?? '').localeCompare(b.label ?? '', 'de', { sensitivity: 'base' }));
  return { items: kept.map(row => ({ key: `${query.by}:${row.id ?? 'none'}`, id: row.id, label: row.label, count: row.count })), truncated: rows.length > MAX_READER_GROUPS };
}
