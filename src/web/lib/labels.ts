/** German, human-readable labels for states and error codes. Unknown codes fall back to a neutral text. */
const errors: Record<string, string> = {
  access_denied: 'Zugriff verweigert (Paywall oder Anmeldung nötig).',
  fetch_failed: 'Die Seite konnte nicht geladen werden.',
  not_html: 'Die Adresse liefert keine lesbare Webseite.',
  unsupported_encoding: 'Die Seite nutzt eine nicht unterstützte Zeichenkodierung.',
  content_unusable: 'Der gefundene Text ist nicht verwertbar (z. B. nur Navigation).',
  content_uncertain: 'Die Qualität des Textes ist unsicher.',
  fallback_permission_denied: 'Für diese Quelle ist der erweiterte Abruf nicht freigegeben.',
  youtube_captions_missing: 'Für dieses Video gibt es keine Untertitel. Öffne das Original oder versuche es später erneut.',
  youtube_captions_invalid: 'Die Untertitel des Videos sind unlesbar.',
  youtube_fetch_failed: 'YouTube war nicht erreichbar. Später erneut versuchen.',
  podcast_transcript_missing: 'Für diese Episode gibt es kein Transkript. Öffne das Original.',
  podcast_feed_missing: 'Der Podcast-Feed wurde nicht gefunden.',
  podcast_episode_missing: 'Die Episode wurde im Feed nicht gefunden.',
  podcast_fetch_failed: 'Der Podcast war nicht erreichbar. Später erneut versuchen.',
  quality_provider_failed: 'Die Qualitätsprüfung war nicht verfügbar; der Text wurde trotzdem gespeichert.',
  preparation_failed: 'Die Vorbereitung ist fehlgeschlagen.',
  cancelled_or_timeout: 'Zeitüberschreitung beim Abruf.',
  context_too_large: 'Der Text ist auch für das Langtext-Modell zu lang. Der Text bleibt gespeichert.',
  provider_rate_limited: 'Der Anbieter hat gebremst. Die Arbeit wird automatisch fortgesetzt.',
  concurrency_limit: 'Wartet auf einen freien Platz. Wird automatisch fortgesetzt.',
  daily_limit: 'Tageslimit erreicht. Wird am nächsten Tag automatisch fortgesetzt.',
  auth_required: 'Anmeldung beim KI-Anbieter fehlt oder ist abgelaufen.',
  configuration_required: 'Die KI-Konfiguration ist unvollständig.',
  provider_failure: 'Der KI-Anbieter hat einen Fehler gemeldet.',
  dispatch_uncertain: 'Unklar, ob die Anfrage beim Anbieter ankam. Eine Wiederholung kann erneut Kosten verursachen.',
  interrupted: 'Durch einen Neustart unterbrochen; die Anfrage war eventuell schon gesendet.',
  interrupted_before_dispatch: 'Durch einen Neustart unterbrochen, bevor etwas gesendet wurde.',
  invalid_score_answer: 'Die Bewertung des Modells war ungültig.',
  invalid_summary_output: 'Die Antwort des Modells war leer oder zu lang.',
  invalid_tag_answer: 'Die Schlagwörter des Modells waren ungültig.',
  invalid_category_answer: 'Die Kategorie-Antwort war ungültig.',
  content_missing: 'Es gibt noch keinen gespeicherten Text.',
  stale_basis: 'Durch eine neuere Bearbeitung überholt.',
  prerequisite_ended: 'Die Vorstufe ist ohne Ergebnis beendet; dieser Schritt entfällt.',
  invalid_handoff: 'Die Verarbeitungskette ist inkonsistent.',
  processing_ineligible: 'Nur Artikel und Videos mit Adresse können verarbeitet werden.',
  budget_exhausted: 'Tageslimit der Anfragen erreicht. Wird am nächsten Tag (UTC) automatisch fortgesetzt.',
  cancelled_before_dispatch: 'Abgebrochen, bevor etwas gesendet wurde.',
  unfaithful_format_output: 'Die Aufbereitung wich zu stark vom Text ab und wurde verworfen.',
  invalid_format_output: 'Die Aufbereitung des Modells war leer, zu lang oder unzulässig.',
  format_failure: 'Die Aufbereitung ist fehlgeschlagen.',
  summary_failure: 'Die Zusammenfassung ist fehlgeschlagen.',
  processing_conflict: 'Der Artikel wurde schon anders verarbeitet; dieser Auftrag entfällt.',
};
/** `compact` hides raw codes of unknown errors (they stay visible in the history disclosure). */
export function errorText(code: string | null | undefined, compact = false): string {
  if (!code) return '';
  // Admission outcomes (admission_<kind>) share one message: the follow-up steps were not queued.
  if (code.startsWith('admission_')) return 'Die Folgeschritte (Kategorie, Tags, Bewertung) wurden nicht eingeplant.';
  return errors[code] ?? (compact ? 'Fehlgeschlagen; Details im Verlauf.' : `Fehlercode: ${code}`);
}
const states: Record<string, string> = {
  queued: 'wartet', running: 'läuft', retry_wait: 'wartet auf Wiederholung', waiting_dependency: 'wartet auf Vorstufe',
  paused_budget: 'pausiert', paused_auth: 'Anmeldung nötig', needs_input: 'braucht Eingriff', failed: 'fehlgeschlagen',
  succeeded: 'erledigt', superseded: 'überholt',
};
export function stateText(state: string | null | undefined): string { return state ? states[state] ?? state : ''; }
export const actionText: Record<string, string> = { prepare: 'Inhalt', category: 'Kategorie', tags: 'Schlagwörter', scores: 'Bewertung', summary: 'Zusammenfassung', format: 'Aufbereitung', karakeep: 'Karakeep' };
export const kindText = (kind: string) => kind === 'video' ? 'Video' : 'Artikel';
/** Activity step, e.g. "Bewertung: Relevanz". */
export function stepText(action: string, scoreName: string | null): string {
  if (action === 'scores') return `Bewertung: ${scoreName ?? 'unbekannt'}`;
  return ({ prepare: 'Inhalt abrufen', category: 'Kategorie', tags: 'Tags', summary: 'Zusammenfassung', format: 'Aufbereitung' } as Record<string, string>)[action] ?? action;
}
export const runStatusText: Record<string, string> = { queued: 'wartet', running: 'läuft', succeeded: 'fertig', completed: 'fertig', failed: 'fehlgeschlagen', cancelled: 'abgebrochen' };
export const runPhaseText: Record<string, string> = { fetch: 'Abruf', ack: 'Bestätigung', complete: 'abgeschlossen' };
export const qualityText: Record<string, string> = {
  usable: 'Volltext', uncertain: 'Qualität unsicher', unassessed: 'Qualität nicht geprüft', metadata: 'Nur Titel und Feed-Auszug', unusable: 'Nicht verwertbar',
};
