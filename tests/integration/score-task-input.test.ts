import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { linkedScoreFixture } from '../helpers/linked-score-fixture.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { ScoreTaskInputStore } from '../../src/server/modules/enrichment/infra/score-task-input-store.js';
import { ContentStore } from '../../src/server/modules/content/infra/content-store.js';
import { CatalogStore } from '../../src/server/modules/catalog/infra/catalog-store.js';
import { ScoreStore } from '../../src/server/modules/enrichment/infra/score-store.js';
import { PreferenceStore } from '../../src/server/modules/preferences/infra/preference-store.js';
import { TagMergeStore } from '../../src/server/modules/catalog/infra/tag-merge-store.js';
import { processContextChunks } from '../../src/server/modules/enrichment/application/process-context-chunks.js';
import { prepareContext, selectContext } from '../../src/server/modules/enrichment/application/prepare-context.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let store: ScoreTaskInputStore;
let article: string, other: string, source: string, tag: string, task: string, token: string, context: string;
const score = '10000000-0000-4000-8000-000000000001';
const category = '00000000-0000-4000-8000-000000000002';
const classifier = { model: { provider: 'fake', model: 'classifier' }, limits: { contextTokens: 10000, outputTokens: 100, framingTokens: 1 }, countTokens: () => 1 };
const generator = { ...classifier, model: { provider: 'fake', model: 'generator' } };
const models = { classifier, generator };
const signal = new AbortController().signal;
const load = () => store.load(task, token, models, signal);

beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  store = new ScoreTaskInputStore(db.pool);
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('score-input','test') returning id")).rows[0].id;
  source = (await db.pool.query("insert into sources(context_id,external_feed_id,manual_offset) values ($1,'feed',2) returning id", [context])).rows[0].id;
  article = (await db.pool.query("insert into articles(context_id,freshrss_id,source_id,category_id,title,imported_at) values ($1,'one',$2,$3,'Title',now()) returning id", [context, source, category])).rows[0].id;
  other = (await db.pool.query("insert into articles(context_id,freshrss_id,source_id,imported_at) values ($1,'two',$2,now()) returning id", [context, source])).rows[0].id;
  tag = (await db.pool.query("insert into tags(label,key,manual_offset) values ('Relevant','',3) returning id")).rows[0].id;
  await db.pool.query('insert into article_tags values ($1,$2)', [article, tag]);
  const votedAt = new Date(Date.now() - 30 * 86400000);
  await db.pool.query('insert into tag_votes values ($1,$2,1,$3)', [other, tag, votedAt]);
  await db.pool.query('insert into source_votes values ($1,$2,1,$3)', [other, source, votedAt]);
  await db.pool.query('insert into app_settings(id,preference_half_life_days) values (1,30) on conflict(id) do update set preference_half_life_days=30');
  await db.pool.query("update model_roles set provider='fake', model=case role when 'scores' then 'classifier' else 'generator' end where role in ('scores','context_reduction')");
  await db.pool.query("update score_definitions set prompt='global', include_title=true, include_content=true, include_category=true, include_tag_weights=true, include_source_weight=true where id=$1", [score]);
  await db.pool.query("insert into score_category_prompts(score_id,category_id,prompt) values ($1,$2,'override')", [score, category]);
  await new ContentStore(db.db).saveSuccessful(article, { text: 'Body', quality: 'usable', capturedAt: new Date() });
  token = randomUUID();
  task = (await db.pool.query("insert into processing_tasks(article_id,action,score_target_id,generation,state,execution_token,created_at,updated_at) values ($1,'scores',$2,3,'running',$3,now(),now()) returning id", [article, score, token])).rows[0].id;
}, 30000);
afterAll(async () => { if (db) await db.dispose(); });

it('consumer-only loader, kernel and publisher preserve real receipt linkage', async () => {
  const f = await linkedScoreFixture(db, context, score, new Date());
  const executionToken = randomUUID(); await f.tasks.claimTask(f.score.id, executionToken, new Date());
  const loaded = await store.loadResult(f.score.id, executionToken, models, signal);
  if (loaded.kind !== 'loaded') throw new Error(`linked score input: ${loaded.kind}`);
  expect(loaded.input.owner.handoff).toMatchObject({ root: f.root, consumer: f.consumer, receipt: f.tagReceipt });
  const ai = { classify: async () => ({ kind: 'completed' as const, value: { answers: { score: { type: 'score' as const, score: 4, confidence: 1, criteria: [] } }, usage: null } }), generate: async () => { throw new Error('unexpected generator'); }, createRestrictedSession: async () => { throw new Error('unexpected session'); } };
  const candidate = await processContextChunks(loaded.input, ai);
  if (candidate.kind !== 'completed') throw new Error(`linked score kernel: ${candidate.kind}`);
  expect(candidate.value.basis.handoff).toEqual(loaded.input.owner.handoff);
  expect(await new ScoreStore(db.db).publishCandidate(candidate.value, new Date())).toBe(true);
  expect(await new ScoreStore(db.db).get(f.article, score)).toMatchObject({ value: 100 });
});

it('captures override, selected fields, real weights at one instant, and fenced basis', async () => {
  const input = await load();
  expect(input).not.toBeNull();
  const epoch = (await db.pool.query('select revision from catalog_epoch where id=1')).rows[0].revision;
  expect(input).toMatchObject({ owner: { taskId: task, executionToken: token, assignmentRevision: 0, catalogEpoch: epoch }, scoreId: score, generation: 3, prompt: 'override', article: { id: article, title: 'Title', category: 'KI & Agenten', content: 'Body', contentRevision: 1 }, signal });
  // Only the normalised preference and its evidence. Each is the only target of its type with evidence (`other`'s
  // vote plus a positive offset), so it is the user's average: preference 0, backed by one signal.
  expect(input!.article.tagWeights).toEqual([{ tag: 'Relevant', preference: 0, signals: 1 }]);
  expect(input!.article.sourceWeight).toEqual({ preference: 0, signals: 1 });
  expect(selectContext(input!.article, input!.fields)).toEqual({ title: 'Title', category: 'KI & Agenten', tagWeights: input!.article.tagWeights, sourceWeight: input!.article.sourceWeight, content: 'Body' });
});

it('adds the category weight only when selected, counts detached votes and gives the fallback category none', async () => {
  const fallback = '00000000-0000-4000-8000-000000000001';
  // Half-life 30 days: a 30-day-old vote counts 0.5. `other` sits in the fallback category, so its vote is detached.
  await db.pool.query('update categories set manual_offset=1.5 where id=$1', [category]);
  await db.pool.query('insert into category_votes values ($1,$2,1,$3)', [other, category, new Date(Date.now() - 30 * 86400000)]);
  const off = (await load())!;
  expect(off.fields.includeCategoryWeight).toBe(false);
  expect(off.article.categoryWeight).toBeNull();
  expect(selectContext(off.article, off.fields)).not.toHaveProperty('categoryWeight');
  await db.pool.query('update score_definitions set include_category_weight=true where id=$1', [score]);
  const on = (await load())!;
  expect(on.fields.includeCategoryWeight).toBe(true);
  expect(on.article.categoryWeight).toEqual({ preference: 0, signals: 1 });
  expect(selectContext(on.article, on.fields)).toEqual({ title: 'Title', category: 'KI & Agenten', categoryWeight: on.article.categoryWeight, tagWeights: on.article.tagWeights, sourceWeight: on.article.sourceWeight, content: 'Body' });
  expect(prepareContext({ taskKind: 'scores', fields: on.fields, article: on.article, generation: on.generation, prompt: on.prompt, questions: [on.prompt], tools: '', limits: classifier.limits })).toMatchObject({ kind: 'direct', direct: { request: { context: { categoryWeight: on.article.categoryWeight } } } });
  // A neutral vote lowers the category average below this category's positive offset and vote.
  await db.pool.query('insert into category_votes values ($1,$2,0,now())', [article, category]);
  expect((await load())!.article.categoryWeight).toEqual({ preference: 1, signals: 2 });
  await db.pool.query('delete from category_votes where article_id=$1', [article]);
  // The fallback category has no weight: null even with the flag on, and the context carries the explicit null.
  const catalog = new CatalogStore(db.db);
  expect(await catalog.setCategory(article, fallback)).toBe('ok');
  const unassigned = (await load())!;
  expect(unassigned.article.categoryWeight).toBeNull();
  expect(selectContext(unassigned.article, unassigned.fields)).toMatchObject({ categoryWeight: null });
  expect(await catalog.setCategory(article, category)).toBe('ok');
  expect((await load())!.article.categoryWeight).toEqual({ preference: 0, signals: 1 });
});

it('uses global prompt, projects disabled fields, and handles missing content and title-only', async () => {
  await db.pool.query('delete from score_category_prompts where score_id=$1 and category_id=$2', [score, category]);
  await db.pool.query('update score_definitions set include_content=false, include_category=false, include_tag_weights=false, include_source_weight=false, include_category_weight=false where id=$1', [score]);
  await db.pool.query('delete from article_contents where article_id=$1', [article]);
  await db.pool.query('update articles set content_revision=0 where id=$1', [article]);
  const input = await load();
  expect(input).toMatchObject({ prompt: 'global', article: { content: '', contentRevision: 0, tagWeights: [], sourceWeight: null, categoryWeight: null } });
  expect(selectContext(input!.article, input!.fields)).toEqual({ title: 'Title' });
  expect(prepareContext({ taskKind: 'scores', fields: input!.fields, article: input!.article, generation: input!.generation, prompt: input!.prompt, questions: [input!.prompt], tools: '', limits: classifier.limits }).kind).toBe('direct');
  await db.pool.query('update score_definitions set include_content=true where id=$1', [score]);
  expect(await processContextChunks((await load())!, {} as AiPort)).toEqual({ kind: 'needs_input', reason: 'missing_selected_content' });
});

it('fails closed for ownership, target, generation, definition and model changes', async () => {
  expect(await store.load(task, randomUUID(), models, signal)).toBeNull();
  expect(await store.load(randomUUID(), token, models, signal)).toBeNull();
  expect(await store.load(task, token, { ...models, generator: { ...generator, model: { ...generator.model, model: 'wrong' } } }, signal)).toBeNull();
  await db.pool.query("update model_roles set provider=null,model=null where role='scores'");
  expect(await load()).toBeNull();
  await db.pool.query("update model_roles set provider='fake',model='classifier' where role='scores'");
  await db.pool.query('update score_definitions set active=false where id=$1', [score]);
  expect(await load()).toBeNull();
  await db.pool.query('update score_definitions set active=true,deleted_at=now() where id=$1', [score]);
  expect(await load()).toBeNull();
  await db.pool.query('update score_definitions set deleted_at=null where id=$1', [score]);
  await db.pool.query("update processing_tasks set state='queued' where id=$1", [task]);
  expect(await load()).toBeNull();
  await db.pool.query("update processing_tasks set state='running',action='tags' where id=$1", [task]);
  expect(await load()).toBeNull();
  await db.pool.query("update processing_tasks set action='scores',score_target_id=$2 where id=$1", [task, randomUUID()]);
  expect(await load()).toBeNull();
  await db.pool.query('update processing_tasks set score_target_id=$2 where id=$1', [task, score]);
  const newer = (await db.pool.query("insert into processing_tasks(article_id,action,score_target_id,generation,state,created_at,updated_at) values ($1,'scores',$2,4,'failed',now(),now()) returning id", [article, score])).rows[0].id;
  expect(await load()).toBeNull();
  await db.pool.query('delete from processing_tasks where id=$1', [newer]);
  expect(await load()).not.toBeNull();
});

it('captures assignment and epoch fences that reject subsequent changes', async () => {
  const first = (await load())!;
  const catalog = new CatalogStore(db.db);
  expect(await catalog.setCategory(article, '00000000-0000-4000-8000-000000000003')).toBe('ok');
  const second = (await load())!;
  expect(second.owner.assignmentRevision).toBe(first.owner.assignmentRevision + 1);
  const candidate = { value: 50, inputSnapshot: { version: 1 as const, mode: 'classifier' as const, titleIncluded: true, contentIncluded: false }, basis: { ...first.owner, articleId: article, scoreId: score, generation: first.generation, contentRevision: 0, condensed: false as const, limited: false as const }, coverage: { selected: false, length: 0, intervals: [], missing: [], complete: true as const } };
  expect(await new ScoreStore(db.db).publishCandidate(candidate, new Date())).toBe(false);
  await catalog.saveModelRole({ role: 'scores', primary: { provider: 'fake', model: 'new' }, fallback: null });
  expect(await load()).toBeNull();
  expect(await new ScoreStore(db.db).publishCandidate({ ...candidate, basis: { ...candidate.basis, assignmentRevision: second.owner.assignmentRevision } }, new Date())).toBe(false);
});

it('uses a fresh snapshot for all votes after waiting for the article lock', async () => {
  await db.pool.query("update model_roles set model='classifier' where role='scores'");
  await db.pool.query('update score_definitions set include_tag_weights=true, include_source_weight=true, include_category_weight=true where id=$1', [score]);
  // The fence test above moved the article to another category; its weight is the one under test here.
  await db.pool.query('update articles set category_id=$2 where id=$1', [article, category]);
  // A third article in the same source, category and tag, voted on while the score input waits for the article lock.
  const third = (await db.pool.query("insert into articles(context_id,freshrss_id,source_id,category_id,imported_at) values ($1,'three',$2,$3,now()) returning id", [context, source, category])).rows[0].id as string;
  await db.pool.query('insert into article_tags values ($1,$2)', [third, tag]);
  const before = (await load())!;
  const client = await db.pool.connect();
  let pending: ReturnType<typeof load> | undefined;
  try {
    await client.query('begin');
    await client.query('select id from articles where id=$1 for update', [article]);
    pending = load();
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = !!(await db.pool.query("select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like 'select id, title, category_id%'")).rowCount;
      if (!waiting) await delay(10);
    }
    expect(waiting).toBe(true);
    expect(await new PreferenceStore(db.pool).vote(third, -1, [{ type: 'tag', id: tag }, { type: 'source', id: source }, { type: 'category', id: category }])).toBe('ok');
    await client.query('commit');
    const captured = (await pending)!;
    expect(captured.article.tagWeights[0]!.signals).toBe(before.article.tagWeights[0]!.signals + 1);
    expect(captured.article.sourceWeight!.signals).toBe(before.article.sourceWeight!.signals + 1);
    expect(captured.article.categoryWeight!.signals).toBe(before.article.categoryWeight!.signals + 1);
  } finally { await client.query('rollback'); client.release(); if (pending) await pending; }
  const after = (await load())!;
  expect(after.article.tagWeights).toEqual((await pending)!.article.tagWeights);
  expect(after.article.sourceWeight).toEqual((await pending)!.article.sourceWeight);
  expect(after.article.categoryWeight).toEqual((await pending)!.article.categoryWeight);
});

it('captures the new article basis after waiting for an assignment change', async () => {
  await db.pool.query("update model_roles set model='classifier' where role='scores'");
  const client = await db.pool.connect();
  let pending: ReturnType<typeof load> | undefined;
  try {
    await client.query('begin');
    await client.query('update articles set assignment_revision=assignment_revision+1 where id=$1', [article]);
    pending = load();
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = !!(await db.pool.query("select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like 'select id, title, category_id%'")).rowCount;
      if (!waiting) await delay(10);
    }
    expect(waiting).toBe(true);
    await client.query('commit');
    const captured = await pending;
    expect(captured).not.toBeNull();
    expect(captured!.owner.assignmentRevision).toBe((await db.pool.query('select assignment_revision from articles where id=$1', [article])).rows[0].assignment_revision);
  } finally { await client.query('rollback'); client.release(); if (pending) await pending; }
});

it('serializes merge against capture and fences the pre-merge basis', async () => {
  const target = (await db.pool.query("insert into tags(label,key) values ('Merged','') returning id")).rows[0].id;
  const client = await db.pool.connect();
  let pending: ReturnType<typeof load> | undefined;
  let merging: ReturnType<TagMergeStore['merge']> | undefined;
  try {
    await client.query('begin');
    await client.query('select id from articles where id=$1 for update', [article]);
    pending = load();
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = !!(await db.pool.query("select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like 'select id, title, category_id%'")).rowCount;
      if (!waiting) await delay(10);
    }
    expect(waiting).toBe(true);
    merging = new TagMergeStore(db.pool).merge(target, [tag]);
    waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = !!(await db.pool.query("select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like 'select revision from catalog_epoch%for update'")).rowCount;
      if (!waiting) await delay(10);
    }
    expect(waiting).toBe(true);
    await client.query('commit');
    const before = (await pending)!;
    expect(before.article.tagWeights[0]!.tag).toBe('Relevant');
    expect(await merging).toBe('ok');
    const after = (await load())!;
    expect(after.article.tagWeights[0]!.tag).toBe('Merged');
    expect(after.owner.catalogEpoch).toBe(before.owner.catalogEpoch + 1);
    expect(after.owner.assignmentRevision).toBe(before.owner.assignmentRevision + 1);
  } finally { await client.query('rollback'); client.release(); if (pending) await pending; if (merging) await merging; }
});

it('rejects a newer generation inserted while waiting for the article lock', async () => {
  const client = await db.pool.connect();
  let pending: ReturnType<typeof load> | undefined;
  try {
    await client.query('begin');
    await client.query('select id from articles where id=$1 for update', [article]);
    await client.query("insert into processing_tasks(article_id,action,score_target_id,generation,state,created_at,updated_at) values ($1,'scores',$2,5,'failed',now(),now())", [article, score]);
    pending = load();
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = !!(await db.pool.query("select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like 'select id, title, category_id%'")).rowCount;
      if (!waiting) await delay(10);
    }
    expect(waiting).toBe(true);
    await client.query('commit');
    expect(await pending).toBeNull();
  } finally { await client.query('rollback'); client.release(); if (pending) await pending; }
});
