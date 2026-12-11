import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { ContentStore } from '../../src/server/modules/content/infra/content-store.js';
import { CatalogStore } from '../../src/server/modules/catalog/infra/catalog-store.js';
import { TagTaskInputStore } from '../../src/server/modules/enrichment/infra/tag-task-input-store.js';
import { TagPolicyStore } from '../../src/server/modules/catalog/infra/tag-policy-store.js';
import { refreshTagCleanup, tagCleanupGroups } from '../../src/server/modules/catalog/infra/tag-cleanup.js';
import { TaskStore } from '../../src/server/kernel/queue/task-store.js';
import { assignTags } from '../../src/server/modules/enrichment/application/assign-tags.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
let context: string;
const at = new Date('2026-01-02T03:04:05Z');
const headers = { host: 'localhost:3000' };
const model = { model: { provider: 'fake', model: 'tags' }, limits: { contextTokens: 10000, outputTokens: 100, framingTokens: 1 }, countTokens: () => 1 };
const get = () => app.inject({ method: 'GET', url: '/api/v1/settings/tag-policy', headers });
const patch = (payload: unknown) => app.inject({ method: 'PATCH', url: '/api/v1/settings/tag-policy', headers, payload: payload as object });
const epoch = async () => (await db.pool.query('select revision from catalog_epoch where id=1')).rows[0].revision as number;
const active = async () => (await db.pool.query('select count(*)::int as n from tags where archived_at is null')).rows[0].n as number;
const stored = async () => (await db.pool.query('select tag_catalog_limit as l, tag_new_per_article as n, tag_cleanup_target as t from app_settings where id=1')).rows[0] as { l: number; n: number; t: number };
const setPolicy = (catalogLimit: number, newTagsPerArticle: number, cleanupTarget: number) => new TagPolicyStore(db.pool).patch({ catalogLimit, newTagsPerArticle, cleanupTarget });

beforeAll(async () => {
  db = await createUsageDatabase(); await migrateDatabase(db.pool);
  app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('tag-policy','test') returning id")).rows[0].id;
  await db.pool.query("update model_roles set provider='fake',model='tags' where role='tags'");
}, 30000);
afterAll(async () => { try { if (app) await app.close(); } finally { if (db) await db.dispose(); } });
beforeEach(async () => {
  await db.pool.query('delete from tag_merge_suggestions; delete from article_tags; delete from tags');
  await db.pool.query('insert into app_settings (id) values (1) on conflict (id) do nothing');
  await db.pool.query('update app_settings set tag_catalog_limit=100, tag_new_per_article=3, tag_cleanup_target=80 where id=1');
});

describe('tag policy API', () => {
  it('serves the previous fixed values by default', async () => {
    const response = await get();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ catalogLimit: 100, newTagsPerArticle: 3, cleanupTarget: 80 });
  });

  it('returns the defaults before the settings row exists', async () => {
    await db.pool.query('delete from app_settings where id=1');
    expect((await get()).json()).toEqual({ catalogLimit: 100, newTagsPerArticle: 3, cleanupTarget: 80 });
    expect((await patch({ newTagsPerArticle: 2 })).json()).toEqual({ catalogLimit: 100, newTagsPerArticle: 2, cleanupTarget: 80 });
    expect(await stored()).toEqual({ l: 100, n: 2, t: 80 });
  });

  it('saves complete and partial updates and persists them', async () => {
    expect((await patch({ catalogLimit: 200, newTagsPerArticle: 5, cleanupTarget: 150 })).json()).toEqual({ catalogLimit: 200, newTagsPerArticle: 5, cleanupTarget: 150 });
    expect((await get()).json()).toEqual({ catalogLimit: 200, newTagsPerArticle: 5, cleanupTarget: 150 });
    expect((await patch({ newTagsPerArticle: 0 })).json()).toEqual({ catalogLimit: 200, newTagsPerArticle: 0, cleanupTarget: 150 });
    expect((await patch({ catalogLimit: 151 })).json()).toEqual({ catalogLimit: 151, newTagsPerArticle: 0, cleanupTarget: 150 });
    expect(await stored()).toEqual({ l: 151, n: 0, t: 150 });
    // Both bounds of every range are accepted.
    expect((await patch({ catalogLimit: 1000, newTagsPerArticle: 10, cleanupTarget: 999 })).statusCode).toBe(200);
    expect((await patch({ catalogLimit: 10, newTagsPerArticle: 0, cleanupTarget: 1 })).statusCode).toBe(200);
  });

  it.each([
    ['limit below 10', { catalogLimit: 9, cleanupTarget: 5 }],
    ['limit above 1000', { catalogLimit: 1001 }],
    ['per-article below 0', { newTagsPerArticle: -1 }],
    ['per-article above 10', { newTagsPerArticle: 11 }],
    ['target of 0', { cleanupTarget: 0 }],
    ['target equal to the stored limit', { cleanupTarget: 100 }],
    ['target above the stored limit', { cleanupTarget: 101 }],
    ['target equal to the new limit', { catalogLimit: 50, cleanupTarget: 50 }],
    ['limit lowered to the stored target', { catalogLimit: 80 }],
    ['fractional limit', { catalogLimit: 50.5 }],
    ['string value', { catalogLimit: '50' }],
    ['boolean value', { newTagsPerArticle: true }],
    ['null value', { cleanupTarget: null }],
    ['unknown property', { catalogLimit: 50, cleanupTarget: 40, other: 1 }],
    ['empty object', {}],
    ['array body', [1, 2, 3]],
  ])('rejects %s and leaves everything unchanged', async (_name, payload) => {
    const before = await epoch();
    const response = await patch(payload);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST', requestId: expect.any(String) } });
    expect(await stored()).toEqual({ l: 100, n: 3, t: 80 });
    expect(await epoch()).toBe(before);
  });

  it('advances the catalog revision only when the policy really changes', async () => {
    const before = await epoch();
    expect((await patch({ catalogLimit: 100, newTagsPerArticle: 3, cleanupTarget: 80 })).statusCode).toBe(200);
    expect(await epoch()).toBe(before);
    expect((await patch({ newTagsPerArticle: 4 })).statusCode).toBe(200);
    expect(await epoch()).toBe(before + 1);
    expect((await patch({ newTagsPerArticle: 4 })).statusCode).toBe(200);
    expect(await epoch()).toBe(before + 1);
  });

  it('keeps the database cross-check even if the API were bypassed', async () => {
    await expect(db.pool.query('update app_settings set tag_cleanup_target=100 where id=1')).rejects.toThrow(/settings_tag_cleanup_target/);
    await expect(db.pool.query('update app_settings set tag_catalog_limit=80 where id=1')).rejects.toThrow(/settings_tag_cleanup_target/);
  });
});

async function fixture(tagReply: string[]) {
  const article = (await db.pool.query("insert into articles(context_id,freshrss_id,title,imported_at) values ($1,$2,'Title',now()) returning id", [context, randomUUID()])).rows[0].id as string;
  await new ContentStore(db.db).saveSuccessful(article, { text: 'Body', quality: 'usable', capturedAt: at });
  const tasks = new TaskStore(db.db), catalog = new CatalogStore(db.db);
  const prepare = await tasks.createTask({ articleId: article, action: 'prepare', generation: 1, state: 'succeeded', createdAt: at, updatedAt: at });
  const category = await tasks.createTask({ articleId: article, action: 'category', generation: 1, prerequisiteId: prepare.id, createdAt: at, updatedAt: at });
  const categoryToken = randomUUID(); await tasks.claimTask(category.id, categoryToken, at);
  const basis = (await db.pool.query('select category_id,content_revision,assignment_revision,(select revision from catalog_epoch where id=1) as epoch from articles where id=$1', [article])).rows[0];
  expect(await catalog.publishCategoryCandidate({ taskId: category.id, executionToken: categoryToken, articleId: article, generation: 1, prerequisiteId: prepare.id, contentRevision: basis.content_revision, contentText: 'Body', assignmentRevision: basis.assignment_revision, catalogEpoch: basis.epoch, categoryId: basis.category_id }, at)).not.toBeNull();
  const task = await tasks.createTask({ articleId: article, action: 'tags', generation: 1, prerequisiteId: category.id, createdAt: at, updatedAt: at });
  const token = randomUUID(); await tasks.claimTask(task.id, token, at);
  const generate = vi.fn<AiPort['generate']>().mockResolvedValue({ kind: 'completed', value: { text: JSON.stringify({ tags: tagReply }), usage: null } });
  const ai = { generate, classify: vi.fn<AiPort['classify']>(), createRestrictedSession: vi.fn<AiPort['createRestrictedSession']>() };
  const deps = { ai, inputs: new TagTaskInputStore(db.pool), catalog, tasks, model, signal: new AbortController().signal, now: () => at };
  const promptLimit = () => (JSON.parse(generate.mock.calls[0]![0].user) as { newTagLimit: number }).newTagLimit;
  const labels = async () => (await db.pool.query('select label from tags join article_tags on tags.id=tag_id where article_id=$1 order by label', [article])).rows.map(row => row.label as string);
  return { article, task, deps, generate, promptLimit, labels, run: () => assignTags(task.id, token, deps), record: () => tasks.getTask(task.id) };
}
const fill = (count: number, prefix = 'Existing') => db.pool.query("insert into tags(label,key) select $1 || ' ' || n, '' from generate_series(1,$2::int) as n", [prefix, count]);

describe('automatic tagging with a stored policy', () => {
  it('honours a lowered per-article value in the prompt and at publication', async () => {
    await setPolicy(100, 1, 80);
    const f = await fixture(['New A', 'New B', 'New C']);
    expect(await f.run()).toEqual({ kind: 'published' });
    expect(f.promptLimit()).toBe(1);
    expect(await f.labels()).toEqual(['New A']);
    expect(await active()).toBe(1);
  });

  it('honours a raised per-article value', async () => {
    await setPolicy(100, 6, 80);
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(letter => `Raised ${letter}`);
    const f = await fixture(names);
    expect(await f.run()).toEqual({ kind: 'published' });
    expect(f.promptLimit()).toBe(6);
    expect(await f.labels()).toEqual(names.slice(0, 6));
  });

  it('creates no new tags with a per-article value of 0 but still assigns existing ones', async () => {
    await db.pool.query("insert into tags(label,key) values ('Present','')");
    await setPolicy(100, 0, 80);
    const f = await fixture(['Present', 'Brand new']);
    expect(await f.run()).toEqual({ kind: 'published' });
    expect(f.promptLimit()).toBe(0);
    expect(await f.labels()).toEqual(['Present']);
    expect(await active()).toBe(1);
  });

  it('stops creating tags at a stored catalog limit and keeps existing tags assignable', async () => {
    await setPolicy(10, 3, 5);
    await fill(8);
    const edge = await fixture(['Fits', 'Does not fit']);
    expect(await edge.run()).toEqual({ kind: 'published' });
    expect(edge.promptLimit()).toBe(2);
    expect(await edge.labels()).toEqual(['Does not fit', 'Fits']);
    expect(await active()).toBe(10);

    const full = await fixture(['Over the limit', 'Existing 3']);
    expect(await full.run()).toEqual({ kind: 'published' });
    expect(full.promptLimit()).toBe(0);
    expect(await full.labels()).toEqual(['Existing 3']);
    expect(await active()).toBe(10);
  });

  it('allows more tags after the limit is raised and lets tags above a lowered limit stay', async () => {
    await fill(30);
    await setPolicy(1000, 3, 80);
    const raised = await fixture(['Beyond the old default']);
    expect(await raised.run()).toEqual({ kind: 'published' });
    expect(raised.promptLimit()).toBe(3);
    expect(await active()).toBe(31);

    // Lowering below the current count deletes nothing and stops further creation.
    await setPolicy(10, 3, 5);
    expect(await active()).toBe(31);
    const lowered = await fixture(['Blocked now', 'Existing 7']);
    expect(await lowered.run()).toEqual({ kind: 'published' });
    expect(lowered.promptLimit()).toBe(0);
    expect(await lowered.labels()).toEqual(['Existing 7']);
    expect(await active()).toBe(31);
  });

  it('reads the stored value at publication, not the value captured with the prompt', async () => {
    const f = await fixture(['Late A', 'Late B', 'Late C']);
    f.generate.mockImplementation(async () => {
      // Bypasses the API (and so the epoch bump) on purpose: only the publisher's own read can enforce this.
      await db.pool.query('update app_settings set tag_new_per_article=1 where id=1');
      return { kind: 'completed', value: { text: JSON.stringify({ tags: ['Late A', 'Late B', 'Late C'] }), usage: null } };
    });
    expect(await f.run()).toEqual({ kind: 'published' });
    expect(f.promptLimit()).toBe(3);
    expect(await f.labels()).toEqual(['Late A']);
  });

  it('supersedes a task whose prompt predates a policy change, without publishing anything', async () => {
    const f = await fixture(['Fenced A']);
    f.generate.mockImplementation(async () => {
      expect((await setPolicy(100, 2, 80)).kind).toBe('ok');
      return { kind: 'completed', value: { text: JSON.stringify({ tags: ['Fenced A'] }), usage: null } };
    });
    expect(await f.run()).toEqual({ kind: 'superseded' });
    expect(await f.record()).toMatchObject({ state: 'superseded', errorCode: 'stale_basis' });
    expect(await active()).toBe(0);
    // A fresh run loads the new policy and publishes.
    const retry = await fixture(['Fenced A']);
    expect(await retry.run()).toEqual({ kind: 'published' });
    expect(retry.promptLimit()).toBe(2);
  });

  it('does not supersede a task when a save changes nothing', async () => {
    const f = await fixture(['Unchanged A']);
    f.generate.mockImplementation(async () => {
      expect((await setPolicy(100, 3, 80)).kind).toBe('ok');
      return { kind: 'completed', value: { text: JSON.stringify({ tags: ['Unchanged A'] }), usage: null } };
    });
    expect(await f.run()).toEqual({ kind: 'published' });
    expect(await f.labels()).toEqual(['Unchanged A']);
  });

  it('never exceeds the stored limit when several jobs publish at once', async () => {
    await setPolicy(10, 3, 5);
    await fill(6);
    const runs = await Promise.all([1, 2, 3, 4].map(i => fixture([`Racer ${i} a`, `Racer ${i} b`, `Racer ${i} c`])));
    const results = await Promise.all(runs.map(run => run.run()));
    expect(results.filter(result => result.kind === 'published').length).toBeGreaterThanOrEqual(1);
    expect(results.every(result => result.kind === 'published' || result.kind === 'superseded')).toBe(true);
    expect(await active()).toBeLessThanOrEqual(10);
    expect(await active()).toBeGreaterThan(6);
  });
});

describe('tag cleanup with a stored policy', () => {
  async function pairs(count: number) {
    const catalog = new CatalogStore(db.db);
    for (let i = 1; i <= count; i++) { await catalog.createTag(`Pair ${i} Agent`); await catalog.createTag(`Pair ${i} Agents`); }
  }

  it('proposes toward the stored target once the stored limit is reached, and keeps catalogs below it untouched', async () => {
    await pairs(5);
    expect(await active()).toBe(10);
    // Default limit 100: ten tags are far below it.
    let revision = await refreshTagCleanup(db.pool);
    expect(await tagCleanupGroups(db.pool)).toEqual([]);

    expect((await setPolicy(10, 3, 8)).kind).toBe('ok');
    revision = await refreshTagCleanup(db.pool, revision);
    expect(await tagCleanupGroups(db.pool)).toHaveLength(2); // 10 active - target 8

    expect((await setPolicy(10, 3, 5)).kind).toBe('ok');
    revision = await refreshTagCleanup(db.pool, revision);
    expect(await tagCleanupGroups(db.pool)).toHaveLength(5); // 10 active - target 5
    expect(await active()).toBe(10); // proposals only; nothing merged or archived

    // Between target and limit the last proposals stay available.
    expect((await setPolicy(11, 3, 5)).kind).toBe('ok');
    revision = await refreshTagCleanup(db.pool, revision);
    expect(await tagCleanupGroups(db.pool)).toHaveLength(5);

    // At or below the target they are dropped.
    expect((await setPolicy(30, 3, 10)).kind).toBe('ok');
    await refreshTagCleanup(db.pool, revision);
    expect(await tagCleanupGroups(db.pool)).toEqual([]);
  });

  it('is recomputed by the polling worker path when only the policy changed', async () => {
    await pairs(3);
    const revision = await refreshTagCleanup(db.pool);
    expect(await tagCleanupGroups(db.pool)).toEqual([]);
    expect((await patch({ catalogLimit: 10, cleanupTarget: 4 })).statusCode).toBe(200);
    await refreshTagCleanup(db.pool, revision);
    expect(await tagCleanupGroups(db.pool)).toHaveLength(0); // 6 active are still below the limit of 10
    expect((await patch({ catalogLimit: 10, cleanupTarget: 1 })).statusCode).toBe(200);
    await new CatalogStore(db.db).createTag('Filler one');
    await new CatalogStore(db.db).createTag('Filler two');
    await new CatalogStore(db.db).createTag('Filler three');
    await new CatalogStore(db.db).createTag('Filler four');
    await refreshTagCleanup(db.pool, revision);
    expect(await tagCleanupGroups(db.pool)).toHaveLength(3); // 10 active, three proposals exist
  });
});
