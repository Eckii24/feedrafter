import { expect, it, vi } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { FormattingJobs, requestNextFormatting } from '../../src/server/modules/summaries/infra/formatting-jobs.js';
import { requestNextManualSummary, SummaryJobs, SummaryRequests } from '../../src/server/modules/summaries/infra/summary-jobs.js';
import { prepareBookmarkedArticle } from '../../src/server/modules/enrichment/infra/explicit-article-processing.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';
import type { VerifiedModel } from '../../src/server/kernel/ai/request-model.js';

const generator: VerifiedModel = { model: { provider: 'fixture', model: 'fixture' }, limits: { contextTokens: 500_000, outputTokens: 100, framingTokens: 10 }, countTokens: value => Buffer.byteLength(value) };
const text = Array.from({ length: 12 }, (_, i) => `Absatz ${i} erklärt ausführlich, warum Datenbanken Sicherungen brauchen.`).join(' ');

it('formats bookmarked articles once per revision, retries only undispatched failures, and feeds the summary', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    const { rows: [context] } = await pool.query("insert into import_contexts(instance, account) values ('test', 'account') returning id");
    const article = async (id: string, kind = 'freshrss', bookmarked = true) => {
      const ctx = kind === 'manual' ? (await pool.query("insert into import_contexts(kind, instance, account) values ('manual', 'local', 'reading-list') on conflict do nothing returning id")).rows[0]?.id
        ?? (await pool.query("select id from import_contexts where kind = 'manual'")).rows[0].id : context.id;
      const { rows: [row] } = await pool.query("insert into articles(context_id, freshrss_id, title, url, imported_at, content_revision) values ($1, $2, $2, 'https://example.com/' || $2, now(), 1) returning id", [ctx, id]);
      await pool.query("insert into article_contents(article_id, revision, text, quality, captured_at) values ($1, 1, $2, 'usable', now())", [row.id, text]);
      if (bookmarked) await pool.query("insert into reading_list_items(article_id, added_via) values ($1, 'article')", [row.id]);
      return row.id as string;
    };
    const bookmarked = await article('bookmarked');
    const plain = await article('plain', 'freshrss', false);
    const formatTasks = async (id: string) => (await pool.query("select state, error_code, result from processing_tasks where article_id = $1 and action = 'format' order by generation", [id])).rows;

    // One request per bookmarked article and revision; unbookmarked articles are never formatted.
    const taskId = await requestNextFormatting(db);
    expect(taskId).toBeTruthy();
    expect(await requestNextFormatting(db)).toBeNull();
    expect(await formatTasks(plain)).toEqual([]);

    const generate = vi.fn<AiPort['generate']>(async request => ({ kind: 'completed', value: { text: `## Sicherungen\n\n${(JSON.parse(request.user) as { text: string }).text}`, usage: null } }));
    const summaries = new SummaryRequests(db);
    const jobs = new FormattingJobs(db, { generate }, () => generator, summaries);
    expect(await jobs.execute(taskId!)).toBe('succeeded');
    // Background work: the automatic budget, never the interactive one.
    expect(generate.mock.calls.every(([, options]) => options.bucket === 'automatic')).toBe(true);
    expect((await pool.query('select content_revision, model, text from article_formatted_contents where article_id = $1', [bookmarked])).rows).toEqual([{ content_revision: 1, model: 'fixture/fixture', text: `## Sicherungen\n\n${text}` }]);
    // No summary existed, so one is requested; it reads the formatted text.
    const [summaryTask] = (await pool.query("select id, state, result from processing_tasks where article_id = $1 and action = 'summary'", [bookmarked])).rows;
    expect(summaryTask).toMatchObject({ state: 'queued', result: { origin: 'automatic' } });
    const summarize = vi.fn<AiPort['generate']>(async () => ({ kind: 'completed', value: { text: 'Kurz: Sicherungen.', usage: null } }));
    expect(await new SummaryJobs(db, { generate: summarize }, () => generator).execute(summaryTask.id)).toBe('succeeded');
    expect(JSON.parse(summarize.mock.calls[0]![0].user).content).toBe(`## Sicherungen\n\n${text}`);

    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [] });
    try {
      const content = (await app.inject({ url: `/api/v1/articles/${bookmarked}/content`, headers: { host: 'localhost:3000' } })).json();
      expect(content).toMatchObject({ status: 'available', text, formatted: { text: `## Sicherungen\n\n${text}`, current: true, model: 'fixture/fixture' }, formatting: { state: 'succeeded', errorCode: null } });
      expect((await app.inject({ url: `/api/v1/articles/${plain}/content`, headers: { host: 'localhost:3000' } })).json()).toMatchObject({ formatted: null, formatting: null });
    } finally { await app.close(); }

    // A failure before dispatch is asked again after a pause; an unfaithful answer is final for that revision.
    const paused = await article('paused');
    const pausedTask = await requestNextFormatting(db);
    expect(await new FormattingJobs(db, { generate: async () => ({ kind: 'paused_budget', reason: 'daily' }) as never }, () => generator).execute(pausedTask!)).toBe('budget_exhausted');
    expect(await requestNextFormatting(db)).toBeNull();
    // The used-up budget pauses the whole backlog, not only this article.
    const waiting = await article('waiting');
    expect(await requestNextFormatting(db)).toBeNull();
    // More requests granted for today ("+N für heute") lift the pause at once.
    await pool.query("update budget_settings set extra_granted_at = now() + interval '1 second' where bucket = 'automatic'");
    const resumed = await requestNextFormatting(db, new Date(Date.now() + 2000));
    expect(resumed).toBeTruthy();
    await pool.query('delete from processing_tasks where id = $1', [resumed]);
    await pool.query("update budget_settings set extra_granted_at = null where bucket = 'automatic'");
    // A used-up budget waits for the next UTC day, not just for the pause.
    const endedAt = (await pool.query("select ended_at from processing_tasks where article_id = $1 and action = 'format'", [paused])).rows[0].ended_at as Date;
    const sameDay = new Date(Math.min(endedAt.getTime() + 16 * 60_000, Date.UTC(endedAt.getUTCFullYear(), endedAt.getUTCMonth(), endedAt.getUTCDate(), 23, 59)));
    if (sameDay.getTime() > endedAt.getTime() + 15 * 60_000) expect(await requestNextFormatting(db, sameDay)).toBeNull();
    expect(await requestNextFormatting(db, new Date(Date.UTC(endedAt.getUTCFullYear(), endedAt.getUTCMonth(), endedAt.getUTCDate() + 1, 0, 1)))).toBeTruthy();
    expect((await formatTasks(paused)).map(task => task.state)).toEqual(['failed', 'queued']);
    await pool.query('delete from reading_list_items where article_id = $1', [waiting]);
    await pool.query("delete from processing_tasks where article_id = $1 and state = 'queued'", [paused]);
    await pool.query("update processing_tasks set error_code = 'unfaithful_format_output' where article_id = $1 and action = 'format'", [paused]);
    expect(await requestNextFormatting(db, new Date(Date.now() + 60 * 60_000))).toBeNull();

    // A new content revision is formatted again; publishing an outdated candidate is refused.
    await pool.query("update article_contents set revision = 2 where article_id = $1", [bookmarked]);
    await pool.query("update articles set content_revision = 2 where id = $1", [bookmarked]);
    const second = await requestNextFormatting(db);
    expect(await formatTasks(bookmarked)).toHaveLength(2);
    const slow = new FormattingJobs(db, { generate: async request => {
      await pool.query("update article_contents set revision = 3 where article_id = $1", [bookmarked]);
      await pool.query("update articles set content_revision = 3 where id = $1", [bookmarked]);
      return { kind: 'completed', value: { text: (JSON.parse(request.user) as { text: string }).text, usage: null } };
    } }, () => generator);
    expect(await slow.execute(second!)).toBe('stale_basis');
    expect((await pool.query('select content_revision from article_formatted_contents where article_id = $1', [bookmarked])).rows).toEqual([{ content_revision: 1 }]);
  } finally { await database.dispose(); }
}, 90000);

it('holds back the automatic summary of a bookmarked manual article until formatting is done or failed', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    const { rows: [context] } = await pool.query("insert into import_contexts(kind, instance, account) values ('manual', 'local', 'reading-list') returning id");
    const { rows: [row] } = await pool.query("insert into articles(context_id, freshrss_id, title, url, imported_at, content_revision) values ($1, 'm', 'M', 'https://example.com/m', now(), 1) returning id", [context.id]);
    await pool.query("insert into article_contents(article_id, revision, text, quality, captured_at) values ($1, 1, $2, 'usable', now())", [row.id, text]);
    await pool.query("insert into processing_tasks(article_id, action, state, created_at, updated_at) values ($1, 'category', 'succeeded', now(), now())", [row.id]);
    await pool.query("insert into reading_list_items(article_id, added_via) values ($1, 'url')", [row.id]);
    const summaryTasks = async () => (await pool.query("select count(*)::int n from processing_tasks where article_id = $1 and action = 'summary'", [row.id])).rows[0].n;
    await requestNextManualSummary(db);
    expect(await summaryTasks()).toBe(0);
    const taskId = await requestNextFormatting(db);
    await pool.query("update processing_tasks set state = 'failed', error_code = 'unfaithful_format_output', ended_at = now() where id = $1", [taskId]);
    await requestNextManualSummary(db);
    expect(await summaryTasks()).toBe(1);
  } finally { await database.dispose(); }
}, 60000);

it('a new bookmark asks for the text: explicit preparation, or takes over a waiting automatic one', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    const { rows: [context] } = await pool.query("insert into import_contexts(instance, account) values ('test', 'account') returning id");
    const article = async (id: string) => (await pool.query("insert into articles(context_id, freshrss_id, title, url, imported_at) values ($1, $2, $2, 'https://example.com/' || $2, now()) returning id", [context.id, id])).rows[0].id as string;
    const fresh = await article('fresh');
    const waiting = await article('waiting');
    const running = await article('running');
    await pool.query(`insert into processing_tasks(article_id, action, generation, state, result, created_at, updated_at) values
      ($1, 'prepare', 1, 'paused_budget', '{"automaticImport":{"version":1}}', now(), now()), ($2, 'prepare', 1, 'running', '{"automaticImport":{"version":1}}', now(), now())`, [waiting, running]);
    for (const id of [fresh, waiting, running]) await prepareBookmarkedArticle({ db }, id);
    const tasks = (await pool.query("select a.freshrss_id, t.state, t.result from processing_tasks t join articles a on a.id = t.article_id order by a.freshrss_id")).rows;
    expect(tasks).toEqual([
      { freshrss_id: 'fresh', state: 'queued', result: { explicitPreparation: { version: 1 } } },
      { freshrss_id: 'running', state: 'running', result: { automaticImport: { version: 1 } } },
      { freshrss_id: 'waiting', state: 'queued', result: { explicitPreparation: { version: 1 } } },
    ]);
    // The bookmark route asks once per new bookmark; a failing request does not fail the bookmark.
    const prepareBookmark = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);
    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [], prepareBookmark });
    try {
      const save = () => app.inject({ method: 'POST', url: `/api/v1/articles/${fresh}/reading-list`, headers: { host: 'localhost:3000' }, payload: {} });
      expect((await save()).statusCode).toBe(200);
      expect((await save()).json()).toMatchObject({ reused: true });
      expect(prepareBookmark).toHaveBeenCalledExactlyOnceWith(fresh);
    } finally { await app.close(); }
  } finally { await database.dispose(); }
}, 60000);
