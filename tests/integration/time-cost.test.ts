import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/server/kernel/db/client.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { createPublicWeb } from '../../src/server/kernel/net/request.js';
import { ContentStore } from '../../src/server/modules/content/infra/content-store.js';
import { backfillVideoDurations } from '../../src/server/modules/content/application/backfill-video-durations.js';
import { listReaderArticles } from '../../src/server/modules/reader/infra/reader-query.js';
import { ReaderStore } from '../../src/server/modules/reader/infra/reader-store.js';

const docker = (...args: string[]) => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { encoding: 'utf8' }).trim();
let container = '';
let database: ReturnType<typeof createDatabase>;
let contextId: string;
const at = new Date('2026-01-01Z');

beforeAll(async () => {
  container = docker('run', '--detach', '--rm', '--pull=never', '--name', `feedrafter-time-cost-${randomUUID()}`, '-e', 'POSTGRES_PASSWORD=disposable-test-only', '-e', 'POSTGRES_DB=feedrafter_test', '-p', '127.0.0.1::5432', 'postgres:18');
  const port = /^127\.0\.0\.1:(\d+)$/.exec(docker('port', container, '5432/tcp'));
  if (!port) throw new Error('Unexpected PostgreSQL port');
  database = createDatabase(`postgresql://postgres:disposable-test-only@127.0.0.1:${port[1]}/feedrafter_test`);
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { await database.pool.query('select 1'); ready = true; break; } catch { await delay(200); }
  }
  if (!ready) throw new Error('PostgreSQL not ready');
  await migrateDatabase(database.pool);
  contextId = (await database.pool.query<{ id: string }>("insert into import_contexts(instance, account) values ('test', 'test') returning id")).rows[0]!.id;
}, 30000);

afterAll(async () => {
  try { if (database) await database.close(); } finally { if (container) docker('rm', '--force', '--volumes', container); }
});

async function article(kind: 'article' | 'video', options: { read?: boolean; url?: string } = {}) {
  return (await database.pool.query<{ id: string }>('insert into articles(context_id, freshrss_id, imported_at, kind, is_read, read_at, url) values ($1, $2, now(), $3, $4, case when $4 then now() end, $5) returning id',
    [contextId, randomUUID(), kind, options.read ?? false, options.url ?? null])).rows[0]!.id;
}
const words = (count: number) => Array.from({ length: count }, (_, i) => `wort${i}${i % 7 ? ' ' : '\n\t'}`).join('');
const youtube = createPublicWeb({ resolver: async () => ['8.8.8.8'], transport: async () => ({
  status: 200, headers: {}, body: Readable.from([`var ytInitialPlayerResponse = ${JSON.stringify({ videoDetails: { videoId: 'abcdefghijk', lengthSeconds: '754' } })};`]),
}) });

describe('time cost of articles and videos', () => {
  it('estimates reading time from the stored text, uses the video length, and shows nothing for a feed excerpt only', async () => {
    const content = new ContentStore(database.db);
    const text = await article('article');
    await content.saveSuccessful(text, { text: words(460), quality: 'usable', capturedAt: at });
    const video = await article('video');
    await content.saveSuccessful(video, { text: words(5000), quality: 'usable', mediaSeconds: 754, capturedAt: at });
    const excerpt = await article('article');
    await content.saveSuccessful(excerpt, { text: words(80), quality: 'metadata', capturedAt: at });
    const bare = await article('article');

    const { items } = await listReaderArticles(database.db, { read: 'all', sort: 'date', direction: 'desc', limit: 100 });
    const byId = new Map(items.map(item => [item.id, item.durationSeconds]));
    expect(byId.get(text)).toBe(120);
    expect(byId.get(video)).toBe(754);
    expect(byId.get(excerpt)).toBeNull();
    expect(byId.get(bare)).toBeNull();
    expect((await new ReaderStore(database.db).getArticle(text))?.durationSeconds).toBe(120);
    // A later refresh without a length clears it.
    await content.saveSuccessful(video, { text: 'neu', quality: 'usable', capturedAt: at });
    expect((await new ReaderStore(database.db).getArticle(video))?.durationSeconds).toBeNull();
    await expect(content.saveSuccessful(video, { text: 'x', quality: 'usable', mediaSeconds: 0, capturedAt: at })).rejects.toThrow();
  });

  it('backfills the length of unread videos only', async () => {
    const content = new ContentStore(database.db);
    const unread = await article('video', { url: 'https://www.youtube.com/watch?v=abcdefghijk' });
    const read = await article('video', { read: true, url: 'https://www.youtube.com/watch?v=abcdefghijk' });
    for (const id of [unread, read]) await content.saveSuccessful(id, { text: 'Transkript', quality: 'usable', capturedAt: at });
    const report = await backfillVideoDurations(database.db, youtube);
    expect(report).toEqual({ updated: 1, failed: 0 });
    expect((await content.get(unread))?.mediaSeconds).toBe(754);
    expect((await content.get(read))?.mediaSeconds).toBeNull();
    expect(await backfillVideoDurations(database.db, youtube)).toEqual({ updated: 0, failed: 0 });
  });

  it('adds the time cost to stored layouts right after the date, once', async () => {
    const statements = readFileSync('drizzle/0049_reading_time.sql', 'utf8').split('--> statement-breakpoint');
    const create = statements.find(statement => statement.includes('CREATE FUNCTION pg_temp.with_duration'))!;
    const client = await database.pool.connect();
    try {
      await client.query(create);
      const layout = {
        mobile: { lines: [['source', 'category'], ['title'], []], left: [], right: [], menu: [] },
        desktop: { lines: [['source'], ['title', 'date', 'scores'], []], left: [], right: [], menu: [] },
      };
      const { rows: [once] } = await client.query<{ value: typeof layout }>('select pg_temp.with_duration($1::jsonb) as value', [JSON.stringify(layout)]);
      expect(once!.value.mobile.lines).toEqual([['source', 'category', 'duration'], ['title'], []]);
      expect(once!.value.desktop.lines).toEqual([['source'], ['title', 'date', 'duration', 'scores'], []]);
      const { rows: [twice] } = await client.query<{ value: typeof layout }>('select pg_temp.with_duration($1::jsonb) as value', [JSON.stringify(once!.value)]);
      expect(twice!.value).toEqual(once!.value);
    } finally { client.release(); }
  });
});
