import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { defaultListLayout, layoutDevices, resolveRow, type DeviceLayout, type ListLayout } from '../../src/shared/list-layout.js';

const views: ListLayout[] = [
  { desktop: { line2: ['title', 'scores'] }, mobile: {} },
  { desktop: { line2: ['title'] }, mobile: { line2: ['scores', 'title'] } },
  { desktop: { line1: ['title', 'scores'], line2: [] }, mobile: {} },
  { desktop: { line3: ['scores'] }, mobile: { line1: ['source'] } },
  { desktop: { line2: ['title', 'category'] }, mobile: {} },
  { desktop: {}, mobile: { line3: ['scores'] } },
  { desktop: { line1: ['scores'], line2: ['title', 'scores'] }, mobile: { line2: ['title', 'date'] } },
];
const settingsCases: (ListLayout | null)[] = [
  null,
  { desktop: {}, mobile: {} },
  { desktop: { line1: ['title', 'scores', 'source'], line2: [] }, mobile: { line1: ['source', 'title'] } },
  { desktop: { line2: ['title'], line3: ['scores'] }, mobile: { line3: ['title', 'scores'] } },
  { desktop: { line2: ['title', 'scores', 'category'] }, mobile: { line1: ['source', 'scores'] } },
];

/** The default before 0051: `scores` behind the title on mobile too. */
const oldDefault: ListLayout = { ...defaultListLayout, mobile: { ...defaultListLayout.mobile, line2: ['title', 'scores'] } };

/** What a row showed before 0051: `scores` in the title's line were dots on mobile. */
function before(device: 'desktop' | 'mobile', settings: ListLayout | null, view: ListLayout): DeviceLayout {
  const row = resolveRow(device, settings ?? oldDefault, view);
  if (device === 'desktop') return row;
  return { ...row, lines: row.lines.map(line => line.includes('title') ? line.map(item => item === 'scores' ? 'scoreDots' : item) : line) as DeviceLayout['lines'] };
}

it('0051 gives mobile rows that showed score dots `scoreDots`, without changing any row', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'score-dots-'));
  try {
    await mkdir(join(folder, 'meta'));
    const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
    journal.entries = journal.entries.filter(entry => entry.tag < '0051');
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    for (const entry of journal.entries) await copyFile(`drizzle/${entry.tag}.sql`, join(folder, `${entry.tag}.sql`));
    for (const settings of settingsCases) {
      const database = await createUsageDatabase();
      try {
        await migrateDatabase(database.pool, folder);
        await database.pool.query('insert into app_settings(id, list_layout) values (1, $1) on conflict (id) do update set list_layout = excluded.list_layout', [settings && JSON.stringify(settings)]);
        for (const [i, view] of views.entries()) await database.pool.query("insert into reader_views(name, position, filters, layout) values ($1, $2, '{}', $3)", [`test-${i}`, i, JSON.stringify(view)]);
        await migrateDatabase(database.pool);
        const stored = (await database.pool.query<{ list_layout: ListLayout | null }>('select list_layout from app_settings where id = 1')).rows[0]?.list_layout ?? null;
        const migrated = (await database.pool.query<{ layout: ListLayout }>("select layout from reader_views where name like 'test-%' order by name")).rows.map(row => row.layout);
        for (const [i, view] of views.entries()) for (const device of layoutDevices) {
          expect(resolveRow(device, stored ?? defaultListLayout, migrated[i]), `${JSON.stringify(settings)} view ${i} ${device}`).toEqual(before(device, settings, view));
        }
      } finally { await database.dispose(); }
    }
  } finally { await rm(folder, { recursive: true, force: true }); }
}, 120000);
