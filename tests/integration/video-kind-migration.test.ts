import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/adapters/postgres/migrate.js';
import { ImportStore } from '../../src/server/adapters/postgres/import-store.js';

let database: Awaited<ReturnType<typeof createUsageDatabase>>;
beforeAll(async () => { database = await createUsageDatabase(); }, 30000);
afterAll(async () => { if (database) await database.dispose(); });

it('corrects stored YouTube kinds idempotently, keeps other data, and records an exact revert trail', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'kind-old-'));
  try {
    await mkdir(join(folder, 'meta'));
    const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
    const index = journal.entries.findIndex(entry => entry.tag === '0011_video_kind');
    journal.entries = journal.entries.slice(0, index);
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    for (const entry of journal.entries) await copyFile(`drizzle/${entry.tag}.sql`, join(folder, `${entry.tag}.sql`));
    await migrateDatabase(database.pool, folder);
  } finally { await rm(folder, { recursive: true, force: true }); }
  const { rows: [context] } = await database.pool.query("insert into import_contexts(instance, account) values ('kind', 'test') returning id");
  const urls = ['https://www.youtube.com/watch?v=abcdefghijk', 'https://youtu.be/abcdefghijk?si=1', 'https://www.youtube.com/shorts/abcdefghijk', 'https://example.com/a', 'https://www.youtube.com/channel/x', null];
  for (const url of urls) await database.pool.query("insert into articles(context_id, freshrss_id, url, imported_at, is_read) values ($1, $2, $3, now(), $4)", [context.id, randomUUID(), url, url === urls[0]]);
  const before = (await database.pool.query('select id, url, is_read, content_revision from articles order by url')).rows;
  await migrateDatabase(database.pool);
  await migrateDatabase(database.pool);
  const after = (await database.pool.query('select id, url, kind, is_read, content_revision from articles order by url')).rows;
  expect(after.map(row => ({ id: row.id, url: row.url, is_read: row.is_read, content_revision: row.content_revision }))).toEqual(before);
  expect(after.filter(row => row.kind === 'video').map(row => row.url).sort()).toEqual(urls.slice(0, 3).sort());
  expect((await database.pool.query('select count(*)::int n from article_kind_corrections where previous_kind = $1', ['article'])).rows[0].n).toBe(3);
  await database.pool.query('update articles a set kind = c.previous_kind from article_kind_corrections c where c.article_id = a.id');
  expect((await database.pool.query("select count(*)::int n from articles where kind = 'video'")).rows[0].n).toBe(0);
  const imported = await new ImportStore(database.db).importPageWithIdentities(context.id, [{ id: randomUUID(), title: 'V', url: 'https://youtu.be/abcdefghijk', author: null, publishedAt: null, feedId: null, feedTitle: null }], new Date());
  expect((await database.pool.query('select kind from articles where id = $1', [imported[0]!.id])).rows).toEqual([{ kind: 'video' }]);
}, 60000);
