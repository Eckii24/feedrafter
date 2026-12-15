import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { runNextManualSource } from '../../src/server/modules/feeds/infra/manual-sources.js';
import { SourceIcons } from '../../src/server/modules/feeds/infra/source-icon-store.js';
import { runNextExplicitPreparation } from '../../src/server/modules/enrichment/infra/explicit-article-processing.js';
import type { PublicWeb } from '../../src/server/kernel/net/public-web.js';

const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

it('gives manual articles their page title and a per-site (YouTube: per-channel) source with its favicon, once', async () => {
  const database = await createUsageDatabase();
  const { pool } = database;
  try {
    await migrateDatabase(pool);
    const { rows: [context] } = await pool.query("insert into import_contexts(kind, instance, account) values ('manual', 'local', 'reading-list') returning id");
    const { rows: [manual] } = await pool.query("insert into sources(context_id, external_feed_id, title) values ($1, 'manual', 'Manuell hinzugefügt') returning id", [context.id]);
    const add = async (id: string, url: string, title = url) => (await pool.query('insert into articles(context_id, source_id, freshrss_id, title, url, imported_at) values ($1, $2, $3, $4, $5, now()) returning id', [context.id, manual.id, id, title, url])).rows[0].id as string;
    const blog = await add('a', 'https://www.blog.example/post');
    const second = await add('b', 'https://blog.example/other', 'Titel aus Karakeep');
    const video = await add('c', 'https://youtu.be/dQw4w9WgXcQ');
    const broken = await add('d', 'https://down.example/x');
    const calls: string[] = [];
    const web: PublicWeb = { async get(url) {
      calls.push(url);
      const ok = (body: string | Buffer, type: string, finalUrl = url) => ({ status: 200, finalUrl, headers: { 'content-type': type }, body: Buffer.isBuffer(body) ? body : Buffer.from(body) });
      if (url.startsWith('https://www.blog.example/post')) return ok('<title>Blog Post</title><meta property="og:site_name" content="Example Blog"><meta property="article:published_time" content="2025-06-01T08:00:00Z"><link rel="icon" href="/i.png">', 'text/html; charset=utf-8');
      if (url === 'https://youtu.be/dQw4w9WgXcQ') return ok('<html><head><meta itemprop="datePublished" content="2009-10-25T06:57:33-07:00"></head></html>', 'text/html');
      if (url.startsWith('https://blog.example/other')) return ok('<title>Anderer Titel</title>', 'text/html');
      if (url === 'https://www.blog.example/i.png') return ok(png, 'image/png');
      if (url.startsWith('https://www.youtube.com/oembed')) return ok(JSON.stringify({ title: 'Ein Video', author_name: 'Kanal X', author_url: 'https://www.youtube.com/@kanalx' }), 'application/json');
      if (url === 'https://www.youtube.com/favicon.ico') return ok(png, 'image/x-icon');
      if (url.startsWith('https://down.example')) throw new Error('fetch_failed');
      return { status: 404, finalUrl: url, headers: {}, body: Buffer.alloc(0) };
    } };
    const signal = new AbortController().signal;
    while (await runNextManualSource(pool, web, signal)) { /* drain */ }
    const rows = (await pool.query('select a.id, a.title, s.title as source, s.external_feed_id, s.icon_key is not null as icon, a.published_at from articles a join sources s on s.id = a.source_id order by a.freshrss_id')).rows;
    expect(rows).toEqual([
      { id: blog, title: 'Blog Post', source: 'Example Blog', external_feed_id: 'site:blog.example', icon: true, published_at: new Date('2025-06-01T08:00:00Z') },
      { id: second, title: 'Titel aus Karakeep', source: 'Example Blog', external_feed_id: 'site:blog.example', icon: true, published_at: null },
      { id: video, title: 'Ein Video', source: 'Kanal X', external_feed_id: 'site:youtube:https://www.youtube.com/@kanalx', icon: true, published_at: new Date('2009-10-25T13:57:33Z') },
      { id: broken, title: 'https://down.example/x', source: 'Manuell hinzugefügt', external_feed_id: 'manual', icon: false, published_at: null },
    ]);
    expect((await pool.query('select outcome from manual_page_metadata order by outcome')).rows.map(row => row.outcome)).toEqual(['done', 'done', 'done', 'fetch_failed']);
    // Each article is looked up once; the site's icon was fetched once and is served without FreshRSS.
    expect(await runNextManualSource(pool, web, signal)).toBe(false);
    expect(calls.filter(url => url.endsWith('/i.png'))).toHaveLength(1);
    const blogSource = (await pool.query("select id from sources where external_feed_id = 'site:blog.example'")).rows[0].id as string;
    expect(await new SourceIcons(pool, null).get(blogSource)).toEqual({ contentType: 'image/png', bytes: png });
  } finally { await database.dispose(); }
}, 60000);

it('preparation of a manual article waits for its page metadata', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    const { rows: [context] } = await pool.query("insert into import_contexts(kind, instance, account) values ('manual', 'local', 'reading-list') returning id");
    const { rows: [article] } = await pool.query("insert into articles(context_id, freshrss_id, title, url, imported_at) values ($1, 'x', 'https://a.example/', 'https://a.example/', now()) returning id", [context.id]);
    await pool.query(`insert into processing_tasks(article_id, action, generation, state, result, created_at, updated_at) values ($1, 'prepare', 1, 'queued', '{"explicitPreparation":{"version":1}}', now(), now())`, [article.id]);
    const deps = { db, boss: { async send() { return randomUUID(); } } as never, web: { async get() { throw new Error('no fetch expected'); } }, classifier: { async classify() { throw new Error('no classification expected'); } } };
    expect(await runNextExplicitPreparation(deps)).toBe(false);
    expect((await pool.query('select state from processing_tasks where article_id = $1', [article.id])).rows[0].state).toBe('queued');
    await pool.query("insert into manual_page_metadata(article_id, checked_at, outcome) values ($1, now(), 'done')", [article.id]);
    // Now it is claimed (the fake web refuses every fetch, so only metadata remains).
    expect(await runNextExplicitPreparation(deps)).toBe(true);
    expect((await pool.query('select state from processing_tasks where article_id = $1', [article.id])).rows[0].state).not.toBe('queued');
  } finally { await database.dispose(); }
}, 60000);
