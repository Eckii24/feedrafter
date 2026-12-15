import { describe, expect, it } from 'vitest';
import { modelRoleNames } from '../../src/shared/settings.js';
import { budgetChanged, budgetPatch, ceilingText, concurrencyField, convertInterval, dailyField, dayLabel, effectiveText, importChanged, importPatch, intervalSeconds, intervalText, splitInterval, modelChanged, modelChoice, modelKey, modelProblem, modelRestore, modelTarget, modelText, modelTexts, restartText, type Budget, type ImportSettings, type ModelItem } from '../../src/web/features/settings/processing-logic.js';

const budget = (overrides: Partial<Budget> = {}): Budget => ({
  bucket: 'automatic', dailyRequests: 250, concurrency: 1, dailyEditable: true, concurrencyEditable: true, inUse: true, serverCeiling: null,
  effective: { dailyRequests: 250, concurrency: 1 }, todayExtra: 0, ...overrides,
});
const classifier = (overrides: Partial<Budget> = {}) => budget({ bucket: 'classifier', dailyRequests: null, concurrency: 2, dailyEditable: false, effective: { dailyRequests: null, concurrency: 2 }, ...overrides });

describe('budget form', () => {
  it('shows the saved values until the user edits them', () => {
    expect(dailyField(budget(), undefined)).toEqual({ unlimited: false, text: '250' });
    expect(dailyField(budget({ dailyRequests: null }), undefined)).toEqual({ unlimited: true, text: '' });
    expect(dailyField(budget(), { daily: '300' })).toEqual({ unlimited: false, text: '300' });
    expect(concurrencyField(budget(), undefined)).toBe('1');
    expect(concurrencyField(budget({ concurrency: null }), undefined)).toBe('');
  });

  it('sends only the changed fields', () => {
    expect(budgetPatch(budget(), undefined)).toEqual({ patch: {} });
    expect(budgetPatch(budget(), { daily: '300' })).toEqual({ patch: { dailyRequests: 300 } });
    expect(budgetPatch(budget(), { concurrency: '3' })).toEqual({ patch: { concurrency: 3 } });
    expect(budgetPatch(budget(), { daily: '300', concurrency: '3' })).toEqual({ patch: { dailyRequests: 300, concurrency: 3 } });
    expect(budgetPatch(budget(), { daily: '250', concurrency: '1' })).toEqual({ patch: {} });
  });

  it('turns "unbegrenzt" into null and back into a number', () => {
    expect(budgetPatch(budget(), { unlimited: true })).toEqual({ patch: { dailyRequests: null } });
    expect(budgetPatch(budget({ dailyRequests: null }), { unlimited: true })).toEqual({ patch: {} });
    expect(budgetPatch(budget({ dailyRequests: null }), { unlimited: false, daily: '40' })).toEqual({ patch: { dailyRequests: 40 } });
    // The number typed before ticking "unbegrenzt" is ignored, not sent.
    expect(budgetPatch(budget(), { unlimited: true, daily: '999' })).toEqual({ patch: { dailyRequests: null } });
  });

  it('rejects limits the server would reject, with a message', () => {
    for (const daily of ['', '0', '-3', '1.5', '2,5', 'abc', '2147483648', '1e3']) expect(budgetPatch(budget(), { daily }), daily).toHaveProperty('error');
    expect(budgetPatch(budget({ dailyRequests: null }), { unlimited: false })).toHaveProperty('error');
    for (const concurrency of ['0', '9', '', 'x']) expect(budgetPatch(budget(), { concurrency }), concurrency).toHaveProperty('error');
    expect(budgetPatch(budget(), { daily: '2147483647', concurrency: '8' })).toEqual({ patch: { dailyRequests: 2147483647, concurrency: 8 } });
  });

  it('never sends a daily limit for the classifier, and leaves an unset concurrency alone', () => {
    expect(budgetPatch(classifier(), { daily: '10', unlimited: false })).toEqual({ patch: {} });
    expect(budgetPatch(classifier(), { concurrency: '4' })).toEqual({ patch: { concurrency: 4 } });
    expect(budgetPatch(budget({ concurrency: null }), undefined)).toEqual({ patch: {} });
  });

  it('marks a form changed for invalid edits too, so the save can report them', () => {
    expect(budgetChanged(budget(), undefined)).toBe(false);
    expect(budgetChanged(budget(), { daily: '250' })).toBe(false);
    expect(budgetChanged(budget(), { daily: '300' })).toBe(true);
    expect(budgetChanged(budget(), { daily: '' })).toBe(true);
  });

  it('words the server ceiling and what it makes effective', () => {
    expect(ceilingText(budget())).toBeNull();
    expect(ceilingText(budget({ serverCeiling: { daily: 250, concurrency: 1 } }))).toBe('höchstens 250 Anfragen pro Tag, höchstens 1 gleichzeitig');
    expect(ceilingText(budget({ serverCeiling: { daily: null, concurrency: 2 } }))).toBe('höchstens 2 gleichzeitig');
    expect(ceilingText(budget({ serverCeiling: { daily: 1500, concurrency: null } }))).toBe('höchstens 1.500 Anfragen pro Tag');
    expect(effectiveText(budget({ serverCeiling: { daily: 250, concurrency: 1 } }))).toBeNull();
    expect(effectiveText(budget({ dailyRequests: 1000, serverCeiling: { daily: 250, concurrency: 1 }, effective: { dailyRequests: 250, concurrency: 1 } }))).toBe('250 pro Tag');
    expect(effectiveText(budget({ dailyRequests: null, concurrency: 4, serverCeiling: { daily: 250, concurrency: 2 }, effective: { dailyRequests: 250, concurrency: 2 } }))).toBe('250 pro Tag, 2 gleichzeitig');
  });
});

describe('import interval', () => {
  const saved: ImportSettings = { importEnabled: true, importIntervalSeconds: 14400, nextImportAt: null, freshrssMarkRead: false };

  it('shows whole hours as hours and everything else as minutes', () => {
    expect(splitInterval(14400)).toEqual({ value: '4', unit: 'hours' });
    expect(splitInterval(3600)).toEqual({ value: '1', unit: 'hours' });
    expect(splitInterval(5400)).toEqual({ value: '90', unit: 'minutes' });
    expect(splitInterval(60)).toEqual({ value: '1', unit: 'minutes' });
    expect(splitInterval(90)).toEqual({ value: '1.5', unit: 'minutes' });
  });

  it('parses minutes and hours and enforces the server range', () => {
    expect(intervalSeconds('4', 'hours')).toBe(14400);
    expect(intervalSeconds('90', 'minutes')).toBe(5400);
    expect(intervalSeconds('1', 'minutes')).toBe(60);
    expect(intervalSeconds('0.5', 'hours')).toBe(1800);
    expect(intervalSeconds('0.5', 'minutes')).toBeNull();
    expect(intervalSeconds('0', 'hours')).toBeNull();
    expect(intervalSeconds('', 'hours')).toBeNull();
    expect(intervalSeconds('abc', 'minutes')).toBeNull();
    expect(intervalSeconds('-5', 'minutes')).toBeNull();
    expect(intervalSeconds('1000000', 'hours')).toBeNull();
  });

  it('converts the typed number when the unit changes', () => {
    expect(convertInterval('4', 'hours', 'minutes')).toBe('240');
    expect(convertInterval('90', 'minutes', 'hours')).toBe('1.5');
    expect(convertInterval('', 'hours', 'minutes')).toBe('');
    expect(convertInterval('x', 'hours', 'minutes')).toBe('x');
  });

  it('says the saved interval in German words', () => {
    expect(intervalText(14400)).toBe('4 Stunden');
    expect(intervalText(3600)).toBe('1 Stunde');
    expect(intervalText(60)).toBe('1 Minute');
    expect(intervalText(5400)).toBe('90 Minuten');
  });

  it('sends only what changed, because every save restarts the interval', () => {
    expect(importPatch(saved, {})).toEqual({ patch: {} });
    expect(importPatch(saved, { enabled: true })).toEqual({ patch: {} });
    expect(importPatch(saved, { enabled: false })).toEqual({ patch: { importEnabled: false } });
    expect(importPatch(saved, { value: '90', unit: 'minutes' })).toEqual({ patch: { importIntervalSeconds: 5400 } });
    expect(importPatch(saved, { value: '240', unit: 'minutes' })).toEqual({ patch: {} });
    expect(importPatch(saved, { enabled: false, value: '2' })).toEqual({ patch: { importEnabled: false, importIntervalSeconds: 7200 } });
    expect(importPatch(saved, { value: '30', unit: 'minutes' })).toEqual({ patch: { importIntervalSeconds: 1800 } });
    expect(importPatch(saved, { markRead: false })).toEqual({ patch: {} });
    expect(importPatch(saved, { markRead: true })).toEqual({ patch: { freshrssMarkRead: true } });
  });

  it('rejects an interval below one minute and reports edits as changed', () => {
    expect(importPatch(saved, { value: '0', unit: 'minutes' })).toHaveProperty('error');
    expect(importPatch(saved, { value: '' })).toHaveProperty('error');
    expect(importChanged(saved, {})).toBe(false);
    expect(importChanged(saved, { value: '' })).toBe(true);
    expect(importChanged(saved, { enabled: false })).toBe(true);
    expect(importChanged(saved, { value: '4' })).toBe(false);
  });
});

describe('usage table labels', () => {
  it('labels a UTC day in the UTC zone, whatever the browser zone is', () => {
    expect(dayLabel('2026-12-07')).toBe('Mo., 07.12.');
    expect(dayLabel('2026-03-01')).toBe('So., 01.03.');
  });
});

const classifierPair = { provider: 'typesafe', model: 'jev-latest', label: 'TypeSafe · jev-latest (Klassifizierer)' };
const generatorPair = { provider: 'openai-codex', model: 'gpt-6-luna', label: 'OpenAI Codex · gpt-6-luna (Textmodell)' };
const summaryItem = (overrides: Partial<ModelItem> = {}): ModelItem => ({
  role: 'summary', kind: 'generator', provider: null, model: null, fallbackProvider: null, fallbackModel: null, used: true, editable: true, nullable: true,
  supported: true, defaultValue: { provider: null, model: null }, options: [generatorPair], restartRequired: false, ...overrides,
});
const qualityItem = (overrides: Partial<ModelItem> = {}): ModelItem => ({
  ...summaryItem(), role: 'quality', kind: 'classifier', provider: 'typesafe', model: 'jev-latest', editable: false, nullable: false,
  defaultValue: { provider: 'typesafe', model: 'jev-latest' }, options: [classifierPair], ...overrides,
});

describe('model form', () => {
  it('names every role the server can send', () => {
    for (const role of modelRoleNames) expect(modelTexts[role].name.length).toBeGreaterThan(0);
  });

  it('keys a pair as provider/model and unset as an empty string', () => {
    expect(modelKey({ provider: 'typesafe', model: 'jev-latest' })).toBe('typesafe/jev-latest');
    expect(modelKey({ provider: null, model: null })).toBe('');
    expect(modelKey(null)).toBe('');
    expect(modelKey(summaryItem())).toBe('');
    expect(modelKey(qualityItem())).toBe('typesafe/jev-latest');
  });

  it('shows the saved pair until the user picks another one', () => {
    expect(modelChoice(summaryItem(), undefined)).toBe('');
    expect(modelChoice(summaryItem(), 'openai-codex/gpt-6-luna')).toBe('openai-codex/gpt-6-luna');
    expect(modelChanged(summaryItem(), undefined)).toBe(false);
    expect(modelChanged(summaryItem(), '')).toBe(false);
    expect(modelChanged(summaryItem(), 'openai-codex/gpt-6-luna')).toBe(true);
    expect(modelChanged(summaryItem({ provider: 'openai-codex', model: 'gpt-6-luna' }), '')).toBe(true);
  });

  it('turns a select value into the pair to send, only for what the server offers', () => {
    expect(modelTarget(summaryItem(), 'openai-codex/gpt-6-luna')).toEqual({ provider: 'openai-codex', model: 'gpt-6-luna' });
    expect(modelTarget(summaryItem(), '')).toEqual({ provider: null, model: null });
    expect(modelTarget(summaryItem(), 'openai/gpt-4.1-mini')).toBeUndefined();
    // The five processing roles cannot be unset.
    expect(modelTarget(qualityItem(), '')).toBeUndefined();
    expect(modelTarget(qualityItem(), 'typesafe/jev-latest')).toEqual({ provider: 'typesafe', model: 'jev-latest' });
  });

  it('offers the deployment default only when the role is not at it', () => {
    expect(modelRestore(summaryItem())).toBeNull();
    expect(modelRestore(summaryItem({ provider: 'openai-codex', model: 'gpt-6-luna' }))).toEqual({ provider: null, model: null });
    expect(modelRestore(qualityItem())).toBeNull();
    expect(modelRestore(qualityItem({ model: 'jev-old', supported: false }))).toEqual({ provider: 'typesafe', model: 'jev-latest' });
    // No default in code, or no use: nothing to restore.
    expect(modelRestore(summaryItem({ provider: 'openai-codex', model: 'gpt-6-luna', defaultValue: null }))).toBeNull();
    expect(modelRestore(qualityItem({ model: 'jev-old', used: false }))).toBeNull();
  });

  it('prints a pair with the server label when it offers it', () => {
    expect(modelText(summaryItem(), { provider: 'openai-codex', model: 'gpt-6-luna' })).toBe(generatorPair.label);
    expect(modelText(summaryItem(), { provider: null, model: null })).toBe('Nicht festgelegt');
    expect(modelText(summaryItem(), { provider: 'openai', model: 'gpt-4.1-mini' })).toBe('openai/gpt-4.1-mini');
  });

  it('names the processes that need a restart and explains an unsupported value', () => {
    expect(restartText({ role: 'summary' })).toBe('Neustart von Web und Worker nötig');
    expect(restartText({ role: 'tags' })).toBe('Neustart von Worker nötig');
    expect(modelProblem(summaryItem())).toBeNull();
    expect(modelProblem(summaryItem({ supported: false }))).toContain('Zusammenfassungen sind damit abgeschaltet');
    expect(modelProblem(qualityItem({ supported: false }))).toContain('Der Worker startet damit die KI-Verarbeitung nicht');
  });
});
