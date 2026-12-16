import type pg from 'pg';

export type PublishedContentRow = { revision: number | null; article_revision: number; text: string | null; quality: string | null; limitation: string | null; captured_at: Date | null;
  formatted_text: string | null; formatted_revision: number | null; formatted_at: Date | null; formatted_model: string | null; format_state: string | null; format_error: string | null };

/** The published content of an article (null fields when none was published); undefined for an unknown article. */
export async function readPublishedContent(pool: pg.Pool, articleId: string): Promise<PublishedContentRow | undefined> {
  const result = await pool.query<PublishedContentRow>(
    `select a.content_revision as article_revision, c.revision, c.text, c.quality, c.limitation, c.captured_at,
       f.text as formatted_text, f.content_revision as formatted_revision, f.completed_at as formatted_at, f.model as formatted_model,
       t.state as format_state, t.error_code as format_error
     from articles a left join article_contents c on c.article_id = a.id left join article_formatted_contents f on f.article_id = a.id
     left join lateral (select state, error_code from processing_tasks x where x.article_id = a.id and x.action = 'format' order by x.generation desc limit 1) t on true
     where a.id = $1`, [articleId],
  );
  return result.rows[0];
}

export type ProcessingRow = { kind: string; url: string | null; content_revision: number; has_content: boolean; has_conflicting_task: boolean; task_id: string | null; action: string; generation: number; state: string; error_code: string | null; score_target_id: string | null; created_at: Date; updated_at: Date; started_at: Date | null; ended_at: Date | null };

/**
 * The article's processing facts and all its tasks (preparation, category, tags, scores, summary, formatting, Karakeep), oldest first: one row per task, or one
 * row with null task fields when there is none. Empty for an unknown article. Task payloads and credentials are not read.
 */
export async function readProcessingState(pool: pg.Pool, articleId: string): Promise<ProcessingRow[]> {
  const result = await pool.query<ProcessingRow>(`select a.kind, a.url, a.content_revision, exists(select 1 from article_contents c where c.article_id = a.id) as has_content, exists(select 1 from processing_tasks x where x.article_id = a.id and (x.action in ('category', 'tags', 'scores') or x.state in ('waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input'))) as has_conflicting_task, t.id as task_id, t.action, t.generation, t.state, t.error_code, t.score_target_id, t.created_at, t.updated_at, t.started_at, t.ended_at
      from articles a left join processing_tasks t on t.article_id = a.id
      where a.id = $1 order by t.created_at, t.id`, [articleId]);
  return result.rows;
}
