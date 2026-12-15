import type pg from 'pg';
import { Check } from 'typebox/value';
import { scoreInputSnapshotSchema } from '../../../../shared/score-input-snapshot.js';

interface Row {
  article_id: string; score_target_id: string | null; name: string | null; active: boolean | null; deleted_at: Date | null;
  value: number | null; calculated_at: Date | null; content_revision: number | null; assignment_revision: number | null;
  current_content_revision: number; current_assignment_revision: number; condensed: boolean | null; limited: boolean | null; model: string | null; tags_unavailable: boolean | null; kind: string | null; provisional: boolean | null;
  input_snapshot?: unknown;
  generation: number | null; state: string | null; error_code: string | null;
}

export class ScoreReaderStore {
  constructor(private readonly pool: pg.Pool) {}

  // One statement gives article, definitions, saved results and task history one MVCC snapshot.
  async getForReader(articleId: string) {
    return (await this.getManyForReader([articleId], true))[0] ?? null;
  }

  async getManyForReader(articleIds: readonly string[], includeInputs = false) {
    const { rows } = await this.pool.query<Row>(`
      with latest_tasks as (
        select distinct on (article_id, score_target_id) article_id, score_target_id, generation, state, error_code
        from processing_tasks
        where article_id = any($1::uuid[]) and action = 'scores' and score_target_id is not null
        order by article_id, score_target_id, generation desc, created_at desc, id desc
      )
      select a.id article_id, d.id score_target_id, d.name, d.active, d.deleted_at, d.kind, s.provisional,
        s.value, s.calculated_at, s.content_revision, s.assignment_revision, s.condensed, s.limited, s.model, s.tags_unavailable,
        ${includeInputs ? 's.input_snapshot,' : ''}
        a.content_revision current_content_revision, a.assignment_revision current_assignment_revision,
        t.generation, t.state, t.error_code
      from articles a
      left join score_definitions d on true
      left join article_scores s on s.article_id = a.id and s.score_id = d.id
      left join latest_tasks t on t.article_id = a.id and t.score_target_id = d.id
      where a.id = any($1::uuid[])
      order by a.id, d.position, d.name, d.id`, [articleIds]);
    const grouped = new Map<string, Row[]>();
    for (const row of rows) {
      const group = grouped.get(row.article_id) ?? [];
      group.push(row); grouped.set(row.article_id, group);
    }
    return [...grouped].map(([articleId, group]) => ({ articleId, items: group.filter(row => row.score_target_id !== null).map(row => ({
      scoreTargetId: row.score_target_id!, name: row.name!, active: row.active!, deleted: row.deleted_at !== null, kind: row.kind === 'composite' ? 'composite' as const : 'model' as const, provisional: row.provisional ?? false,
      value: row.value, calculatedAt: row.calculated_at?.toISOString() ?? null,
      contentRevision: row.content_revision, assignmentRevision: row.assignment_revision,
      stale: row.value === null ? null : row.content_revision !== row.current_content_revision || row.assignment_revision !== row.current_assignment_revision,
      condensed: row.condensed, limited: row.limited, model: row.model, tagsUnavailable: row.tags_unavailable,
      ...(includeInputs ? { inputSnapshot: Check(scoreInputSnapshotSchema, row.input_snapshot) ? row.input_snapshot : null } : {}),
      latestTask: row.generation === null ? null : { generation: row.generation, state: row.state!, errorCode: row.error_code },
    })) }));
  }
}
