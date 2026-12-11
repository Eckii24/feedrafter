import type pg from 'pg';
import { readTagPolicy } from './tag-policy-store.js';

type Tag = { id: string; key: string };
type TagRef = { id: string; label: string };
export type TagMergeGroup = { target: TagRef; sources: TagRef[] };
type Suggestion = { source_tag_id: string; target_tag_id: string; source_key: string; target_key: string };

// Deliberately lexical, not a claim that two topics mean the same thing. Preserve +/# etc. (C++ ≠ C#).
const words = (key: string) => key.split(/[\s_-]+/u).filter(Boolean).map(word => word.replace(/^(\p{L}{5,})(?:en|s)$/u, '$1'));
function similar(a: string[], b: string[]): boolean {
  const compact = a.join('');
  if (compact.length >= 4 && compact === b.join('')) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.length === short.length + 1 && (short.length >= 2 || (short[0]?.length ?? 0) >= 6) && short.every(word => long.includes(word));
}

/** One disjoint proposal per source. Input order prefers the most-used, then shorter label. */
function propose(tags: Tag[], budget: number): Suggestion[] {
  const candidates = tags.map(tag => ({ ...tag, words: words(tag.key) }));
  const used = new Set<string>();
  const result: Suggestion[] = [];
  for (const [i, target] of candidates.entries()) {
    if (used.has(target.id)) continue;
    used.add(target.id);
    for (const source of candidates.slice(i + 1)) {
      if (used.has(source.id) || !similar(target.words, source.words)) continue;
      used.add(source.id);
      result.push({ source_tag_id: source.id, target_tag_id: target.id, source_key: source.key, target_key: target.key });
      if (result.length >= budget) return result;
    }
  }
  return result;
}

/** Atomically replaces suggestions on catalog changes at the high watermark; never merges anything. */
export async function refreshTagCleanup(pool: pg.Pool, previousRevision?: number): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const revision = (await client.query<{ revision: number }>('select revision from catalog_epoch where id=1 for share')).rows[0]?.revision;
    if (revision === undefined) throw new Error('Missing catalog epoch');
    if (revision !== previousRevision) {
      // Policy changes advance the epoch under an exclusive lock, so this policy matches the revision read above.
      const { catalogLimit, cleanupTarget } = await readTagPolicy(client);
      const active = (await client.query<{ n: number }>('select count(*)::int as n from tags where archived_at is null')).rows[0]!.n;
      if (active >= catalogLimit) {
        const options = await client.query<Tag>(`select id, key from tags t where archived_at is null
          order by (select count(*) from article_tags at where at.tag_id=t.id) desc, length(label), key, id limit 400`);
        const suggestions = propose(options.rows, Math.min(60, active - cleanupTarget));
        await client.query('delete from tag_merge_suggestions');
        if (suggestions.length) await client.query(`insert into tag_merge_suggestions (source_tag_id,target_tag_id,source_key,target_key)
          select source_tag_id,target_tag_id,source_key,target_key
          from jsonb_to_recordset($1::jsonb) as p(source_tag_id uuid,target_tag_id uuid,source_key text,target_key text)`, [JSON.stringify(suggestions)]);
      } else if (active <= cleanupTarget) await client.query('delete from tag_merge_suggestions');
      // Now between high and low watermarks: keep valid suggestions from the last run.
    }
    await client.query('commit');
    return revision;
  } catch (error) { await client.query('rollback'); throw error; }
  finally { client.release(); }
}

/** Filter out stale proposals after archive, delete or a rename. */
export async function tagCleanupGroups(pool: pg.Pool): Promise<TagMergeGroup[]> {
  const { rows } = await pool.query<{ source_id: string; source_label: string; target_id: string; target_label: string }>(`select s.id source_id, s.label source_label, t.id target_id, t.label target_label
    from tag_merge_suggestions m
    join tags s on s.id=m.source_tag_id and s.key=m.source_key and s.archived_at is null
    join tags t on t.id=m.target_tag_id and t.key=m.target_key and t.archived_at is null
    order by t.label, t.id, s.label, s.id`);
  const groups = new Map<string, TagMergeGroup>();
  for (const row of rows) {
    const group = groups.get(row.target_id) ?? { target: { id: row.target_id, label: row.target_label }, sources: [] };
    group.sources.push({ id: row.source_id, label: row.source_label });
    groups.set(row.target_id, group);
  }
  return [...groups.values()];
}

/** Worker-only periodic maintenance; no provider call, with at most one run at a time. */
export function startTagCleanup(pool: pg.Pool) {
  let revision: number | undefined;
  let running: Promise<void> | undefined;
  const tick = () => {
    running ??= refreshTagCleanup(pool, revision).then(value => { revision = value; })
      .catch(() => { console.error('Tag cleanup suggestions could not be refreshed'); })
      .finally(() => { running = undefined; });
  };
  tick();
  const timer = setInterval(tick, 60_000);
  timer.unref();
  return { async close() { clearInterval(timer); await running; } };
}
