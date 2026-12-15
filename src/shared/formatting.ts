/** Editable in settings: the instructions for formatting bookmarked articles. Technical framing is added in code. */
export const defaultFormattingPrompt = `Formatiere den folgenden Text als gut lesbares Markdown.
Regeln:
- Behalte jeden inhaltlichen Satz wörtlich bei, in der Originalsprache. Nichts zusammenfassen, kürzen, übersetzen, umformulieren oder hinzufügen.
- Entferne nur offensichtliche Seitenreste (Navigation, Cookie-Hinweise, Werbung, „Teilen“-Leisten).
- Struktur: Absätze, Zwischenüberschriften mit „##“/„###“, wo der Text das Thema wechselt, Listen mit „-“, wo der Text aufzählt, **Fettdruck** sparsam, Zitate mit „>“.
- Kein HTML, keine Tabellen, keine Bilder, keine Links, die nicht im Text stehen. Kein einleitender oder abschließender Kommentar.`;
export const MAX_FORMATTING_PROMPT = 8000;

/** Faithfulness check of a formatted part: share of the input's words kept, of new words allowed. */
export type FormattingThresholds = { kept: number; keptTranscript: number; added: number };
export const defaultFormattingThresholds: FormattingThresholds = { kept: 0.9, keptTranscript: 0.8, added: 0.08 };
export type FormattingSettings = FormattingThresholds & { prompt: string };

/** Throws unless every threshold is a share between 0.5 and 1 (kept) or 0 and 0.5 (added). */
export function validateFormattingThresholds(value: FormattingThresholds): FormattingThresholds {
  const share = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
  if (!share(value.kept, 0.5, 1) || !share(value.keptTranscript, 0.5, 1) || !share(value.added, 0, 0.5)) throw new RangeError('Invalid formatting thresholds');
  return value;
}
