# Feedrafter: Implizites Feedback + normierte Präferenz – Plan

Stand: 2026-12-08, Basis `7679977`. Status: umgesetzt (Slices A–D). Messung: alle drei Typen über 20 000 Artikel ≈ 290 ms je Abfrage; kein Cache gebaut.

## Ziel

Persönliche Gewichte für Quelle, Kategorie und Tags speisen sich nicht nur aus Einzelvotes, sondern auch aus einem Artikel-Vote und impliziten Aktionen (Summary geöffnet, Favorit, Karakeep, Mail, Überspringen). Das Score-LLM bekommt statt roher, unbegrenzter Gewichte eine feste Skala −1..+1 plus Evidenz.

## Ist-Stand (geprüft)

- Votes nur pro Ziel: `tag_votes`, `source_votes`, `category_votes` (−1/0/1, `voted_at`), UI `src/web/features/preferences/VoteChips.tsx`.
- `weight()` in `src/server/domain/preferences.ts`: `manual_offset` + Σ Vote · 2^(−Alter/Halbwertszeit), unbegrenzt. Halbwertszeit in `app_settings.preference_half_life_days` (Default 90).
- Gewichtsberechnung dreifach: `preference-store.ts` (Chips), `preference-admin-store.ts` (Einstellungsliste, SQL-Sortierung + Cursor), `score-task-input-store.ts` (LLM-Eingabe).
- LLM-State: `tagWeights: [{tag, weight}]`, `sourceWeight`, `categoryWeight` (`application/prepare-context.ts`); Instruktionen `renderScoreRequest` in `application/score-context-request.ts`.
- Summaries auch automatisch (`score_definitions.auto_summary_min_score`); Herkunft nicht gespeichert. Bulk-Summary nutzt denselben `POST /api/v1/articles/:id/summary`.
- Öffnen (Aufklappen) nur clientseitig (`App.tsx` `expandedId`), markiert nicht gelesen. Summary in `ExpandedArticle.tsx` heute immer offen; Rohtext ist eingeklapptes `<details>`.
- Gelesen-Pfade: `PATCH /articles/:id` und `POST /articles/read-state` (`reader-store.ts`: `patch`, `setReadState`), Karakeep setzt gelesen (`karakeep-jobs.ts`). Kein `read_at`. Import setzt nie gelesen.
- `is_favorite` ohne Zeitstempel. Mail: `mail_selected_at` bleibt auch bei `sent`. Karakeep: Task `action='karakeep'`, `state='succeeded'`, `ended_at`.
- „Mit Feedback“-Filter: `articleHasFeedback` in `reader-store.ts`.

## Entscheidungen (Nutzer)

- Signale: Summary **geöffnet**, Favorit, Karakeep, Mail, Skip, Artikel-Vote, Einzelvote.
- Summary standardmäßig eingeklappt; Aufklappen = Signal. Einzelanforderung in der Detailansicht öffnet sie und zählt als geöffnet. Bulk-Anforderung zählt nicht. Keine Herkunftsspeicherung nötig, keine Rückkopplung durch Auto-Summaries.
- Öffnen des Artikels ist neutral; gelesen **ohne** Öffnen ist negativ (Skip). Eine interessante Schlagzeile würde vertieft, also Skip als echtes Negativ.
- Zustandsbasiert, kein Event-Log: Beitrag je Artikel jederzeit aus aktuellem Zustand berechenbar. Spätere Aktion/Öffnen ersetzt den Skip, Entmarkieren löscht `read_at`. Bulk = je Artikel gleiche Regel.
- Kein Backfill für Skip (Altbestand ohne `read_at` = neutral). Karakeep/Mail/Favorit zählen rückwirkend.
- Einzelvote überschreibt nur sein Ziel; Artikel-Vote gilt für alle übrigen Ziele; explizit schlägt implizit.
- Rate statt Summe (Häufigkeitsbias), Normierung pro Typ, LLM bekommt `preference` + `signals`.
- Stärken einstellbar. Keine Neubewertung bestehender Scores. Kein Bulk-👍/👎.

## Modell

### Ziele eines Artikels

Quelle (`source_id`, falls vorhanden), Kategorie (falls ≠ Auffangkategorie), jeder zugeordnete Tag. Zusätzlich abgelöste Ziele mit Einzelvote auf diesem Artikel (nur Stufe 1).

### Beitrag c(a,T) und Zeitpunkt t(a,T): erste zutreffende Stufe

| # | Zustand | c (Default) | t |
|---|---|---|---|
| 1 | Einzelvote auf T | Vote × `w_target` (5) | `voted_at` |
| 2 | Artikel-Vote | Vote × `w_article` (3) | `voted_at` |
| 3 | max. positives Signal | Summary geöffnet 0.5 · Favorit 1 · Karakeep 1.5 · Mail 1.5 | Zeit des max-Signals (bei Gleichstand jüngstes) |
| 4 | `read_at` gesetzt, `opened_at` leer | `w_skip` (−1) | `read_at` |
| 5 | sonst | 0 | – |

Vote 0 auf Stufe 1/2 ist „bewusst neutral“: c = 0, überstimmt aber niedrigere Stufen und zählt als gesehen.

### Gesehen (Exposition)

Artikel zählt für T, wenn Stufe 1–4 greift oder er gelesen ist. Expositionsgewicht = decay(t), bei Altbestand (gelesen, kein `read_at`, Stufe 5) decay(`imported_at`). Ungelesen ohne Signal zählt nicht.

### Rate, Basis, Präferenz (pro Typ: tag / source / category)

```
decay(t) = 2^(−(asOf − t) / halfLife)
N(T) = Σ c·decay(t) + offset(T)·w_target        manueller Offset = N zusätzliche Einzel-+1
E(T) = Σ decay       + |offset(T)|
b    = Σ_alle c·decay / Σ_alle decay            ohne Offsets; 0 wenn Σ decay = 0
r(T) = (N(T) + k·b) / (E(T) + k)                k = 5, Konstante
d(T) = r(T) − b
preference(T) = d>0:  Anteil der Ziele mit 0 < d' ≤ d   (unter positiven)
                d<0: −Anteil der Ziele mit d ≤ d' < 0   (unter negativen)
                sonst 0
signals(T) = Anzahl Artikel mit Stufe 1–4 für T (ungezerfallen)
```

Ziele ohne Exposition und ohne Offset: preference 0, signals 0, nicht im Ranking.

### LLM-Eingabe

- Feldnamen bleiben, Form ändert sich: `tagWeights: [{tag, preference, signals}]`, `sourceWeight: {preference, signals} | null`, `categoryWeight` analog.
- Host hängt bei aktivem `include*Weight` fest an die Instruktionen: Skala −1..+1 relativ zum Durchschnittsartikel des Nutzers, 0 = Durchschnitt, `signals` = Evidenzmenge, wenige Signale = unsicher; Typen sind getrennt normiert.

## Slices (seriell, je eigener Commit)

### A · Schema + Erfassung (Backend)

- Migration `0026`:
  - `articles`: `read_at`, `opened_at`, `summary_opened_at`, `favorited_at` (timestamptz). `favorited_at` Backfill `imported_at` für bestehende Favoriten; Checks `is_favorite = (favorited_at is not null)`, `read_at is null or is_read`.
  - `article_votes(article_id uuid pk → articles on delete cascade, value smallint check in (−1,0,1), voted_at timestamptz not null)`.
  - `app_settings`: `signal_weight_target` 5, `signal_weight_article` 3, `signal_weight_summary_opened` 0.5, `signal_weight_favorite` 1, `signal_weight_karakeep` 1.5, `signal_weight_mail` 1.5, `signal_weight_skip` −1. Checks: endlich; target/article > 0; positive Signale ≥ 0; skip ≤ 0.
- `reader-store.ts`: `patch`/`setReadState` setzen `read_at = now()` beim Übergang auf gelesen, `null` beim Entmarkieren; `favorited_at` analog. `karakeep-jobs.ts` setzt `read_at` mit.
- Neue Routen (idempotent, setzen nur wenn leer): `POST /api/v1/articles/:id/opened`, `POST /api/v1/articles/:id/summary-opened`. `PUT`/`DELETE /api/v1/articles/:id/vote` (`{value: −1|0|1}`).
- `articleHasFeedback` um `article_votes` (value ≠ 0) erweitern.
- `PATCH/GET /api/v1/settings/preferences` um die Stärken erweitern (Validierung wie oben).
- Tests (Integration): read_at setzen/leeren über alle Pfade inkl. Bulk und Karakeep; Idempotenz opened/summary-opened; Artikel-Vote CRUD + 404 + Validierung; Feedback-Filter; Settings-Validierung.

### B · Berechnung + Konsumenten (Backend)

- Eine gemeinsame SQL-Bausteinfunktion (Postgres-Adapter) für Beitrag, Exposition, Basis, Rate, d und Ranking pro Typ; genutzt von `preference-store.ts`, `preference-admin-store.ts` (Sortierung „Gewicht“ → preference, Cursor auf neuen Schlüssel), `score-task-input-store.ts`. Alte `weight()`-Pfade entfernen.
- Reines TS-Gegenstück in `domain/preferences.ts` nur für Stufenwahl und Ranking, falls SQL-Ergebnis dort nachbearbeitet wird; sonst entfällt `weight()`.
- `prepare-context.ts`: Validierung und Selektion auf neue Form. `renderScoreRequest`: Skalenhinweis bei Gewichtsfeldern.
- Snapshot-Konsistenz wie heute: eine Anweisung, `as_of` innerhalb.
- Tests: Unit für Stufen-Rangfolge (Einzel > Artikel > positiv > Skip > 0), Öffnen/Entmarkieren hebt Skip auf, Vote 0 überstimmt, max statt Summe, Glättung bei wenig Evidenz, Vorzeichen-getrenntes Ranking. Integration `score-task-input.test.ts`, `category-preferences.test.ts`, Präferenz-Admin-Sortierung/Cursor anpassen.
- Laufzeit messen (Ranking rechnet alle Ziele eines Typs je Score-Task). Nur bei Bedarf Cache je Snapshot; nicht vorab bauen.

### C · UI (Web)

- `Summary.tsx`/`ExpandedArticle.tsx`: Summary als eingeklapptes `<details>`; erstes Öffnen → `summary-opened`. Einzelanforderung in der Detailansicht öffnet nach Erfolg und meldet `summary-opened`. Bulk unverändert.
- `App.tsx`: Aufklappen eines Artikels → `opened` im Hintergrund (Fehler offline ignorieren, kein Retry-Spam).
- Artikel-👍/👎 in der Detailansicht (Toggle, `aria-pressed`, deutsche Labels), lädt Chips neu.
- `VoteChips.tsx`: „Gewicht“ → „Präferenz“ (−1..+1) + Signale; Screenreader-Text anpassen.
- `Weighting.tsx`/Einstellungen: Felder für die sieben Stärken neben Halbwertszeit; Präferenzliste zeigt preference + Signale.
- Tests: e2e `vote-chips.spec.ts`, `weighting-settings.spec.ts`, `reader-mock-preferences.spec.ts` anpassen; neu: Summary eingeklappt + Öffnen-Event, Artikel-Vote.

### D · Doku

`docs/technical-design.md`, `docs/architecture.md` (Präferenzmodell), `docs/api.md`, `docs/server-api.md` (neue Routen, Settings, Antwortformen), README falls Gewichte erwähnt.

## Akzeptanz

- Beitrag eines Artikels ist reine Funktion seines Zustands; Bulk und Einzel identisch.
- Auto-Summary ohne Öffnen ändert nichts.
- LLM-State enthält nur `preference` ∈ [−1, 1] und `signals`, nie Rohgewichte; Skalenhinweis in Instruktionen.
- Chips, Einstellungsliste und LLM zeigen denselben Wert.
- `npm run test:unit`, `test:integration`, betroffene e2e, Lint/Typecheck grün.

## Risiken / offen

- Kaltstart: einziger positiver Tag bekommt Perzentil 1.0 trotz schwacher Evidenz; `signals` soll das dem LLM anzeigen. Beobachten.
- Scores verschieben sich durch Skalenwechsel; Score-Prompts, die „weight“ erwähnen, beim Deploy prüfen.
- Bestehende Einzelvotes zählen künftig ×5 (keine Umdeutung in Artikel-Votes).
- Fehlzuordnung: Quelle und Mit-Tags erhalten Artikel-Signale mit; über Exposition gemittelt, durch Einzelvote korrigierbar.
- Nur letzter Zustand, kein Verlauf; `opened_at`/`summary_opened_at` werden nie gelöscht.
- `favorited_at`-Backfill (`imported_at`) ist Näherung.
