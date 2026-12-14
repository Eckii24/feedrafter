import { modelRoleNames, type ModelReference, type ModelRole } from './settings.js';

/**
 * Which model each role may use. The rules here are the ones the running code enforces, not preferences:
 * the worker refuses to start local processing unless the five processing roles hold exactly the pinned
 * pairs, and the Pi runtime refuses every other model with "Unsupported ... route" or "Unmapped AI model"
 * (it pins the classifier and the generator to one route, one context size and one price each).
 * The model a request uses comes from these pins, never from the stored row, so an unsupported stored
 * value would only break tasks. This module is the single place that lists the served pairs.
 */
export type ModelRoleKind = 'classifier' | 'generator';
export type ModelOption = ModelReference & { label: string };

/** The classifier route (TypeSafe System One) and the generator route (OpenAI Codex), as pinned in the runtime. */
export const servedModels: Record<ModelRoleKind, ModelOption> = {
  classifier: { provider: 'typesafe', model: 'jev-latest', label: 'TypeSafe · jev-latest (Klassifizierer)' },
  generator: { provider: 'openai-codex', model: 'gpt-6-luna', label: 'OpenAI Codex · gpt-6-luna (Textmodell)' },
};

export type ModelRolePolicy = {
  /** null for roles no code path runs. */
  kind: ModelRoleKind | null;
  /** Whether the pipeline can run with the role unset. The five processing roles cannot: the worker would refuse to start. */
  nullable: boolean;
  /** The value the deployment ships with; `null` means unset. `undefined` when the role has no default in code. */
  default: ModelReference | null | undefined;
};

const classifierRole = { kind: 'classifier', nullable: false, default: pair('classifier') } as const;
const generatorRole = { kind: 'generator', nullable: false, default: pair('generator') } as const;
const unusedRole = { kind: null, nullable: true, default: undefined } as const;

/** Roles the code runs. `summary` is optional: unset and the generator pair both enable summaries, any other pair disables them. */
export const modelRolePolicies: Record<ModelRole, ModelRolePolicy> = {
  quality: classifierRole,
  category: classifierRole,
  scores: classifierRole,
  tags: generatorRole,
  context_reduction: generatorRole,
  summary: { kind: 'generator', nullable: true, default: null },
  /** Formats the text of bookmarked articles; unset follows the summary role (both run on the generator). */
  formatting: { kind: 'generator', nullable: true, default: null },
  extraction_agent: unusedRole,
  chat: unusedRole,
  transcription: unusedRole,
};

function pair(kind: ModelRoleKind): ModelReference { return { provider: servedModels[kind].provider, model: servedModels[kind].model }; }

export const isModelRole = (value: unknown): value is ModelRole => typeof value === 'string' && (modelRoleNames as readonly string[]).includes(value);

/** The pairs the runtime can serve for a role; empty for roles no code runs. */
export function modelOptions(role: ModelRole): ModelOption[] {
  const kind = modelRolePolicies[role].kind;
  return kind ? [servedModels[kind]] : [];
}

/** A stored or requested pair is acceptable when it is offered for the role, or unset where the role allows that. */
export function isServedValue(role: ModelRole, value: ModelReference | null): boolean {
  if (value === null) return modelRolePolicies[role].nullable;
  return modelOptions(role).some(option => option.provider === value.provider && option.model === value.model);
}

/** More than one choice (including "unset") means the select has something to choose; otherwise the role is shown read-only. */
export function isRoleEditable(role: ModelRole): boolean {
  return modelOptions(role).length + (modelRolePolicies[role].nullable ? 1 : 0) > 1;
}

export type ModelRolePatch = { provider: string | null; model: string | null };

/**
 * Validates one PATCH for a role and returns the new primary pair. `used` is whether this deployment runs the role.
 * Throws RangeError with a short reason: unused role, half a pair, a pair that is not offered, or unset where not allowed.
 */
export function validateModelRolePatch(role: ModelRole, patch: ModelRolePatch, used: boolean): ModelReference | null {
  if (!isModelRole(role)) throw new RangeError('Unknown model role');
  if (!used) throw new RangeError('This role is not used by this deployment');
  if (!patch || typeof patch !== 'object') throw new RangeError('provider and model are required');
  const { provider, model } = patch;
  if ((provider === null) !== (model === null)) throw new RangeError('provider and model must both be set or both be null');
  if (provider === null || model === null) {
    if (!modelRolePolicies[role].nullable) throw new RangeError(`The role ${role} cannot be unset`);
    return null;
  }
  if (typeof provider !== 'string' || typeof model !== 'string') throw new RangeError('provider and model must be strings');
  const reference = { provider, model };
  if (!isServedValue(role, reference)) throw new RangeError(`${provider}/${model} is not offered for the role ${role}`);
  return reference;
}
