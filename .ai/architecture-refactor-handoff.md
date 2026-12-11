# Architecture refactor, reading list, explanations — Handoff

- Updated: 2026-12-11 (second session)
- Workspace: `/home/matthias/feedrafter`, branch `master`, HEAD `b252d9a` plus this update
- Baseline before this work: `69b1ac2`
- Canonical plan: [.ai/architecture-refactor-plan.md](architecture-refactor-plan.md) (German; decisions, module map, operation-catalog design, data model)

## Overview

The refactor is committed: server and web code are organized into feature modules. FreshRSS sits behind a feed-source port. A typed read-operation catalog exists. Ratings for categories, tags and sources can be explained, and article scores show the inputs the model received. The reading list has two backends, native and Karakeep, and accepts manual URLs. Settings now take part in browser history.

**Chat is deferred by user decision.** There is no chat runtime, no provider key and no deployment change for chat.

**Status 2026-12-11 (end of second session):** views regression fixed; UX items 4 done; server smells 5 done except the hand-written `reader-mock.ts`; six more read operations. Full integration/API suite green serially (83 files, 1192 tests), Playwright 211 passed, unit 1068 passed. Local Compose stack rebuilt and running `b252d9a` with all four compose files. Production is not migrated (0028–0030 pending there).

**Local stack command (all four files, never only `compose.local.yaml`):** `docker compose --env-file .env.local -f compose.local.yaml -f compose.local.tailscale.yaml -f compose.local.freshrss.yaml -f compose.local.karakeep.yaml …`. With only the base file, APP_ORIGIN becomes 127.0.0.1 (Tailscale access gets 403) and FreshRSS/Karakeep are off.

## Goal and scope

User request: refactor the first working version into a maintainable, extensible architecture. It should support future work: LLM chat and app control (WebMCP-like), an own RSS processor replacing FreshRSS, and an own reading list replacing Karakeep. Fix bugs and UX issues found along the way, and make it understandable how ratings (Bewertungen) of categories, tags and sources are calculated.

User decisions, also recorded in the plan:
- Feature modules on server and web; a typed operation catalog.
- Ports for feeds and the reading list.
- Reading list: the existing Karakeep icon becomes a generic "Leseliste". The backend can be switched between native and Karakeep; they are separate backends, Karakeep is not a mirror. Favorit is unchanged.
- Manual URLs go through the full pipeline, are visible in the reader and get an automatic summary.
- Chat, if built: transcripts as Pi SDK session files (not PostgreSQL). Reads run automatically, writes need explicit confirmation. **Later: "skip the chat for now".**
- Commit directly on `master`. Integration tests are slow, so run targeted tests per slice.

## Verified state

Commits from `69b1ac2` to `21e7d0d`:

| Commit(s) | Content |
|---|---|
| `5ab8378` | Plan file |
| `419d304` | Guardrails: OpenAPI snapshot test (`tests/unit/__snapshots__/openapi.json`, keys sorted), `tests/unit/architecture.test.ts` (import rules), readiness migration version read from `drizzle/meta/_journal.json` |
| `15771b0` | `http/app.ts` split into route groups |
| `6c15048` | `src/server/kernel/{config,db,queue,ai,net,clock,http}` |
| `da49924` `520f781` `ebd232d` `5318524` `d6e4686` `f29be40` | Modules catalog, content, feeds (incl. import-jobs split, `FeedSource`), summaries, preferences, then enrichment, reader, reading-list, mail, system |
| `01cc790` | Module registry: routes, worker registration and queue names via module `index.ts`; `src/server/serve.ts`, `src/server/queues.ts`; `docs/architecture.md` code-structure section |
| `fa7bb51` | `index.html` `lang="de"` |
| `83d4837` | Preference explanation: `GET /api/v1/preferences/{tags\|sources\|categories}/:id/explanation`, `src/shared/preference-explanation.ts`, UI "Präferenz erklären" in the settings rows (now `src/web/features/preferences/`) |
| `c0997b3` | Operation catalog: `src/server/kernel/operations.ts` (`defineReadOperation`, TypeBox `Check`, no coercion), `kernel/http/operations.ts` (`bindReadOperation`, `GET /api/v1/operations`), `modules/reader/http/article-operations.ts` (`reader.searchArticles`, `reader.getArticle`). Read only; no execute endpoint. |
| `19e8bb0` | Web code in `src/web/features/{reader,preferences,reading-list,activity,settings}` and `src/web/lib`; `App.tsx`, `main.tsx` and `style.css` remain the shell |
| `ac2fcd2` | Migration `0028_reading_list`: backend setting (default `karakeep`) and native membership; port `modules/reading-list/application/reading-list.ts`; adapters native and Karakeep; `GET/PUT /api/v1/reading-list`, `POST/DELETE /api/v1/articles/:id/reading-list`; settings UI under Allgemein → Leseliste; "Leseliste" view. `/api/v1/karakeep*` stays compatible. |
| `0a81dd5` | Migration `0029_manual_reading_list`: manual import context, `POST /api/v1/reading-list/urls`, canonical URL with dedupe, source "Manuell hinzugefügt". The HTTP process never fetches the URL; the worker uses pinned-DNS PublicWeb. FreshRSS scheduling and acknowledgements skip manual contexts. |
| `8ba7649` | Migration `0030_score_input_snapshot`: `article_scores.input_snapshot`, written atomically on publication (classifier and long-text paths). `GET /api/v1/articles/:id/scores` gains `inputSnapshot`. UI "Bewertungen erklären" in the article detail. Older scores show "nicht gespeichert". |
| `80f62fc` | Settings in history: `#settings/<tab>` (`settingsTabFromHash`); Back returns to the reader; reload keeps the tab; dynamic `document.title`; focus returns to the settings button. Plan marks chat as deferred. |
| `21e7d0d` | README and `docs/api.md` updated for manual URLs |
| `eea2fc8` | Fix: `useReaderViews(online && reader)` so saved views changed in settings appear on return (button and browser Back); e2e regression test in `reader-ux.spec.ts` |
| `915a4aa` | `context-persistence.test.ts` expects the 0030 `input_snapshot` column |
| `e9a74fb` | UX: dismissable error banner, list retry, empty-state actions, filter panel "Fertig", scrolling settings tabs, `useConfirm` (`src/web/lib/confirm.tsx`) replaces `window.confirm`, darker light slate-500 |
| `9fb8fe2` | Unsaved settings guard (`src/web/lib/unsaved.ts`): button, browser Back, "Artikel anzeigen", beforeunload |
| `e75fd61` | Strict (non-coercing) body validation (`kernel/http/validation.ts`), manual type guards removed; framework 4xx keep status (404/405/406/413/415/429) |
| `19162e8` | No SQL in HTTP handlers; `ScoreStore.saveSuccessful` removed (tests seed via `tests/helpers/scores.ts`); `pref_articles` skips unread articles without votes/signals |
| `b252d9a` | Read operations `reader.listViews`, `catalog.listScores`, `feeds.listSources`, `preferences.explainTag\|Source\|Category`; modules return operations, `app.ts` lists them |

## Decisions and rationale

- **Drizzle schema stays central** in `src/server/kernel/db/schema/`. Tables have foreign keys across modules, and drizzle-kit needs one entry file. Table ownership is documented in `docs/architecture.md`.
- **Cross-module imports only via `modules/<m>/index.ts`**, enforced by `tests/unit/architecture.test.ts`. Allowed edges are in the test and in `docs/architecture.md`.
- **The operation catalog exposes only `read` operations.** Write operations and a generic executor are intentionally absent. Before any chat or WebMCP write: an explicitly approved typed operation, the exact action shown to the user, one-time confirmation, revalidation and idempotency.
- **Native preference-signal equivalence is deferred:** saving to the native list is not yet a preference signal. Karakeep successes count as before.
- **Score explanation records real inputs, no computed formula:** the score is an LLM output. The snapshot holds at most 12 tag details plus their total, and no article text or prompt. Production has no reduced-evidence path; the fallback scores the full text.
- **PublicWeb rejects all IP literals**, not only private ones. This was kept as is.
- **Chat deferred.** Expert findings for later, verified against Pi 1.4.0:
  - Pi exposes the needed hook: `session.agent.streamFunction` (StreamFn) for admission per send.
  - `serve` may not use the SDK loaders on session files, because `loadEntriesFromFile` appends a newline. It needs its own strictly read-only JSONL projection.
  - A pg-boss job carrying only an ID cannot deliver the prompt. A private `serve` → worker channel is required; a Unix socket was proposed.
  - An output cap requires the API-key route `openai/gpt-4.1-mini` on `/v1/responses`; the Codex/ChatGPT route omits `max_output_tokens`.
  - `chat` is marked unused in `src/shared/model-settings.ts`.
  - The spec (`docs/dev-agentic-news-reader-spec.md` AC18) still describes Pi-chat as planned.

## Evidence

All results below were observed on the commit named.

- `npm run typecheck`, `node node_modules/eslint/bin/eslint.js src tests` → pass (`80f62fc`, `21e7d0d` docs only).
- `node node_modules/vitest/vitest.mjs run --reporter=default tests/unit` → 67 files, 1067 tests passed (`80f62fc`, as working-tree state before commit).
- `node node_modules/@playwright/test/cli.js test --workers=1` → 203 passed (`80f62fc`).
  - A parallel run before that had 3 failures. Two were tests that reopened settings after a reload, which now restores the tab; they were adjusted. One was a focus flake in `catalog-settings.spec.ts` "tag search…", which passed 3/3 when repeated and in the serial run.
- Targeted integration and API slices, per the worker reports:
  - `f29be40`/`01cc790`: 238 tests in 21 files.
  - `ac2fcd2`: 47 tests, including the upgrade from 0027 and the real pg-boss Karakeep path.
  - `0a81dd5`: 54 tests in 15 files, including the upgrade from 0028, concurrent dedupe and offline worker processing through to the summary.
  - `8ba7649`: 283 targeted tests, including legacy scores, a captured snapshot despite changed preferences, and both score paths.
  - `83d4837`: `preference-admin` and `implicit-feedback`, 21 tests.
- The OpenAPI snapshot changed only additively. It was checked by diff after `83d4837` and `c0997b3`; the workers reported additive changes for the later slices.
- Running `npm run test:integration` in full was aborted at the start (very slow). A broad run by the manual-URL worker was stopped after `article-worker.test.ts` hung. Unchanged web-search/prepare specs failed under load and passed 120/120 when rerun serially.

## Open points and blockers

0. **Resolved in `eea2fc8`.** Only the saved views were affected: sources, score options, thresholds and catalog hooks are gated on `online && reader` and refetch on return anyway. Original note: the old `backToReader()` called `views.reload()`, `setOptionsVersion(n => n + 1)` and `setListStale(true)`. The history-based version in `src/web/App.tsx` no longer does any of this, either on "Zurück zur Liste" or on browser Back via `popstate`. As a result, saved views, sources, score options, categories and tags changed in settings may not appear in the reader until a reload. The 203 Chromium tests do not catch this. Fix: when switching from settings back to the reader (the `returned` effect), call `views.reload()` and `setOptionsVersion(n => n + 1)`, plus a regression test.
1. **Resolved:** `--no-file-parallelism tests/integration tests/api` → 83 files, 1196 tests passed (1 stale expectation fixed in `915a4aa`), ~26 min, no hang. Playwright `--workers=1` → 204 passed (after `vite build`; Playwright serves `dist` via `vite preview`).
2. **Deployment:** local Compose stack rebuilt, migrated (31 migrations, 0000–0030) and healthy; backup in `~/feedrafter-backups/20261211-171032-pre-0028/` (old images were not retained; rollback = rebuild `21e7d0d` + restore). Local `.env.local` has Karakeep vars but `compose.local.yaml` does not pass them, so `karakeepAvailable: false` while the backend default is `karakeep` — switch to native under Allgemein → Leseliste or wire the env. **Production not migrated.** Before deploying: matched backup (DB + data volume), `migrate`, then start app and worker. See `docs/operations.md`.
3. **Resolved:** the four stray test containers were removed with approval.
4. **UX review items: done** in `e9a74fb`/`9fb8fe2` (all items below). Original list:
   - the error banner cannot be dismissed and has no retry;
   - native `window.confirm` (`CatalogSettings.tsx`, `ViewSettings.tsx`, `ArticleMenu.tsx`, `BulkBar.tsx`) alongside custom dialogs;
   - ~~settings show the stale dot on every visit~~ resolved: the dot is now set only by live changes received while in settings;
   - unsaved settings are lost when leaving without warning;
   - the mobile filter panel has no "Fertig" button;
   - the settings tabs wrap at 390px;
   - empty state without actions;
   - `text-slate-500` contrast.
   - The scout's claim of a missing manifest is **wrong**: vite-plugin-pwa generates it.
5. **Server smells: done** in `e75fd61`/`19162e8`, except `tests/helpers/reader-mock.ts` still duplicating the API contract. Original list:
   - every 4xx is mapped to 400 `INVALID_REQUEST`;
   - manual body-type guards exist because of Ajv coercion;
   - SQL inside HTTP handlers;
   - `score-store.ts` `saveSuccessful` is used only by tests;
   - `PREFERENCE_ARTICLES` materializes every article per call (explanations add more calls);
   - `tests/helpers/reader-mock.ts` duplicates the API contract by hand.
6. **Operation catalog:** 8 read operations (see `docs/api.md`). Writes remain intentionally absent; other read routes can follow the same pattern.
7. Chat, an own RSS processor and a browser share target were not started. Native list saves as a preference signal are deferred.
8. `.vitest/json/output.json` is tracked and gets modified by the npm test scripts. Use the Vitest CLI with `--reporter=default`, or restore the file.

## Next action

Decide with the user: production deploy (matched backup, `migrate` for 0028–0030, start app and worker; `docs/operations.md`), replacing the hand-written `reader-mock.ts` with a contract-derived mock, or the deferred items (chat, own RSS processor, native list saves as preference signal).
