# Feedrafter: Architektur-Refactoring + Leseliste + Chat + Erklärungen – Plan

Stand: 2026-12-11, Basis `69b1ac2` (branch `master`). Commits direkt auf `master`, atomar, jeweils grün (lint, typecheck, unit, betroffene integration/e2e).

## Nutzerentscheidungen

- Feature-Module: `src/server/modules/<m>/{domain,application,infra,http}` + `index.ts` (öffentliche Fassade). Shared Kernel `src/server/kernel/*`. Web: `src/web/features/<f>` + `src/web/lib`.
- Typisierter Operation-Katalog (TypeBox), HTTP-Routen = dünne Bindings; Chat-Tools aus dem Katalog; später WebMCP über `GET /api/v1/operations`.
- Ports: FeedSource (FreshRSS heute), ReadingList mit zwei wählbaren Backends: **native** (neu) und **Karakeep** (bestehend). Das Karakeep-Icon/-Aktion wird generisch „Leseliste“. Favorit bleibt unverändert.
- Leseliste nimmt importierte Artikel und beliebige URLs. Manuelle URLs: volle Pipeline (prepare/category/tags/scores), Summary automatisch angefordert, sichtbar im Reader mit Quelle „Manuell hinzugefügt“.
- Chat jetzt (Basis): Artikel diskutieren, suchen, App steuern. Lesen automatisch; reversible Schreibaktionen nur nach Bestätigung je Aufruf; Einstellungen/Katalog/Mail/Retries nie für Chat.
- **Chat-Transkript in Pi-SDK-Session-Dateien** (Spec AC18 bleibt). Worker besitzt Inferenz und schreibt Sessions unter `/data`; `serve` bekommt das Session-Verzeichnis read-only gemountet und liest Verlauf daraus. Turn-Zustand/Bestätigungen/Jobs in PostgreSQL (kein Transkript).
- Erklärungen: Präferenz (Kategorie/Tag/Quelle) mit Aufschlüsselung + beitragenden Artikeln; Artikel-Score-Erklärung. Ziel: Nutzer versteht, wie ein Wert entsteht.
- Neue Frontend-Abhängigkeiten nur wenn begründet. Additive Migrationen, kein Datenverlust.

## Abhängigkeitsregeln

- `kernel` importiert kein Modul. Module importieren andere Module nur über `modules/<x>/index.ts`.
- Reihenfolge (zyklenfrei): kernel ← catalog ← content ← feeds; catalog ← preferences; content ← summaries; enrichment → catalog, content, preferences, summaries; reader → preferences, enrichment; reading-list → reader, feeds, content, summaries; mail → reader; system → catalog; chat → kernel/operations (Katalog injiziert).
- Durchgesetzt durch `tests/unit/architecture.test.ts` (Import-Scan).
- Drizzle-Schema bleibt zentral in `kernel/db/schema` (FKs modulübergreifend, eine Einstiegsdatei für drizzle-kit); Tabellen-Eigentümer in `docs/architecture.md`.

## Modulzuschnitt

Siehe Expertenvorschlag (Abschnitt „Modules and file mapping“), übernommen:
kernel (config, db, queue/tasks, ai, net, clock, http, operations), catalog, content, feeds, summaries, preferences, enrichment, reader, reading-list, mail, system, chat.

## Slices

0. Leitplanken: OpenAPI-Snapshot-Test, Import-Regel-Test, Migrationsversion aus `drizzle/meta/_journal.json`.
1. `http/app.ts` in Routen-Dateien je Modul aufteilen (reines Verschieben).
2. Kernel-Extraktion (Dateien verschieben, Imports umschreiben, keine Shims).
3. Module verschieben (catalog, content inkl. Split `import-jobs.ts`, feeds, summaries, preferences, enrichment, reader, mail, reading-list, system).
4. Modul-Registry (`queues`, `registerWorker`), `main.ts` Queue-Liste daraus.
5. Web-Feature-Ordner.
6. Operation-Kernel + Routen-Migration (OpenAPI unverändert).
7. Erklärungen (Präferenz + Score, inkl. `article_scores.input_snapshot`).
8. Migration + Leseliste (native/Karakeep, Einstellung, UI „Leseliste“, Ansicht).
9. Manuelle URLs.
10. Chat (Pi-Sessions im Worker, Turns/Bestätigungen in PG, SSE, UI).
11. UX-Fixes (siehe unten), Doku.

## UX/Bugs (Review, zu prüfen)

- Zurück-Taste/Deep-Links: Einstellungen/Tab/Seite nicht in History (`App.tsx`), `lang="en"` in `index.html`.
- Fehler ohne Retry/Dismiss; `window.confirm` gemischt mit eigenen Dialogen; Stale-Punkt nach jedem Einstellungsbesuch; Ungespeicherte Einstellungen gehen beim Verlassen verloren.
- Server: Readiness-Version manuell (`app.ts`), 4xx alle → 400, `InvalidCursor` für fremde Validierung, SQL in Handlern, `import-jobs.ts` mischt Import und Verarbeitung, `wakeDue` über alle Kontexte, `config.ts` importiert Karakeep-Adapter, Stimmenliste „Beitrag“ unvollständig.

## Datei-Zuordnung (src/server, relativ)

kernel/ (importiert kein Modul):
- config: `config.ts` (Karakeep-Client-Import entfernen; reading-list validiert eigene Config)
- db: `adapters/postgres/{client,migrate}.ts`, `schema/*`, `domain/postgres-json-text.ts`
- queue/tasks: `poll-loop`, `task-store`, `worker-heartbeat`, `ports/{task-queue,unit-of-work}`
- ai: `adapters/pi/*`, `application/usage`, `domain/usage`, `ports/{ai,usage,input-token-counter}`, `postgres/{usage-admission-store,usage-owner}`, `application/score-context-request` (Modellgrößen, von 5 Modulen genutzt); Shims `pi/{classifier,generator,sessions}.ts` löschen
- net: `adapters/web/{request,public-address,public-url,iana-snapshot,search,search-worker}`, `ports/{public-web,web-search}`
- clock: `domain/clock`
- http: Plumbing aus `app.ts` (Security-Hooks, Error-Handler, Static, Swagger, SSE-Hub)
- operations: neu
- Einstiegspunkte: `composition-root.ts` → `serve.ts`; `worker.ts`, `main.ts` bleiben

modules/:
- catalog: `postgres/{catalog-store,tag-policy-store,tag-merge-store,tag-cleanup,source-defaults-store}`
- content: `application/{prepare-article,classify-article-quality}`; `postgres/{content-store,explicit-article-processing,source-permission-store}`; automatischer Verarbeitungsteil von `import-jobs.ts` (ab ~Z. 79); `web/{extract,readability-worker,youtube-transcript,podcast-transcript}`; `domain/{article-kind,content-quality,source-permission,subtitle-selection,transcript-cues,webvtt}`; `ports/source-fallback-permission`; `http/article-content`
- feeds: `adapters/freshrss/*`; `ports/freshrss` → `ports/feed-source`; `postgres/{import-jobs (Run-Teil),import-runner,import-store,source-icon-store}`; `application/scan-unread`
- summaries: `postgres/{summary-jobs,summary-store}`; `application/summarize-article`
- preferences: `domain/preferences`; `postgres/{preference-sql,preference-store,preference-admin-store}`
- enrichment: `postgres/{article-jobs,article-worker,category-task-input-store,tag-task-input-store,score-admission,score-worker,score-store,score-handoff,score-task-input-store,score-reader-store,context-store,inference-recovery,local-queue-preflight}`; `application/{categorize,assign-tags,bounded-article-request,run-stored-*-task,run-direct-score-task,prepare-context,process-context-chunks,score-long-text}`; `domain/{article-handoff,context-reduction}`; `local-processing.ts` → `enrichment/worker.ts`; Shim `domain/enrichment.ts` löschen
- reader: `postgres/{reader-query,reader-store,reader-view-store,reader-settings-store}`
- reading-list: `adapters/karakeep/*`, `ports/karakeep`, `postgres/karakeep-jobs`
- mail: `postgres/mail-store`
- system: `postgres/{activity-store,usage-store}`, `http/{budgets,models}`
- chat: neu

Web: `features/reader` (ArticleRow, ExpandedArticle, GroupedList, grouped, Toolbar, BulkBar, ActionBar, ViewSettings, filters, data, pull, ReaderHeader, MultiSelect, signals), `features/article` (ArticleContent, ArticleMenu, ArticleProcessing, ArticleScores, Summary, Markdown, markdown-parser, VideoPlayer, video, media, SourceIcon, formatScore, score-colors), `features/preferences` (VoteChips, Weighting, preferences), `features/reading-list` (useKarakeep → useReadingList), `features/settings` (*Settings, *Section, settings-ui, settings-logic, processing-logic, tag-policy-form), `features/activity`, `features/chat`, `lib/` (api, icons, Logo, MenuButton, format, labels, safe-link, theme, live, TagPicker). `App.tsx` bleibt Shell.

Risiken Slice 2/3: ~416 Importzeilen in 86 Testdateien; `vi.mock`-Stringpfad in `tests/unit/pi-codex-evidence-wire.test.ts:11`; Worker-Thread-URLs in `extract.ts:49-50`, `search.ts:68-69` (Worker-Dateien mitverschieben); Schemapfad `drizzle.config.ts:5`; Dockerfile/tsconfig.build Pfade prüfen.

## Operation-Katalog

```ts
type Safety = 'read' | 'write' | 'sensitive';
class OperationError extends Error { kind: 'invalid'|'not_found'|'conflict'|'unprocessable'|'unavailable'; code: string }
interface Operation<I, O, D> { name: string /* 'reader.setArticleState' */; description: string; safety: Safety; input: TObject; output: TSchema;
  available?(d: D): boolean; handler(d: D, input, ctx: { requestId; actor: 'user'|'chat'; signal; events }): Promise<O> }
bind(app, op, { method, path, params?, status?: number | ((out) => number) })
```
- Fehler-Mapping invalid→400, not_found→404, conflict→409, unprocessable→422, unavailable→503; bestehende Wire-Codes im Envelope `{error:{code,message,requestId}}`.
- Bestehende JSON-Schemas per `Type.Unsafe` einhüllen, Wire unverändert (OpenAPI-Snapshot).
- Fastify-Ajv koerziert Typen (`coerceTypes:'array'`) – deshalb manuelle Body-Typprüfungen in `app.ts:166-209`. Body ohne Koerzion validieren, Hook-Zweige beim Migrieren entfernen.
- Chat-Tool-Name `name.replaceAll('.','_')`; nicht `available` → ausgefiltert; Ausgabe ≤16 KB.
- Safety: read = Artikel list/get/groups, Inhalt (≤8k-Chunks), Summary/Scores/Feedback get, Katalog-/Quellenlisten, Präferenzliste, Erklärungen, Leseliste list, Aktivität. write (Bestätigung) = gelesen/Favorit, Votes, Kategorie/Tags, Leseliste add/remove/addUrl, Summary anfordern. sensitive (nie Chat) = alle Einstellungen, Score-Definitionen, Katalog anlegen/umbenennen/archivieren, Tag-Merge, Quellenrechte, Mail, Pipeline-Runs, Retries.

## Datenmodell (verifiziert)

`articles.context_id`/`freshrss_id` NOT NULL, `unique(context_id, freshrss_id)`. Keine Spalte nullable machen: synthetischer Kontext `kind='manual'`, externe ID `url:<sha256(kanonische URL)>` (idempotent).
```sql
alter table import_contexts add column kind text not null default 'freshrss' check (kind in ('freshrss','manual'));
alter table app_settings add column reading_list_backend text not null default 'karakeep' check (reading_list_backend in ('native','karakeep'));
create table reading_list_items (article_id uuid primary key references articles(id) on delete cascade, added_at timestamptz not null default now(),
  added_via text not null check (added_via in ('article','url')), archived_at timestamptz);
alter table article_scores add column input_snapshot jsonb;  -- ≤16 KB
```
- `ImportJobs.wakeDue` nur `kind='freshrss'`. Präferenzsignal Stufe 3: Karakeep-Erfolge ∪ `reading_list_items.added_at`; Gewicht `signal_weight_karakeep` bleibt, UI-Label „Leseliste“.
- Artikel-DTO + `readingListState`, `origin`; `karakeepState` und `/api/v1/karakeep*` bleiben kompatibel.
- Erklärung Präferenz: Basis b, Offset, N, E, Rate, Abweichung, Rang, Top-50 beitragende Artikel (Stufe, c, Zerfall, c·Zerfall) – `article_id` durch `pref_<type>_contributions/_exposed` reichen. Score: Definition, gespeicherter Input-Snapshot (Präferenzwerte zum Bewertungszeitpunkt, geschrieben in `publishCandidate` `score-store.ts`), aktuelle Werte; ältere Scores „Eingaben nicht gespeichert“.
