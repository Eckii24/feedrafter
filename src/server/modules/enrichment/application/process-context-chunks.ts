import { IncompatibleContextPlanError, type ContextStore } from '../infra/context-store.js';
import type { ScoreHandoff } from '../infra/score-handoff.js';
import type { AiOutcome, AiPort, JsonObject } from '../../../kernel/ai/ai.js';
import { prepareContext, selectContext, type ContextInput, type ContextPlan } from './prepare-context.js';
import { copyRequestModel, measureRequest, modelLabel, validateRequestModel, type RequestModel } from '../../../kernel/ai/request-model.js';
import { renderScoreRequest, requestPlannerLimits, snapshotScoreInputs } from './score-context-request.js';
export type { VerifiedModel } from '../../../kernel/ai/request-model.js';
import { UsageAttemptError } from '../../../kernel/ai/usage-service.js';
import { scoreLongText, type LongTextScoreResult } from './score-long-text.js';
import type { ScoreLevels } from '../../../../shared/scores.js';
import type { ScoreInputSnapshot } from '../../../../shared/score-input-snapshot.js';

export type ScoreContextTask = Readonly<{
  owner: Readonly<{ taskId: string; executionToken: string; assignmentRevision: number; catalogEpoch: number; handoff?: ScoreHandoff }>;
  scoreId: string;
  prompt: string;
  /** Descriptive levels 0..4; defaults apply when absent. */
  levels?: ScoreLevels;
  article: ContextInput['article'];
  fields: ContextInput['fields'];
  generation: number;
  classifier: RequestModel;
  generator: RequestModel;
  signal: AbortSignal;
}>;
export type ScoreCandidate = Readonly<{
  value: number;
  basis: Readonly<{ taskId: string; executionToken: string; scoreId: string; articleId: string; contentRevision: number; assignmentRevision: number; catalogEpoch: number; generation: number; condensed: boolean; limited: boolean; model?: string; handoff?: ScoreHandoff }>;
  coverage: ContextPlan['coverage'];
  inputSnapshot: ScoreInputSnapshot;
}>;
export type ScoreExecution = AiOutcome<ScoreCandidate> | { kind: 'unsupported_chunks' } | { kind: 'needs_input'; reason: 'missing_selected_content' | 'evidence_missing' | 'incompatible_context_plan' } | LongTextScoreResult;

/** Direct candidates or persisted evidence only. C14 must fence any publication. */
export async function processContextChunks(inputTask: ScoreContextTask, ai: AiPort, store?: Pick<ContextStore, 'save' | 'resume' | 'claimRepair' | 'checkDirect'>): Promise<ScoreExecution> {
  const task = { ...inputTask, owner: { ...inputTask.owner, ...(inputTask.owner.handoff ? { handoff: structuredClone(inputTask.owner.handoff) } : {}) }, article: structuredClone(inputTask.article), fields: { ...inputTask.fields }, classifier: copyRequestModel(inputTask.classifier), generator: copyRequestModel(inputTask.generator) };
  if (!task.owner?.taskId?.trim() || !task.owner.executionToken?.trim() || !Number.isSafeInteger(task.owner.assignmentRevision) || task.owner.assignmentRevision < 0 || !Number.isInteger(task.owner.catalogEpoch) || task.owner.catalogEpoch < 0 || task.owner.catalogEpoch > 2147483647 || !task.scoreId?.trim() || !task.prompt?.trim() || !task.signal || typeof task.signal.addEventListener !== 'function') throw new RangeError('invalid score task');
  if (!task.article || typeof task.article.id !== 'string' || !task.article.id.trim() || !Number.isSafeInteger(task.article.contentRevision) || task.article.contentRevision < 0 || !Number.isSafeInteger(task.generation) || task.generation < 0 || typeof task.article.content !== 'string' || typeof task.fields?.includeContent !== 'boolean') throw new RangeError('invalid context identity');
  if (task.fields.includeContent && (!task.article.content.trim() || task.article.contentRevision === 0)) return { kind: 'needs_input', reason: 'missing_selected_content' };
  validateRequestModel(task.classifier);
  validateRequestModel(task.generator);
  const requestFor = (state: JsonObject) => renderScoreRequest(task.classifier.model, task.prompt, state, task.levels);
  const selected = selectContext(task.article, task.fields);
  const direct = measureRequest(task.classifier, requestFor(selected));
  const directSize = direct.inputTokens;
  // AC5: the complete text goes to the classifier whenever it fits; otherwise one
  // direct generator rating with the same criteria, never a per-score evidence chain.
  if (!direct.fits) return task.fields.includeContent ? scoreLongText(task, ai) : { kind: 'unsupported_chunks' };
  // Convert the planner envelope to exactly the request passed to classify.
  // Its other fields never enter the classifier state.
  const tokenizer = (serialized: string): number => {
    const envelope = JSON.parse(serialized) as { context: JsonObject };
    return measureRequest(task.classifier, requestFor(envelope.context)).inputTokens;
  };
  const input: ContextInput = { taskKind: 'scores', scoreTargetId: task.scoreId, fields: task.fields, article: task.article, generation: task.generation, prompt: task.prompt, questions: [task.prompt], tools: '', limits: requestPlannerLimits(task.classifier), tokenizer, sizing: 'kind' in task.classifier ? 'utf8-bytes' : 'provider' };
  const plan = prepareContext(input);
  if (plan.kind !== 'direct') return task.fields.includeContent ? scoreLongText(task, ai) : { kind: 'unsupported_chunks' };
  if (store) {
    try {
      if (!await store.checkDirect(task.owner, input)) throw new Error('stale context task');
    } catch (error) {
      if (error instanceof IncompatibleContextPlanError) return { kind: 'needs_input', reason: 'incompatible_context_plan' };
      throw error;
    }
  }
  const request = requestFor(plan.direct.request.context);
  const inputSnapshot = snapshotScoreInputs(plan.direct.request.context, 'classifier');
  // Recount the exact immutable request immediately before dispatch.
  const measured = measureRequest(task.classifier, request);
  if (measured.inputTokens !== directSize || measured.inputTokens !== plan.direct.inputTokens || !measured.fits) throw new RangeError(`classifier request exceeds ${'kind' in task.classifier ? 'unverified local' : 'verified'} limits`);
  let outcome;
  try { outcome = await ai.classify(request, { bucket: 'classifier', taskId: task.owner.taskId, signal: task.signal }); }
  catch (error) {
    if (error instanceof UsageAttemptError && error.kind === 'auth') return { kind: 'paused_auth' };
    // The estimate is not a tokenizer: the provider's own context refusal is the routing signal.
    if (error instanceof UsageAttemptError && error.kind === 'context_limit' && task.fields.includeContent) return scoreLongText(task, ai);
    throw error;
  }
  if (outcome.kind !== 'completed') return outcome;
  const answers = outcome.value.answers;
  const answer = answers?.score;
  if (!answers || Object.keys(answers).length !== 1 || !answer || answer.type !== 'score' || !Number.isFinite(answer.score) || answer.score < 0 || answer.score > 4) throw new RangeError('invalid native score index');
  return { kind: 'completed', value: { value: 100 * answer.score / 4, basis: { taskId: task.owner.taskId, executionToken: task.owner.executionToken, scoreId: task.scoreId, articleId: task.article.id, contentRevision: task.article.contentRevision, assignmentRevision: task.owner.assignmentRevision, catalogEpoch: task.owner.catalogEpoch, generation: task.generation, condensed: false, limited: false, model: modelLabel(task.classifier.model), ...(task.owner.handoff ? { handoff: task.owner.handoff } : {}) }, coverage: plan.coverage, inputSnapshot } };
}
