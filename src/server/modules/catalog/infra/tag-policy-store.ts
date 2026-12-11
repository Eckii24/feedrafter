import type pg from 'pg';
import { DEFAULT_TAG_POLICY, tagPolicyProblem, type TagPolicy } from '../../../../shared/tag-policy.js';

type Row = { tag_catalog_limit: number; tag_new_per_article: number; tag_cleanup_target: number };
const fromRow = (row: Row | undefined): TagPolicy => row ? { catalogLimit: row.tag_catalog_limit, newTagsPerArticle: row.tag_new_per_article, cleanupTarget: row.tag_cleanup_target } : DEFAULT_TAG_POLICY;

/**
 * Reads the stored policy on the caller's connection. Writers hold the catalog epoch exclusively, so a
 * reader that holds the epoch lock (share or exclusive) sees a policy consistent with the revision it read.
 */
export async function readTagPolicy(db: Pick<pg.Pool, 'query'>): Promise<TagPolicy> {
  return fromRow((await db.query<Row>('select tag_catalog_limit, tag_new_per_article, tag_cleanup_target from app_settings where id = 1')).rows[0]);
}

export type TagPolicyPatchResult = { kind: 'ok'; policy: TagPolicy } | { kind: 'invalid'; message: string };

export class TagPolicyStore {
  constructor(private readonly pool: pg.Pool) {}

  get() { return readTagPolicy(this.pool); }

  /**
   * Merges the patch into the stored policy and validates the result as a whole. A change advances the
   * catalog epoch: in-flight tag tasks were prompted with the old limits and must not publish under new ones.
   */
  async patch(patch: Partial<TagPolicy>): Promise<TagPolicyPatchResult> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      if (!(await client.query('select revision from catalog_epoch where id = 1 for update')).rowCount) throw new Error('Missing catalog epoch');
      await client.query('insert into app_settings (id) values (1) on conflict (id) do nothing');
      const current = fromRow((await client.query<Row>('select tag_catalog_limit, tag_new_per_article, tag_cleanup_target from app_settings where id = 1 for update')).rows[0]);
      const next = { ...current, ...patch };
      const problem = tagPolicyProblem(next);
      if (problem) { await client.query('rollback'); return { kind: 'invalid', message: problem }; }
      if (next.catalogLimit !== current.catalogLimit || next.newTagsPerArticle !== current.newTagsPerArticle || next.cleanupTarget !== current.cleanupTarget) {
        await client.query('update app_settings set tag_catalog_limit = $1, tag_new_per_article = $2, tag_cleanup_target = $3 where id = 1', [next.catalogLimit, next.newTagsPerArticle, next.cleanupTarget]);
        await client.query('update catalog_epoch set revision = revision + 1 where id = 1');
      }
      await client.query('commit');
      return { kind: 'ok', policy: next };
    } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
  }
}
