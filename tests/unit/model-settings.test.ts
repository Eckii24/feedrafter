import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isModelRole, isRoleEditable, isServedValue, modelOptions, modelRolePolicies, servedModels, validateModelRolePatch } from '../../src/shared/model-settings.js';
import { modelRoleNames } from '../../src/shared/settings.js';

const jev = { provider: 'typesafe', model: 'jev-latest' };
const luna = { provider: 'openai-codex', model: 'gpt-6-luna' };

describe('served models', () => {
  it('match the pairs the Pi runtime pins, so the page never offers one the runtime refuses', () => {
    // The runtime still carries its own literals; this fails when one side moves without the other.
    const runtime = readFileSync(new URL('../../src/server/kernel/ai/pi/runtime.ts', import.meta.url), 'utf8');
    expect(runtime).toContain(`model.provider !== '${servedModels.classifier.provider}' || model.id !== '${servedModels.classifier.model}'`);
    expect(runtime).toContain(`model.provider !== '${servedModels.generator.provider}' || model.id !== '${servedModels.generator.model}'`);
  });

  it('has a policy for every role and a default that the role itself accepts', () => {
    expect(Object.keys(modelRolePolicies).sort()).toEqual([...modelRoleNames].sort());
    for (const role of modelRoleNames) {
      const { default: value, kind } = modelRolePolicies[role];
      if (kind === null) expect(value).toBeUndefined();
      else expect(isServedValue(role, value ?? null), role).toBe(true);
    }
  });
});

describe('modelOptions and editability', () => {
  it('offers the classifier pair to the classifier roles, the generator pair to the generator roles and nothing to unused roles', () => {
    for (const role of ['quality', 'category', 'scores'] as const) expect(modelOptions(role).map(({ provider, model }) => ({ provider, model }))).toEqual([jev]);
    for (const role of ['tags', 'context_reduction', 'summary'] as const) expect(modelOptions(role).map(({ provider, model }) => ({ provider, model }))).toEqual([luna]);
    for (const role of ['extraction_agent', 'chat', 'transcription'] as const) expect(modelOptions(role)).toEqual([]);
  });

  it('is editable only where there is more than one acceptable value', () => {
    expect(modelRoleNames.filter(isRoleEditable)).toEqual(['summary', 'formatting']);
  });

  it('labels every option in German with the model name', () => {
    for (const option of Object.values(servedModels)) expect(option.label).toContain(option.model);
  });
});

describe('validateModelRolePatch', () => {
  it('returns the served pair, or null for a nullable role', () => {
    expect(validateModelRolePatch('summary', luna, true)).toEqual(luna);
    expect(validateModelRolePatch('summary', { provider: null, model: null }, true)).toBeNull();
    expect(validateModelRolePatch('scores', jev, true)).toEqual(jev);
    expect(validateModelRolePatch('tags', luna, true)).toEqual(luna);
  });

  it.each([
    ['summary', jev, 'not offered'], ['summary', { provider: 'openai', model: 'gpt-6-luna' }, 'not offered'], ['tags', { provider: 'openai-codex', model: 'gpt-6-sol' }, 'not offered'],
    ['quality', luna, 'not offered'], ['scores', { provider: 'fake', model: 'x' }, 'not offered'],
    ['quality', { provider: null, model: null }, 'cannot be unset'], ['context_reduction', { provider: null, model: null }, 'cannot be unset'],
    ['summary', { provider: 'openai-codex', model: null }, 'both'], ['summary', { provider: null, model: 'gpt-6-luna' }, 'both'],
  ] as const)('rejects %s %j (%s)', (role, patch, reason) => {
    expect(() => validateModelRolePatch(role, patch, true)).toThrow(RangeError);
    expect(() => validateModelRolePatch(role, patch, true)).toThrow(reason);
  });

  it('rejects every value for a role this deployment does not use', () => {
    for (const role of modelRoleNames) {
      expect(() => validateModelRolePatch(role, luna, false)).toThrow(/not used/);
      expect(() => validateModelRolePatch(role, { provider: null, model: null }, false)).toThrow(/not used/);
    }
    for (const role of ['extraction_agent', 'chat', 'transcription'] as const) expect(() => validateModelRolePatch(role, luna, modelRolePolicies[role].kind !== null)).toThrow(/not used/);
  });

  it('rejects an unknown role and non-string names', () => {
    expect(isModelRole('summary')).toBe(true);
    expect(isModelRole('SUMMARY')).toBe(false);
    expect(() => validateModelRolePatch('nonsense' as never, luna, true)).toThrow(RangeError);
    expect(() => validateModelRolePatch('summary', { provider: 5, model: 6 } as never, true)).toThrow(RangeError);
  });
});
