import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';

let database: Awaited<ReturnType<typeof createUsageDatabase>>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
const headers = { host: 'localhost:3000' };
const ready = async () => (await app.inject({ url: '/api/v1/health/ready', headers })).statusCode;

beforeAll(async () => {
  database = await createUsageDatabase();
  app = await buildHttpApp({ db: database.db, pool: database.pool, origin: 'http://localhost:3000', trustedProxies: [] });
}, 30000);
afterAll(async () => { try { if (app) await app.close(); } finally { if (database) await database.dispose(); } });

describe('usage migration', () => {
  it('upgrades 0004 conservatively, updates readiness, and reruns without changes', async () => {
    expect(await ready()).toBe(503);
    expect((await database.pool.query("select to_regclass('drizzle.__drizzle_migrations') as migrations")).rows[0].migrations).toBeNull();
    const folder = await mkdtemp(join(tmpdir(), 'usage-old-'));
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
      journal.entries = journal.entries.slice(0, 5);
      await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
      for (const entry of journal.entries) await copyFile(`drizzle/${entry.tag}.sql`, join(folder, `${entry.tag}.sql`));
      await migrateDatabase(database.pool, folder);
      expect(await ready()).toBe(503);
      await database.pool.query("update budget_settings set daily_requests=7 where bucket='automatic'; update model_roles set provider='edited', model='edited' where role='summary'; update categories set label='edited' where id='00000000-0000-4000-8000-000000000001'; insert into request_counters(day_utc,bucket,requests) values ('2026-01-01','automatic',42)");
      await database.pool.query("insert into usage_ledger(bucket,role,provider,model,occurred_at,status,input_tokens,output_tokens,audio_seconds) values ('automatic','summary','p','m','2026-01-01','reserved',null,null,null), ('automatic','summary','p','m','2026-01-02','succeeded',0,3,1), ('classifier','quality','p','m','2026-01-03','failed',2,null,null), ('interactive','chat','p','m','2026-01-04','reserved',5,0,null)");
      const before = (await database.pool.query('select * from usage_ledger order by occurred_at')).rows;
      const budgets = (await database.pool.query('select * from budget_settings order by bucket')).rows;
      const roles = (await database.pool.query('select * from model_roles order by role')).rows;
      const categories = (await database.pool.query('select * from categories order by id')).rows;
      const scores = (await database.pool.query('select * from score_definitions order by id')).rows;
      const context = (await database.pool.query("insert into import_contexts(instance,account) values ('legacy','test') returning id")).rows[0].id;
      const article = (await database.pool.query("insert into articles(context_id,freshrss_id,imported_at) values ($1,'legacy',now()) returning id", [context])).rows[0].id;
      await database.pool.query('insert into article_scores(article_id,score_id,value,calculated_at,content_revision,assignment_revision) values ($1,$2,42,now(),0,0)', [article, scores[0].id]);
      const tasks = (await database.pool.query('select * from processing_tasks order by id')).rows;
      const runs = (await database.pool.query('select * from processing_runs order by id')).rows;
      const counters = (await database.pool.query('select * from request_counters order by day_utc, bucket')).rows;
      const started = new Date();
      await migrateDatabase(database.pool);
      expect(await ready()).toBe(200);
      expect((await database.pool.query("select value,input_snapshot from article_scores s join score_definitions d on d.id = s.score_id where article_id=$1 and d.kind = 'model'", [article])).rows).toEqual([{ value: 42, input_snapshot: null }]);
      const after = (await database.pool.query('select * from usage_ledger order by occurred_at')).rows;
      for (let i = 0; i < before.length; i++) {
        const { owner_token, owner_pid, owner_backend_start, settled_at, outcome_code, task_id, turn_id, cost_usd, tokens_source, cost_source, ...oldColumns } = after[i];
        expect([owner_token, owner_pid, owner_backend_start, task_id, turn_id, cost_usd]).toEqual([null, null, null, null, null, null]);
        expect([tokens_source, cost_source]).toEqual(['unknown', 'unknown']);
        const legacyReservation = before[i].status === 'reserved';
        expect(oldColumns).toEqual({ ...before[i], ...(legacyReservation ? { status: 'uncertain' } : {}) });
        expect(outcome_code).toBe(legacyReservation ? 'legacy_ownerless_reservation' : null);
        if (legacyReservation) { expect(settled_at).toBeInstanceOf(Date); expect(settled_at.getTime()).toBeGreaterThanOrEqual(started.getTime() - 1000); expect(settled_at.getTime()).toBeLessThanOrEqual(Date.now()); } else expect(settled_at).toBeNull();
      }
      // Only the seeded JEV daily cap (2000) is cleared by 0012; every other budget is preserved.
      // 0041 adds an empty "today" extra to every bucket.
      expect((await database.pool.query('select * from budget_settings order by bucket')).rows).toEqual(budgets.map(row => ({ ...(row.bucket === 'classifier' && row.daily_requests === 2000 ? { ...row, daily_requests: null } : row), extra_requests: 0, extra_day_utc: null, extra_granted_at: null })));
      // 0036 only adds the unset formatting role; every existing role is preserved.
      const formattingRole = { role: 'formatting', provider: null, model: null, fallback_provider: null, fallback_model: null };
      expect((await database.pool.query('select * from model_roles order by role')).rows).toEqual([...roles, formattingRole].sort((a, b) => a.role < b.role ? -1 : 1));
      // 0019 adds a neutral category offset; the rest of every category row is untouched.
      const migratedCategories = (await database.pool.query('select * from categories order by id')).rows;
      expect(migratedCategories.every(row => row.manual_offset === 0)).toBe(true);
      expect(migratedCategories.map(row => { const copy = { ...row }; delete copy.manual_offset; return copy; })).toEqual(categories);
      expect((await database.pool.query('select count(*)::int as n from category_votes')).rows[0].n).toBe(0);
      // 0012 adds descriptive levels; existing prompts and fields stay unchanged.
      const migratedScores = (await database.pool.query("select * from score_definitions where kind = 'model' order by id")).rows;
      expect(migratedScores.map(row => { const copy = { ...row }; delete copy.levels; delete copy.auto_summary_min_score; delete copy.include_category_weight; delete copy.invert_colors; delete copy.position; delete copy.weight; delete copy.kind; return copy; })).toEqual(scores);
      expect(migratedScores.every(row => Array.isArray(row.levels) && row.levels.length === 5)).toBe(true);
      // 0018 adds the automatic summary threshold; existing definitions keep it off.
      expect(migratedScores.every(row => row.auto_summary_min_score === null)).toBe(true);
      // 0019 adds the optional category weight; existing definitions keep it off.
      expect(migratedScores.every(row => row.include_category_weight === false)).toBe(true);
      expect(migratedScores.every(row => row.invert_colors === false)).toBe(true);
      // The display order starts as the former order by name.
      expect([...migratedScores].sort((a, b) => a.position - b.position).map(row => row.name)).toEqual(migratedScores.map(row => row.name).sort((a, b) => a < b ? -1 : a > b ? 1 : 0));
      // 0021 adds FreshRSS read marking, off for existing settings rows.
      expect((await database.pool.query('select freshrss_mark_read from app_settings')).rows.every(row => row.freshrss_mark_read === false)).toBe(true);
      // 0020 adds the tag policy with the previously fixed values; existing settings rows keep behaving as before.
      const migratedSettings = (await database.pool.query('select tag_catalog_limit, tag_new_per_article, tag_cleanup_target from app_settings')).rows;
      expect(migratedSettings.every(row => row.tag_catalog_limit === 100 && row.tag_new_per_article === 3 && row.tag_cleanup_target === 80)).toBe(true);
      expect((await database.pool.query('select * from processing_tasks order by id')).rows).toEqual(tasks);
      expect((await database.pool.query('select * from processing_runs order by id')).rows).toEqual(runs);
      expect((await database.pool.query('select * from request_counters order by day_utc, bucket')).rows).toEqual(counters);
      expect((await database.pool.query('select requests from request_counters')).rows).toEqual([{ requests: 42 }]);
      expect((await database.pool.query("select daily_requests from budget_settings where bucket='automatic'")).rows[0].daily_requests).toBe(7);
      expect((await database.pool.query("select provider,model from model_roles where role='summary'")).rows[0]).toEqual({ provider: 'edited', model: 'edited' });
      expect((await database.pool.query("select label from categories where id='00000000-0000-4000-8000-000000000001'")).rows[0].label).toBe('edited');
      const versions = (await database.pool.query('select * from drizzle.__drizzle_migrations order by id')).rows;
      await migrateDatabase(database.pool);
      expect((await database.pool.query('select * from drizzle.__drizzle_migrations order by id')).rows).toEqual(versions);
      expect((await database.pool.query('select * from usage_ledger order by occurred_at')).rows).toEqual(after);
      await database.pool.query('insert into drizzle.__drizzle_migrations(hash,created_at) values ($1,$2)', ['mismatch', '9999999999999']);
      expect(await ready()).toBe(503);
      await database.pool.query("delete from drizzle.__drizzle_migrations where hash='mismatch'");
    } finally { await rm(folder, { recursive: true, force: true }); }
  });

  it('enforces ownership, state, provenance and amount constraints', async () => {
    const base = "insert into usage_ledger(bucket,role,provider,model,occurred_at,status,owner_token,owner_pid,owner_backend_start,settled_at,cost_usd,tokens_source,cost_source) values ('automatic','summary','p','m',now(),$1,$2,$3,$4,$5,$6,$7,$8)";
    const token = randomUUID();
    const row = ['reserved', token, 123, '2026-01-01T00:00:00.123456Z', null, null, 'unknown', 'unknown'];
    await database.pool.query(base, row);
    for (const patch of [
      { 1: null }, { 2: null }, { 3: null }, { 1: null, 2: null, 3: null }, { 2: 0 }, { 2: -1 }, { 4: new Date() }, { 0: 'other' },
      { 0: 'failed', 1: null }, { 0: 'failed', 6: 'invalid' }, { 0: 'failed', 7: 'invalid' },
      { 0: 'failed', 5: -1 }, { 0: 'failed', 5: 'NaN' }, { 0: 'failed', 5: 'Infinity' }, { 0: 'failed', 5: '-Infinity' },
    ]) {
      const values = [...row]; Object.assign(values, patch); if (values[1] === token) values[1] = randomUUID();
      await expect(database.pool.query(base, values)).rejects.toThrow();
    }
    await expect(database.pool.query(base, row)).rejects.toThrow();
    await database.pool.query(base, ['succeeded', null, null, null, null, 0, 'provider', 'provider']);
    for (const column of ['input_tokens', 'output_tokens', 'audio_seconds']) {
      for (const value of column === 'audio_seconds' ? ['-1', 'NaN', 'Infinity', '-Infinity'] : ['-1']) {
        await expect(database.pool.query(`insert into usage_ledger(bucket,role,provider,model,occurred_at,status,${column}) values ('automatic','summary','p','m',now(),'failed',$1)`, [value])).rejects.toThrow();
      }
    }
  });

  it('enforces the tag policy constraints in the database', async () => {
    await database.pool.query('insert into app_settings (id) values (1) on conflict (id) do nothing');
    const defaults = (await database.pool.query('select tag_catalog_limit, tag_new_per_article, tag_cleanup_target from app_settings where id=1')).rows[0];
    expect(defaults).toEqual({ tag_catalog_limit: 100, tag_new_per_article: 3, tag_cleanup_target: 80 });
    const update = (set: string) => database.pool.query(`update app_settings set ${set} where id=1`);
    for (const set of [
      'tag_catalog_limit=9, tag_cleanup_target=5', 'tag_catalog_limit=1001', 'tag_new_per_article=-1', 'tag_new_per_article=11',
      'tag_cleanup_target=0', 'tag_cleanup_target=100', 'tag_cleanup_target=101', 'tag_catalog_limit=80', 'tag_catalog_limit=50, tag_cleanup_target=50',
    ]) await expect(update(set)).rejects.toThrow(/settings_tag_/);
    await update('tag_catalog_limit=1000, tag_new_per_article=0, tag_cleanup_target=999');
    await update('tag_catalog_limit=10, tag_new_per_article=10, tag_cleanup_target=1');
    await update('tag_catalog_limit=100, tag_new_per_article=3, tag_cleanup_target=80');
    expect((await database.pool.query('select tag_catalog_limit, tag_new_per_article, tag_cleanup_target from app_settings where id=1')).rows[0]).toEqual(defaults);
  });

  it('migrates an empty database from scratch', async () => {
    const other = await createUsageDatabase();
    try {
      await migrateDatabase(other.pool);
      expect((await other.pool.query('select count(*)::int as n from drizzle.__drizzle_migrations')).rows[0].n).toBe(49);
      expect((await other.pool.query("select column_name from information_schema.columns where table_name='usage_ledger' and column_name='owner_token'")).rowCount).toBe(1);
      await migrateDatabase(other.pool);
      expect((await other.pool.query('select count(*)::int as n from drizzle.__drizzle_migrations')).rows[0].n).toBe(49);
    } finally { await other.dispose(); }
  }, 30000);
});
