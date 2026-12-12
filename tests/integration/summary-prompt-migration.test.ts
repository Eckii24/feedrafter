import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { defaultSummaryPrompt, validateSummaryPrompt } from '../../src/shared/summaries.js';

const databases: Array<Awaited<ReturnType<typeof createUsageDatabase>>> = [];
afterAll(async () => { await Promise.all(databases.map(db => db.dispose())); });

/** A database exactly as an earlier release left it: every migration before `next`. */
async function previousRelease(next = '0031_summary_prompt_mermaid') {
  const db = await createUsageDatabase();
  databases.push(db);
  const folder = await mkdtemp(join(tmpdir(), 'summary-prompt-old-'));
  try {
    await mkdir(join(folder, 'meta'));
    const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
    const end = journal.entries.findIndex(entry => entry.tag === next);
    expect(end).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, end);
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    for (const entry of journal.entries) await copyFile(`drizzle/${entry.tag}.sql`, join(folder, `${entry.tag}.sql`));
    await migrateDatabase(db.pool, folder);
  } finally { await rm(folder, { recursive: true, force: true }); }
  return db;
}

it('moves the unedited previous default to the Mermaid prompt and changes the column default', async () => {
  const db = await previousRelease();
  await db.pool.query('insert into app_settings(id) values (1)');
  const previous = (await db.pool.query('select summary_prompt from app_settings')).rows[0].summary_prompt as string;
  expect(previous).not.toBe(defaultSummaryPrompt);
  expect(previous).not.toContain('Mermaid');
  await migrateDatabase(db.pool);
  await migrateDatabase(db.pool);
  expect((await db.pool.query('select summary_prompt from app_settings')).rows[0].summary_prompt).toBe(defaultSummaryPrompt);
  expect(defaultSummaryPrompt).toContain('```mermaid');
  expect(() => validateSummaryPrompt(defaultSummaryPrompt)).not.toThrow();
  await db.pool.query('delete from app_settings');
  expect((await db.pool.query('insert into app_settings(id) values (1) returning summary_prompt')).rows[0].summary_prompt).toBe(defaultSummaryPrompt);
}, 90000);

it('moves the unedited single-diagram default (0031) to the multiple-diagram prompt', async () => {
  const db = await previousRelease('0032_summary_prompt_multiple_diagrams');
  await db.pool.query('insert into app_settings(id) values (1)');
  const previous = (await db.pool.query('select summary_prompt from app_settings')).rows[0].summary_prompt as string;
  expect(previous).toContain('genau ein Mermaid-Diagramm');
  await migrateDatabase(db.pool);
  expect((await db.pool.query('select summary_prompt from app_settings')).rows[0].summary_prompt).toBe(defaultSummaryPrompt);
  expect(defaultSummaryPrompt).toContain('eigenes Diagramm');
}, 90000);

it('keeps an edited summary prompt', async () => {
  const db = await previousRelease();
  await db.pool.query("insert into app_settings(id, summary_prompt) values (1, 'Eigener Prompt.')");
  await migrateDatabase(db.pool);
  expect((await db.pool.query('select summary_prompt from app_settings')).rows[0].summary_prompt).toBe('Eigener Prompt.');
}, 90000);
