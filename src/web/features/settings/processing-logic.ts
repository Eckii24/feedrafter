import { maxBucketConcurrency, maxDailyRequests, type BudgetPatch } from '../../../shared/budgets.js';
import type { ModelRole, UsageBucket } from '../../../shared/settings.js';

/** One bucket as `GET /api/v1/settings/budgets` and `PATCH /api/v1/settings/budgets/:bucket` return it. */
export type Budget = {
  bucket: UsageBucket;
  dailyRequests: number | null;
  concurrency: number | null;
  dailyEditable: boolean;
  concurrencyEditable: boolean;
  inUse: boolean;
  serverCeiling: { daily: number | null; concurrency: number | null } | null;
  effective: { dailyRequests: number | null; concurrency: number | null };
  /** Requests added for the current UTC day only. */
  todayExtra: number;
};

/** Unsaved edits of one bucket; a field is present only when the user changed it. */
export type BudgetDraft = { unlimited?: boolean; daily?: string; concurrency?: string };

/** `GET /api/v1/usage`: requests per UTC day, newest day first. */
export type Usage = { today: string; days: string[]; items: { bucket: UsageBucket; dailyLimit: number | null; days: { dayUtc: string; requests: number }[] }[] };

export type ImportSettings = { importEnabled: boolean; importIntervalSeconds: number; nextImportAt: string | null; freshrssMarkRead: boolean };

/** German names and what runs in each bucket. `short` heads the usage table columns. */
export const bucketTexts: Record<UsageBucket, { name: string; short: string; runs: string }> = {
  automatic: { name: 'Automatisch', short: 'Automatisch', runs: 'Schlagwörter, Bewertungen, automatische Zusammenfassungen und die Aufbereitung von Lesezeichen: alles, was ohne ausdrückliche Anforderung entsteht.' },
  interactive: { name: 'Interaktiv', short: 'Interaktiv', runs: 'Zusammenfassungen, die du im Artikel ausdrücklich anforderst.' },
  classifier: { name: 'Qualität & Kategorie (JEV)', short: 'Qualität & Kategorie', runs: 'Qualitätsprüfung und Kategorie-Zuordnung durch den JEV-Klassifizierer.' },
  transcription: { name: 'Lokale Transkription', short: 'Transkription', runs: 'Audio und Video lokal in Text umwandeln.' },
};

const count = (value: number) => value.toLocaleString('de-DE');
export const dailyText = (value: number | null) => value === null ? 'unbegrenzt' : `${count(value)} pro Tag`;

/** The daily limit field as the form shows it: the saved value unless the user edited it. */
export function dailyField(saved: Budget, draft: BudgetDraft | undefined): { unlimited: boolean; text: string } {
  const unlimited = draft?.unlimited ?? saved.dailyRequests === null;
  return { unlimited, text: draft?.daily ?? (saved.dailyRequests === null ? '' : String(saved.dailyRequests)) };
}

/** Concurrency as the select shows it; '' stands for a bucket whose concurrency was never set. */
export const concurrencyField = (saved: Budget, draft: BudgetDraft | undefined): string => draft?.concurrency ?? (saved.concurrency === null ? '' : String(saved.concurrency));

const wholeNumber = (text: string): number | null => /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;

/**
 * The PATCH body for a bucket: only fields that differ from the saved value. Returns the message
 * to show when an edited field is invalid. An empty patch means nothing changed.
 */
export function budgetPatch(saved: Budget, draft: BudgetDraft | undefined): { patch: BudgetPatch } | { error: string } {
  const patch: BudgetPatch = {};
  if (saved.dailyEditable) {
    const { unlimited, text } = dailyField(saved, draft);
    if (unlimited) {
      if (saved.dailyRequests !== null) patch.dailyRequests = null;
    } else {
      const value = wholeNumber(text);
      if (value === null || value < 1 || value > maxDailyRequests) return { error: `Das Tageslimit muss eine ganze Zahl von 1 bis ${count(maxDailyRequests)} sein, oder „Unbegrenzt“.` };
      if (value !== saved.dailyRequests) patch.dailyRequests = value;
    }
  }
  if (saved.concurrencyEditable) {
    const text = concurrencyField(saved, draft);
    const value = wholeNumber(text);
    if (text !== (saved.concurrency === null ? '' : String(saved.concurrency))) {
      if (value === null || value < 1 || value > maxBucketConcurrency) return { error: `Die Anzahl gleichzeitiger Anfragen muss zwischen 1 und ${maxBucketConcurrency} liegen.` };
      patch.concurrency = value;
    }
  }
  return { patch };
}

/** True when saving would send something, or when an edited field is invalid (the save then reports it). */
export function budgetChanged(saved: Budget, draft: BudgetDraft | undefined): boolean {
  const result = budgetPatch(saved, draft);
  return 'error' in result || Object.keys(result.patch).length > 0;
}

/** The environment ceiling as a sentence, or null when the server sets none for this bucket. */
export function ceilingText(budget: Budget): string | null {
  const { serverCeiling } = budget;
  if (!serverCeiling) return null;
  const parts = [
    serverCeiling.daily === null ? null : `höchstens ${count(serverCeiling.daily)} Anfragen pro Tag`,
    serverCeiling.concurrency === null ? null : `höchstens ${count(serverCeiling.concurrency)} gleichzeitig`,
  ].filter((part): part is string => part !== null);
  return parts.length ? parts.join(', ') : null;
}

/** What actually applies when a ceiling is stricter than the saved limit; null while the saved limit applies. */
export function effectiveText(budget: Budget): string | null {
  const parts: string[] = [];
  if (budget.effective.dailyRequests !== budget.dailyRequests) parts.push(dailyText(budget.effective.dailyRequests));
  if (budget.effective.concurrency !== budget.concurrency) parts.push(budget.effective.concurrency === null ? 'gleichzeitig unbegrenzt' : `${count(budget.effective.concurrency)} gleichzeitig`);
  return parts.length ? parts.join(', ') : null;
}

export type IntervalUnit = 'minutes' | 'hours';
export const unitSeconds: Record<IntervalUnit, number> = { minutes: 60, hours: 3600 };
export const minIntervalSeconds = 60;
export const maxIntervalSeconds = 2147483647;

/** Interval as the form shows it: whole hours when it divides evenly, otherwise minutes (decimals if it is not a whole minute). */
export function splitInterval(seconds: number): { value: string; unit: IntervalUnit } {
  if (seconds % 3600 === 0) return { value: String(seconds / 3600), unit: 'hours' };
  return { value: String(Math.round((seconds / 60) * 100) / 100), unit: 'minutes' };
}

/** Seconds from the form text, or null when it is not a number the server accepts. */
export function intervalSeconds(value: string, unit: IntervalUnit): number | null {
  if (!value.trim()) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const seconds = Math.round(number * unitSeconds[unit]);
  return seconds >= minIntervalSeconds && seconds <= maxIntervalSeconds ? seconds : null;
}

/** "alle 4 Stunden", "alle 90 Minuten": the saved interval in words. */
export function intervalText(seconds: number): string {
  const { value, unit } = splitInterval(seconds);
  const number = Number(value);
  const formatted = number.toLocaleString('de-DE', { maximumFractionDigits: 2 });
  return unit === 'hours' ? `${formatted} ${number === 1 ? 'Stunde' : 'Stunden'}` : `${formatted} ${number === 1 ? 'Minute' : 'Minuten'}`;
}

/** Table row label for a UTC day, e.g. "Mo., 07.12."; the zone is pinned so the label matches the server's day. */
export const dayLabel = (dayUtc: string) => new Date(`${dayUtc}T00:00:00Z`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });

/** Unsaved edits of the import settings; a field is present only when the user changed it. */
export type ImportDraft = { enabled?: boolean; value?: string; unit?: IntervalUnit; markRead?: boolean };

/** The interval fields as the form shows them: the saved interval unless the user edited them. */
export function intervalField(saved: ImportSettings, draft: ImportDraft): { value: string; unit: IntervalUnit } {
  const split = splitInterval(saved.importIntervalSeconds);
  return { value: draft.value ?? split.value, unit: draft.unit ?? split.unit };
}

/** Changes the unit and converts the typed number, so "4 Stunden" becomes "240 Minuten" and not "4 Minuten". */
export function convertInterval(value: string, from: IntervalUnit, to: IntervalUnit): string {
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number)) return value;
  return String(Math.round((number * unitSeconds[from] / unitSeconds[to]) * 100) / 100);
}

/**
 * The PATCH body for the import settings: only fields that differ from the saved value, because the server
 * restarts the interval whenever the switch or interval is sent. Returns the message for an invalid interval; an empty
 * patch means nothing changed.
 */
export function importPatch(saved: ImportSettings, draft: ImportDraft): { patch: { importEnabled?: boolean; importIntervalSeconds?: number; freshrssMarkRead?: boolean } } | { error: string } {
  const patch: { importEnabled?: boolean; importIntervalSeconds?: number; freshrssMarkRead?: boolean } = {};
  if (draft.enabled !== undefined && draft.enabled !== saved.importEnabled) patch.importEnabled = draft.enabled;
  if (draft.markRead !== undefined && draft.markRead !== saved.freshrssMarkRead) patch.freshrssMarkRead = draft.markRead;
  if (draft.value !== undefined || draft.unit !== undefined) {
    const { value, unit } = intervalField(saved, draft);
    const seconds = intervalSeconds(value, unit);
    if (seconds === null) return { error: 'Das Intervall muss mindestens 1 Minute betragen.' };
    if (seconds !== saved.importIntervalSeconds) patch.importIntervalSeconds = seconds;
  }
  return { patch };
}

/** True when saving would send something, or when the interval is invalid (the save then reports it). */
export function importChanged(saved: ImportSettings, draft: ImportDraft): boolean {
  const result = importPatch(saved, draft);
  return 'error' in result || Object.keys(result.patch).length > 0;
}

/** `GET /api/v1/settings/models` and `PATCH /api/v1/settings/models/:role`: one role as the server describes it. */
export type ModelOption = { provider: string; model: string; label: string };
export type ModelValue = { provider: string | null; model: string | null };
export type ModelItem = {
  role: ModelRole;
  kind: 'classifier' | 'generator' | null;
  provider: string | null;
  model: string | null;
  fallbackProvider: string | null;
  fallbackModel: string | null;
  used: boolean;
  editable: boolean;
  nullable: boolean;
  supported: boolean;
  defaultValue: ModelValue | null;
  options: ModelOption[];
  restartRequired: boolean;
};

/** German names and what each role does. */
export const modelTexts: Record<ModelRole, { name: string; runs: string }> = {
  quality: { name: 'Qualitätsprüfung', runs: 'Beurteilt, ob ein gespeicherter Artikeltext brauchbar ist.' },
  category: { name: 'Kategorie', runs: 'Ordnet Artikel einer Kategorie zu.' },
  tags: { name: 'Schlagwörter', runs: 'Schlägt Schlagwörter für Artikel vor.' },
  scores: { name: 'Bewertungen', runs: 'Bewertet Artikel nach deinen Bewertungskriterien.' },
  context_reduction: { name: 'Textverdichtung', runs: 'Verdichtet lange Artikeltexte, bevor sie bewertet werden.' },
  summary: { name: 'Zusammenfassung', runs: 'Fasst einen Artikel zusammen, wenn du es anforderst.' },
  formatting: { name: 'Aufbereitung', runs: 'Formatiert den Text von Artikeln mit Lesezeichen als gut lesbares Markdown. Nicht festgelegt: wie die Zusammenfassung.' },
  extraction_agent: { name: 'Inhaltsextraktion', runs: 'Ist vorgesehen, wird aber noch nicht ausgeführt.' },
  chat: { name: 'Chat', runs: 'Ist vorgesehen, wird aber noch nicht ausgeführt.' },
  transcription: { name: 'Transkription', runs: 'Ist vorgesehen, wird aber noch nicht ausgeführt.' },
};

/** The select value of a stored or offered pair; "" is unset. */
export const modelKey = (value: ModelValue | null | undefined): string => value?.provider && value.model ? `${value.provider}/${value.model}` : '';

/** The pair as people read it: the server's label when it offers the pair, otherwise provider and model as stored. */
export function modelText(item: Pick<ModelItem, 'options'>, value: ModelValue | null | undefined): string {
  const key = modelKey(value);
  if (!key) return 'Nicht festgelegt';
  return item.options.find(option => modelKey(option) === key)?.label ?? key;
}

/** The select shows the saved pair unless the user picked another. */
export const modelChoice = (item: ModelItem, draft: string | undefined): string => draft ?? modelKey(item);
export const modelChanged = (item: ModelItem, draft: string | undefined): boolean => draft !== undefined && draft !== modelKey(item);

/** The pair a select value stands for: "" is unset where the role allows it; anything the server does not offer is undefined. */
export function modelTarget(item: ModelItem, key: string): ModelValue | undefined {
  if (key === '') return item.nullable ? { provider: null, model: null } : undefined;
  const option = item.options.find(candidate => modelKey(candidate) === key);
  return option ? { provider: option.provider, model: option.model } : undefined;
}

/** The deployment default, when the role is not at it. Also repairs a stored value the server cannot serve. */
export function modelRestore(item: ModelItem): ModelValue | null {
  if (!item.used || !item.defaultValue) return null;
  return modelKey(item.defaultValue) === modelKey(item) ? null : item.defaultValue;
}

/** Which process has to restart; the web process reads the summary role once at startup, the worker reads all of them. */
export const restartText = (item: Pick<ModelItem, 'role'>): string => item.role === 'summary' ? 'Neustart von Web und Worker nötig' : 'Neustart von Worker nötig';

/** Why a saved value is not usable; null when it is. */
export function modelProblem(item: ModelItem): string | null {
  if (item.supported) return null;
  return item.role === 'summary'
    ? 'Gespeichert ist ein Modell, das der Server nicht bedienen kann. Zusammenfassungen sind damit abgeschaltet.'
    : 'Gespeichert ist ein Modell, das der Server nicht bedienen kann. Der Worker startet damit die KI-Verarbeitung nicht, und Aufgaben dieser Art schlagen fehl.';
}
