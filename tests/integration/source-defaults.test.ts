import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { ContentStore } from '../../src/server/modules/content/infra/content-store.js';
import { CatalogStore } from '../../src/server/modules/catalog/infra/catalog-store.js';
import { CategoryTaskInputStore } from '../../src/server/modules/enrichment/infra/category-task-input-store.js';
import { SourceDefaultsStore } from '../../src/server/modules/catalog/infra/source-defaults-store.js';
import { TagTaskInputStore } from '../../src/server/modules/enrichment/infra/tag-task-input-store.js';
import { TagMergeStore } from '../../src/server/modules/catalog/infra/tag-merge-store.js';
import { TaskStore } from '../../src/server/kernel/queue/task-store.js';
import { categorize } from '../../src/server/modules/enrichment/application/categorize.js';
import type { VerifiedModel } from '../../src/server/kernel/ai/request-model.js';
import { fallbackCategoryId } from '../../src/shared/taxonomy.js';
import type { AiPort, ClassificationRequest } from '../../src/server/kernel/ai/ai.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let context: string;
let store: SourceDefaultsStore;
let catalog: CatalogStore;
const at = new Date('2026-01-02T03:04:05Z');
const model = { model: { provider: 'fake', model: 'classifier' }, limits: { contextTokens: 10000, outputTokens: 100, framingTokens: 1 }, countTokens: vi.fn((serialized: string) => serialized.length > 0 ? 1 : 0) };

beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('source-defaults','test') returning id")).rows[0].id;
  store = new SourceDefaultsStore(db.pool);
  catalog = new CatalogStore(db.db);
}, 30000);
afterAll(async () => { if (db) await db.dispose(); });
beforeEach(async () => { await db.pool.query("update model_roles set provider='fake',model='classifier' where role='category'"); model.countTokens.mockClear(); });

async function source(title = 'Feed') {
  return (await db.pool.query("insert into sources(context_id,external_feed_id,title) values ($1,$2,$3) returning id", [context, randomUUID(), title])).rows[0].id as string;
}
async function article(sourceId: string | null) {
  const id = (await db.pool.query("insert into articles(context_id,freshrss_id,title,imported_at,source_id) values ($1,$2,'Title',now(),$3) returning id", [context, randomUUID(), sourceId])).rows[0].id as string;
  await new ContentStore(db.db).saveSuccessful(id, { text: 'Body', quality: 'usable', capturedAt: at });
  return id;
}
async function tag(label: string) { return (await catalog.createTag(`${label} ${randomUUID().slice(0, 8)}`)).id; }
async function category(label: string) { return (await catalog.createCategory(`${label} ${randomUUID().slice(0, 8)}`)).id; }
async function articleTagIds(articleId: string) {
  return (await db.pool.query('select tag_id from article_tags where article_id=$1 order by tag_id', [articleId])).rows.map(row => row.tag_id as string).sort();
}

/** Run one category step on a fresh task; the classifier answers `choice` when it is consulted. */
async function runCategory(articleId: string, options: { choice?: string; beforePublish?: () => Promise<void> } = {}) {
  const tasks = new TaskStore(db.db);
  const task = await tasks.createTask({ articleId, action: 'category', generation: 1, state: 'queued', createdAt: at, updatedAt: at });
  const token = randomUUID();
  expect(await tasks.claimTask(task.id, token, at)).toBeTruthy();
  const chosen = options.choice ?? (await db.pool.query('select id from categories where archived_at is null and id<>$1 order by id limit 1', [fallbackCategoryId])).rows[0].id as string;
  const classify = vi.fn<AiPort['classify']>().mockImplementation(async (request: ClassificationRequest) => {
    const question = request.questions.category!;
    if (question.type !== 'choice') throw new Error('expected choice');
    return { kind: 'completed' as const, value: { answers: { category: { type: 'choice' as const, choice: chosen, confidence: 1, probabilities: Object.fromEntries(Object.keys(question.criteria).map(id => [id, id === chosen ? 1 : 0])) } }, usage: null } };
  });
  const ai = { classify, generate: vi.fn<AiPort['generate']>(), createRestrictedSession: vi.fn<AiPort['createRestrictedSession']>() };
  const publishing = options.beforePublish ? { publishCategoryCandidate: async (candidate: Parameters<CatalogStore['publishCategoryCandidate']>[0], when: Date) => { await options.beforePublish!(); return catalog.publishCategoryCandidate(candidate, when); } } : catalog;
  const result = await categorize(task.id, token, { ai, inputs: new CategoryTaskInputStore(db.pool), catalog: publishing, tasks, model: model as VerifiedModel, signal: new AbortController().signal, now: () => at });
  const row = (await db.pool.query('select category_id, assignment_revision from articles where id=$1', [articleId])).rows[0];
  return { result, classify, task: await tasks.getTask(task.id), article: { categoryId: row.category_id as string, assignmentRevision: row.assignment_revision as number } };
}

it('uses the source default category without the classifier, records the origin and attaches defaults in one revision', async () => {
  const feed = await source();
  const defaultCategory = await category('Default');
  const [alpha, beta] = [await tag('Alpha'), await tag('Beta')];
  expect(await store.setDefaults(feed, defaultCategory, [alpha, beta])).toMatchObject({ kind: 'ok' });
  const art = await article(feed);
  const run = await runCategory(art);
  expect(run.result).toEqual({ kind: 'published' });
  expect(run.classify).not.toHaveBeenCalled();
  expect(run.task).toMatchObject({ state: 'succeeded', result: { categoryOrigin: 'source_default' } });
  expect(run.article).toEqual({ categoryId: defaultCategory, assignmentRevision: 1 });
  expect(await articleTagIds(art)).toEqual([alpha, beta].sort());

  // The tags step consumes this receipt unchanged: default tags do not disturb the basis handoff.
  const tasks = new TaskStore(db.db);
  const tagTask = await tasks.createTask({ articleId: art, action: 'tags', generation: 1, prerequisiteId: run.task!.id, createdAt: at, updatedAt: at });
  const tagToken = randomUUID();
  expect(await tasks.claimTask(tagTask.id, tagToken, at)).toBeTruthy();
  await db.pool.query("update model_roles set provider='fake',model='tags' where role='tags'");
  const tagModel = { model: { provider: 'fake', model: 'tags' }, limits: { contextTokens: 10000, outputTokens: 100, framingTokens: 1 }, countTokens: () => 1 };
  const input = await new TagTaskInputStore(db.pool).loadResult(tagTask.id, tagToken, tagModel as VerifiedModel, new AbortController().signal);
  expect(input.kind).toBe('loaded');
  if (input.kind !== 'loaded') throw new Error('tag input not loaded');
  expect(await catalog.publishTagCandidate({ ...input.input.basis, labels: [] }, at)).toMatchObject({ assignmentRevision: 1, receipt: { basis: { assignmentRevision: 1 } } });
});

it('adds only missing default tags, keeps manual tags and bumps the revision once', async () => {
  const feed = await source();
  const defaultCategory = await category('Default');
  const [alpha, beta] = [await tag('Alpha'), await tag('Beta')];
  await store.setDefaults(feed, defaultCategory, [alpha, beta]);
  const art = await article(feed);
  expect(await catalog.changeTag(art, alpha, true)).toBe('ok');
  const run = await runCategory(art);
  expect(run.result).toEqual({ kind: 'published' });
  expect(run.article).toEqual({ categoryId: defaultCategory, assignmentRevision: 2 });
  expect(await articleTagIds(art)).toEqual([alpha, beta].sort());
  expect((await db.pool.query('select count(*)::int as n from article_tags where article_id=$1', [art])).rows[0].n).toBe(2);
});

it('skips archived default tags and falls back to the classifier for an archived default category', async () => {
  const feed = await source();
  const live = await category('Live');
  const [kept, archived] = [await tag('Kept'), await tag('Archived')];
  await store.setDefaults(feed, live, [kept, archived]);
  expect(await catalog.archiveTag(archived, at)).toMatchObject({ id: archived });
  const art = await article(feed);
  expect((await runCategory(art)).result).toEqual({ kind: 'published' });
  expect(await articleTagIds(art)).toEqual([kept]);

  const archivedCategory = await category('Retired');
  await store.setDefaults(feed, archivedCategory, []);
  expect(await catalog.archiveCategory(archivedCategory, at)).toBeTruthy();
  const second = await article(feed);
  const classified = await runCategory(second, { choice: await category('Chosen') });
  expect(classified.result).toEqual({ kind: 'published' });
  expect(classified.classify).toHaveBeenCalledOnce();
  expect(classified.task).toMatchObject({ result: { categoryOrigin: 'classifier' } });
});

it('keeps a category the user assigned and never consults the source default or classifier', async () => {
  const feed = await source();
  const defaultCategory = await category('Default');
  const manual = await category('Manual');
  const alpha = await tag('Alpha');
  await store.setDefaults(feed, defaultCategory, [alpha]);
  const art = await article(feed);
  expect(await catalog.setCategory(art, manual)).toBe('ok');
  const run = await runCategory(art);
  expect(run.result).toEqual({ kind: 'published' });
  expect(run.classify).not.toHaveBeenCalled();
  expect(run.task).toMatchObject({ result: { categoryOrigin: 'existing_assignment' } });
  expect(run.article).toEqual({ categoryId: manual, assignmentRevision: 2 });
  expect(await articleTagIds(art)).toEqual([alpha]);
});

it('lets a manual change during the run supersede the default and attaches nothing', async () => {
  const feed = await source();
  const defaultCategory = await category('Default');
  const manual = await category('Manual');
  const alpha = await tag('Alpha');
  await store.setDefaults(feed, defaultCategory, [alpha]);
  const art = await article(feed);
  const run = await runCategory(art, { beforePublish: async () => { expect(await catalog.setCategory(art, manual)).toBe('ok'); } });
  expect(run.result).toEqual({ kind: 'superseded' });
  expect(run.task).toMatchObject({ state: 'superseded', errorCode: 'stale_basis' });
  expect(run.article).toEqual({ categoryId: manual, assignmentRevision: 1 });
  expect(await articleTagIds(art)).toEqual([]);
});

it('persists defaults with validation, leaves existing articles untouched and moves defaults on tag merge', async () => {
  const feed = await source('Validated');
  const live = await category('Live');
  const retired = await category('Retired');
  await catalog.archiveCategory(retired, at);
  const [alpha, beta, gamma] = [await tag('Alpha'), await tag('Beta'), await tag('Gamma')];
  const before = await article(feed);

  expect(await store.setDefaults(randomUUID(), null, [])).toEqual({ kind: 'not_found' });
  expect(await store.setDefaults(feed, randomUUID(), [])).toEqual({ kind: 'invalid_category' });
  expect(await store.setDefaults(feed, fallbackCategoryId, [])).toEqual({ kind: 'invalid_category' });
  expect(await store.setDefaults(feed, retired, [])).toEqual({ kind: 'invalid_category' });
  expect(await store.setDefaults(feed, live, [randomUUID()])).toEqual({ kind: 'invalid_tag' });
  expect(await store.setDefaults(feed, live, [alpha, alpha.toUpperCase()])).toEqual({ kind: 'invalid_tag' });
  await catalog.archiveTag(gamma, at);
  expect(await store.setDefaults(feed, live, [alpha, gamma])).toEqual({ kind: 'invalid_tag' });

  const saved = await store.setDefaults(feed, live, [beta, alpha]);
  expect(saved).toEqual({ kind: 'ok', item: expect.objectContaining({ id: feed, title: 'Validated', articleCount: 1, unreadCount: 1, manualOffset: 0, defaultCategory: { id: live, label: expect.stringMatching(/^Live /), archivedAt: null }, defaultTags: [{ id: alpha, label: expect.stringMatching(/^Alpha /), archivedAt: null }, { id: beta, label: expect.stringMatching(/^Beta /), archivedAt: null }] }) });
  expect((await db.pool.query('select category_id, assignment_revision from articles where id=$1', [before])).rows[0]).toEqual({ category_id: fallbackCategoryId, assignment_revision: 0 });
  expect(await articleTagIds(before)).toEqual([]);
  expect((await store.list()).find(item => item.id === feed)?.defaultTags.map(row => row.id)).toEqual([alpha, beta]);

  const merged = await tag('Merged');
  const mergeSource = await tag('Merge source');
  await store.setDefaults(feed, live, [mergeSource]);
  expect(await new TagMergeStore(db.pool).merge(merged, [mergeSource])).toBe('ok');
  expect((await store.list()).find(item => item.id === feed)?.defaultTags.map(row => row.id)).toEqual([merged]);

  expect(await store.setDefaults(feed, null, [])).toMatchObject({ kind: 'ok', item: { defaultCategory: null, defaultTags: [] } });
});
