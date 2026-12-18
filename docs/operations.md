# D1 operations

## Boundary and contents

The image contains one Node app with two entry points: `serve` (UI and API on the same origin, request recording only) and `worker` (all background work, no HTTP port). Production Compose runs both services; PostgreSQL and HTTPS termination are external. **No built-in login:** allow access only via a private VPN/network and external access controls; never publish directly to the Internet. The example binds to host loopback; an existing trusted HTTPS proxy may connect there. Preserve the original Host header and WebSocket/SSE-compatible streaming behavior. Set `APP_ORIGIN` to the exact external HTTPS browser origin (including port); requests with another Host or Origin are rejected. Do not set `TRUSTED_PROXIES` unless needed; if used, pass only the actual trusted IPs/CIDRs in an operator-maintained Compose override. No proxy, database, Docker socket or full personal Pi directory is included.

App code and dependencies are root-owned; process UID/GID is 1000. Compose enforces a read-only root filesystem, drops capabilities and mounts a 64 MiB `/tmp` tmpfs. An existing private host directory is mounted at `/data`; assign UID/GID 1000 and restrict host permissions. Set an operator-enforced filesystem quota on it; the bind mount itself is not size-limited. `/tmp` is ephemeral. The current D1 app does not yet use `/data` for Pi credentials/sessions; `setup-ai` and Pi authentication are future work, not commands available now.

## Setup and migration

Do not run these commands against production during testing. For an intended private installation, prepare an external PostgreSQL database and its credentials, private VPN and TLS proxy. Review and restrict the Docker host and DB network access. Copy `.env.example` to `.env`, set its values and `chmod 600 .env`; create the specified absolute `APP_DATA_DIR` beforehand with restricted permissions and ownership 1000:1000. The database URL must be reachable **from the container**; localhost refers to the container. Protect credentials in backups and operator environments. Compose environment variables are visible to Docker administrators; never commit `.env`, expose Docker access to untrusted users, or publish `docker compose config` output containing secrets.

```sh
docker compose build
# Explicit, one-off administrative action; never automatic on serve.
docker compose run --rm --no-deps app migrate
docker compose up -d app worker
```

The migrate command requires both `DATABASE_URL` and `APP_ORIGIN`; it applies Drizzle migrations and provisions pg-boss objects/queues. Use database privileges sufficient for those operations; arrange runtime privileges separately as appropriate. Back up first before upgrading an existing database. `serve` never migrates or provisions schema/queues. Do not start competing migration/restore operations. `docker compose stop app` gives the app 40 seconds for graceful shutdown. Check image version and DB compatibility before upgrades; no automatic schema downgrade exists.

FreshRSS and Karakeep access can also be saved in **Einstellungen → Allgemein → Integrationen**; saved access wins over the environment (mode „Aus Installation“ leaves it to the variables below). Saved secrets are sealed (X25519 + AES-256-GCM) to the worker's key: the worker creates `/data/integration-key.pem` (owner-only; override with `INTEGRATION_KEY_FILE`) on first start and publishes only the public key to the database, so the web process can store secrets but never read them, and database dumps contain no usable secret. **Back up the key file separately from database dumps.** Without it (or with a new key) saved secrets are dropped at the next worker start and own access falls back to the environment until entered again. A save restarts app and worker within about 10 s (requires the `restart: unless-stopped` policy). FreshRSS is disabled by default. If explicitly enabled in an operator-maintained override, pass `FRESHRSS_ENABLED=true`, `FRESHRSS_BASE_URL`, `FRESHRSS_EMAIL`, and a protected read-only mounted secret file via `FRESHRSS_API_PASSWORD_FILE`; see [server/API](server-api.md). Protect Docker configuration and secret files. D1 **never sends FreshRSS read acknowledgements**, even when configured; pending intents remain visible. No provider credentials belong in the image, build context, documentation or logs.

## Request limits (Einstellungen → Verarbeitung)

The daily limits and concurrency per bucket (automatic, interactive, classifier) are stored in `budget_settings` and edited in the web UI under Einstellungen → Verarbeitung; the same tab shows the usage per UTC day. A saved limit applies to the next request, with no restart. Unset limits mean no limit.

`LOCAL_CLASSIFIER_CONCURRENCY`, `LOCAL_AUTOMATIC_DAILY` and `LOCAL_AUTOMATIC_CONCURRENCY` are optional emergency ceilings, not defaults. When set, the stricter of ceiling and saved limit applies, and the tab shows the ceiling as "Server-Obergrenze". To let the UI decide, remove them from the environment of both `app` and `worker` and recreate both containers. Set the same values for both services: the `worker` enforces its own copy, the `app` only displays it. A ceiling is read at start, so changing one needs a restart. Invalid values stop the start. `LOCAL_CLASSIFIER_DAILY` is ignored with a warning.

Raising a daily limit does not wake tasks that were already paused by it: they resume after the next UTC midnight (00:01 UTC). Tasks paused by a concurrency limit or a provider rate limit retry with a bounded backoff (at most 15 minutes). The counters count admitted requests, including later failed ones, so they are not cost figures.

## Models per task (Einstellungen → Verarbeitung → Modelle)

The tab lists the model of every task type. The server runs one pinned model per kind: `typesafe/jev-latest` for quality, category and scores, `openai-codex/gpt-6-luna` for tags, text condensation and summaries. The five processing roles are therefore shown read-only ("Fest vorgegeben"); the worker refuses to start AI processing (`processing: refused`, log "Local processing refused: configure model roles") if their stored values differ, so they are not freely editable. The summary can be left unset or set to the text model; both give the same behavior. Roles that no code runs (`extraction_agent`, `chat`, `transcription`) are listed as "nicht verwendet" and cannot be changed.

"Standard wiederherstellen" resets a role to the deployment default from code and also repairs a stored value the server cannot run. Every change asks for confirmation first: costs may change, results of tasks that are running at that moment are discarded as stale (existing scores and tags stay), queued tasks can fail with "Konfiguration erforderlich" if the stored value does not match the worker's configuration, and summaries work only with supported models.

**Restart:** the worker reads the model roles once at startup and the web process attaches summaries once at startup. A saved change that was runnable but not picked up shows "Neustart von Worker nötig" (or "Neustart von Web und Worker nötig" for the summary); restart with `docker compose up -d app worker` (or `restart worker` / `restart app`). Nothing needs a restart when the page shows no such hint. The hint is derived from the worker heartbeat and the web process's attach state, so it can show up late: the heartbeat is seen within 30 seconds.

A model change advances the catalog epoch. Tasks that were prepared earlier end as superseded (`stale_basis`) and store nothing; the change does not requeue them, so re-evaluate the affected articles if you need their results.

## Synthetic local product test

The test-only fixture described in [README](../README.md#repeatable-synthetic-product-test) starts its own uniquely named disposable PostgreSQL 18 container and real PgBoss, injects fake AI in-process, and stops its own resources. It never accepts an external database URL. It uses real preparation and admission but does not wire automatic import, live providers, recovery or normal-serving category/tag workers. Queue provisioning remains an explicit migration operation. Local evidence is not authorization to activate production inference: target/rollback, provider/model/auth, article disclosure, usage limits and a separately approved canary remain open; see [verification](verification.md).

## Health and troubleshooting

The `worker` service has no HTTP port. Its Compose healthcheck queries `worker_heartbeats` and passes while the heartbeat is at most 60 seconds old. Run exactly one worker: a second `worker` process refuses to start (`Worker already running`). The reader reads worker state from `GET /api/v1/activity`.

Both `app` and `worker` use `restart: unless-stopped`. The worker writes its heartbeat over the advisory-lock connection; if that connection fails or does not answer within 10 seconds, the worker stops and exits with status 1, and the restart policy starts a fresh one.

Connections: the web pool holds at most 10 and the worker pool at most 20 (`WORKER_POOL_MAX`). pg-boss keeps its own pool per process (default 10). Plan PostgreSQL `max_connections` for about 50 plus headroom. Provider-bound tasks hold one worker connection each while they run.

`/api/v1/health/live` checks the process; `/api/v1/health/ready` checks DB connectivity and required schema/version (the newest applied migration must be the last entry of `drizzle/meta/_journal.json` shipped in the image), not provider availability or writable data mounts. The web image healthcheck checks write access to `/tmp` and probes readiness locally with the configured Host; `/data` is mounted into the worker only. A 503 means DB/schema is unavailable or mismatched: verify configuration and migrate explicitly; no provider calls are made by the probe. The web listens before the queue is available: queue-dependent routes (imports, article processing, Karakeep, score retries, summaries) answer 503 until the queue attaches in the background (retry every 3 seconds), so no restart is needed after `migrate`. When testing from the host or monitoring agent, send Host matching `APP_ORIGIN` (and route through the private boundary). Inspect health with `docker compose ps` and logs with `docker compose logs app`; restrict access to operational output. The application suppresses detailed startup and queue errors to avoid leaking credentials; inspect database-side diagnostics securely.

## Upgrade to web and worker (from the single-process image)

Back up first (see below). Stop the old single-process `app` before the first start of the new image: it executes work itself and does not take the worker lock, so it must not overlap with the new worker.

```sh
docker compose stop app
docker compose run --rm --no-deps app migrate   # applies 0014 and 0015; the web reports 503 until then
docker compose up -d app worker
docker compose ps                                # wait until both are healthy
```

## Backup and restore

Operator defines frequency, retention, encryption, RPO and access policy. An image alone is not a backup. Take a **matched, quiescent** cut: stop all app instances and any standalone workers/writers, wait for shutdown, then back up the full DB (including `public`, `drizzle` and `pgboss` schemas) and the matching persistent `/data` directory. Back up any Pi authentication and session files that later versions store there. Do not include ephemeral `/tmp` or model caches. Protect and encrypt archives and transport; they can contain articles and credentials. Record the image digest and config version alongside the pair without embedding secrets.

Example: run PostgreSQL client tools from an authorized operator environment, configured through protected `PGSERVICEFILE`/`PGPASSFILE` or another secure mechanism, with `PGSERVICE` selecting the **intended** database. Verify host/database before every destructive operation. Paths below are placeholders on protected storage, not shell variables from `.env`.

```sh
docker compose stop app worker
umask 077
pg_dump -Fc --file=/secure/backup/feedrafter.dump
tar -C /absolute/path/to/private/feedrafter-data -czf /secure/backup/feedrafter-data.tar.gz .
# Resume only after both captures succeeded and are secured.
docker compose up -d app worker
```

Test restore into an isolated empty database and empty private data directory, with no production URLs, no external provider configuration, and no inbound traffic. Use the matching image and database version first. Restore the DB and matching data archive together; preserve ownership and permissions. The DB target must already exist and have suitable roles/permissions; `--no-owner --no-privileges` assigns ownership to the restore user. Example with client environment deliberately pointed to the isolated empty target:

```sh
pg_restore --exit-on-error --no-owner --no-privileges --dbname=feedrafter_restore /secure/backup/feedrafter.dump
tar -C /absolute/path/to/empty/restore-data -xzf /secure/backup/feedrafter-data.tar.gz
```

Point an isolated app instance at that restored pair. Run the explicit migration only if upgrading the restored image/schema, after retaining the original matched backup. Verify readiness and persisted read state before any operator-controlled switch. For schema-changing rollback, restore the prior matched DB/data backup with its matching image; never rely on automatic downgrade. `tests/container/operations.sh` demonstrates matched DB/data backup and restore, including read-state continuity and a data-volume fixture; Pi session restore cannot be demonstrated until Pi exists. See [verification](verification.md#restore-evidence-and-limits) for the actual local command, result and unverified operator/deployment gates.

## Migrations 0011 and 0012 (reader core)

Back up the database and data volume before applying them (`npm run db:migrate`).

- **0011 video kind**: stored YouTube links that were labelled `article` become `video`. Only the `kind` column changes; URLs, read flags, scores and history are untouched. Every change is recorded in `article_kind_corrections`. Exact revert: `update articles a set kind = c.previous_kind from article_kind_corrections c where c.article_id = a.id;`
- **0012 reader core**: adds descriptive score levels (filled only for the four seeded scores and only where none are set; prompts are unchanged), score provenance (`article_scores.model`, `tags_unavailable`), the summary base prompt (`app_settings.summary_prompt`) and summary provenance (`article_summaries.prompt`, `model`). It clears the classifier (JEV) daily request limit only if it still has the seeded value 2000. Revert the budget change with `update budget_settings set daily_requests = 2000 where bucket = 'classifier';`.

Both migrations are idempotent. Readiness (`/api/v1/health/ready`) reports 503 until 0012 is applied.

## Migration 0013 (worker heartbeat)

- **0013 worker heartbeats**: adds the additive table `worker_heartbeats` (one row, `worker = 'worker'`). Nothing is changed or deleted. The worker writes it every 10 seconds; `GET /api/v1/activity` reports `online` while `seen_at` is at most 30 seconds old. Readiness reports 503 until 0013 is applied. Rollback: drop the empty table only after stopping every worker.

## Migrations 0014 and 0015

Back up the database before applying them; they run only through `migrate`. Readiness reports 503 until 0015, and therefore 0014, is applied.

- **0014 source defaults**: adds the nullable column `sources.default_category_id` and the table `source_default_tags` (cascades with its source). No backfill: existing articles keep their categories. Nothing existing is changed or deleted. Rollback, after stopping `app` and `worker`: `alter table sources drop column default_category_id; drop table source_default_tags;` (discards the defaults only).
- **0015 activity indexes**: adds `tasks_active_idx` (partial index over active task states) and `tasks_updated_at_idx` on `processing_tasks`. Data is unchanged. The plain `CREATE INDEX` takes a SHARE lock on `processing_tasks` while it builds, so writes wait; run it in a quiet window. Rollback: `drop index tasks_active_idx, tasks_updated_at_idx;` (performance only).

## Migration 0016 (reader UX)

Back up the database before applying it; it runs only through `migrate`. Readiness reports 503 until 0016 is applied.

- Adds `articles.is_favorite` (default false; local only, never sent to FreshRSS) with the partial index `articles_favorite_idx`, `sources.icon_key` (validated FreshRSS favicon hash, null until the next import refreshes it), the cache table `source_icons` (cascades with its source), and the reader defaults `app_settings.default_read_filter`, `default_sort`, `default_score_id`, `default_direction` with check constraints.
- Changes the default summary prompt. `app_settings.summary_prompt` is updated only where it still equals the previous default; an edited prompt is kept. The column default becomes the new prompt.
- Rollback, after stopping `app` and `worker`: `drop table source_icons; alter table sources drop column icon_key; alter table articles drop column is_favorite; alter table app_settings drop column default_read_filter, drop column default_sort, drop column default_score_id, drop column default_direction;` (discards favorites and reader defaults; restoring the old prompt needs the prior backup or a manual update).

## Migration 0017 (tag cleanup suggestions)

Back up the database before applying it via `migrate`; readiness reports 503 until migration 0017 is applied. The migration only adds `tag_merge_suggestions`. It does not merge, delete or backfill catalog tags or votes.

The worker checks the catalog at startup and once a minute, recomputing suggestions when the catalog revision changes at or above the configured catalog limit (default 100, see Migration 0020). Candidates are based on spelling and word overlap, not on model inference. They aim for the configured cleanup target (default 80) where the candidates suffice and remain available below the limit until used, invalidated, or the target is reached. Only the existing explicitly confirmed merge action moves article associations, votes and source defaults and removes source tags.

Automatic tagging receives a bounded shortlist of active tags, prioritizing mentions in the article. Its publisher adds at most the configured number of new tags per tagging run (default 3) and stops new automatic tags at the configured catalog limit (default 100 active tags). Existing tags can still be assigned. Manual tag creation is unchanged; existing data is not forcibly reduced to the cap.

## Migration 0018 (automatic summaries)

Back up the database before applying it via `migrate`; readiness reports 503 until migration 0018 is applied. The migration only adds the nullable column `score_definitions.auto_summary_min_score` (check: null or 0–100); every existing definition keeps it null, so nothing changes until a threshold is set in Einstellungen → Bewertungen ("Automatisch zusammenfassen", default 80). It backfills nothing: only results published after a threshold exists can request a summary.

With a threshold, the worker queues a summary after publishing a result at or above it for an article without a saved summary or queued/running summary request. It uses the normal summary request, recorded with `result.origin = 'automatic'` on the task (no schema change), and runs in the automatic budget bucket with its daily and concurrency caps; manual summaries stay in the interactive bucket. A summary the automatic bucket cannot admit ends as failed with the reason (for example `daily_limit`); a later result at or above the threshold or a manual request queues a new attempt without confirmation. A person asking for a summary while the automatic request is still queued turns it into an interactive one. Rollback, after stopping `app` and `worker`: `alter table score_definitions drop constraint score_definition_auto_summary, drop column auto_summary_min_score;`.

## Migration 0019 (category votes and category weight)

Back up the database before applying it via `migrate`; readiness reports 503 until migration 0019 is applied. The migration is additive: it creates `category_votes` (per-article votes -1/0/1 on a category, same shape as `source_votes`, cascade on article delete), adds `categories.manual_offset` (double precision, default 0, finite check) and `score_definitions.include_category_weight` (boolean, default false). It backfills nothing: every category starts with offset 0 and no votes, and no score definition changes until "Kategorie-Gewicht einbeziehen" is enabled for it. Categories are never deleted, only archived, so their votes are kept.

Category weight uses the same formula and half-life as tag and source weights. The fallback category (“Nicht zugeordnet”) cannot be voted on, is not listed under `/api/v1/preferences/categories`, and contributes no weight to a score prompt. Rollback, after stopping `app` and `worker`: `drop table category_votes; alter table categories drop constraint category_offset_finite, drop column manual_offset; alter table score_definitions drop column include_category_weight;`.

## Migration 0020 (configurable tag policy)

Back up the database before applying it via `migrate`; readiness reports 503 until migration 0020 is applied. The migration is additive: it adds three `NOT NULL` integer columns to `app_settings` and nothing else. Existing rows receive the previously fixed values, so behavior does not change until someone edits them.

| Column | Default | Check | Meaning |
| --- | --- | --- | --- |
| `tag_catalog_limit` | 100 | 10–1000 | Automatic tagging creates no new tags once this many active tags exist. |
| `tag_new_per_article` | 3 | 0–10 | At most this many new tags per automatic tagging run; 0 allows only existing tags. |
| `tag_cleanup_target` | 80 | ≥ 1 and < `tag_catalog_limit` | Count the worker's merge suggestions aim for once the limit is reached. |

The policy is edited in Einstellungen → Kategorien & Schlagwörter → “Regeln für automatische Schlagwörter”, or via `GET/PATCH /api/v1/settings/tag-policy` (see `docs/api.md`). The server validates the merged result, and the cross-column check makes the database reject any other combination. The shared constants in `src/shared/tag-policy.ts` are only the defaults for a missing settings row.

- **Lowering the limit deletes nothing.** Tags above the new limit stay active and assignable; automatic tagging merely stops creating new ones until the count falls below it. Manual tag creation is never limited.
- **Cleanup only proposes.** With the active count at or above the limit, the worker computes merge suggestions toward the target within a minute. Tags are only merged after an explicit confirmation in the reader.
- **In-flight work.** Saving a changed policy advances the catalog revision. A tagging task whose prompt was built under the old values is therefore settled as superseded (`stale_basis`) at publication, exactly as after any other catalog change, and can be retried; unchanged saves advance nothing. Publication reads the stored policy under the same exclusive catalog lock as before, so concurrent tagging jobs stay serialized and cannot exceed the limit.
- **Not configurable:** the model's maximum of 10 labels per article stays a code constant shared by the prompt, the answer validation and the publisher.

Rollback, after stopping `app` and `worker`: `alter table app_settings drop constraint settings_tag_cleanup_target, drop constraint settings_tag_new_per_article, drop constraint settings_tag_catalog_limit, drop column tag_cleanup_target, drop column tag_new_per_article, drop column tag_catalog_limit; delete from drizzle.__drizzle_migrations where created_at = 1796585373092;`. This returns to the fixed 100/3/80 behavior of the previous release.

## Migration 0021 (FreshRSS read marking)

Back up the database before applying it via `migrate`; readiness reports 503 until migration 0021 is applied. The migration only adds `app_settings.freshrss_mark_read boolean not null default false`, so behavior is unchanged: nothing is sent to FreshRSS until someone switches it on in Einstellungen → Verarbeitung → „Übernommene Artikel in FreshRSS als gelesen markieren“ or via `PATCH /api/v1/settings/import` `{ "freshrssMarkRead": true }`.

When on, every import (automatic or manual) marks each durably imported, still-unread FreshRSS ID read after the full scan, including all acknowledgements left pending by earlier runs. Check the existing FreshRSS favorites digest job before switching it on: it must not depend on unread state. Switching it off again stops further marks; entries already marked read in FreshRSS are not reverted.

Rollback, after stopping `app` and `worker`: `alter table app_settings drop column freshrss_mark_read; delete from drizzle.__drizzle_migrations where created_at = 1796623871836;`.

## Migrations 0033–0041 (native bookmarks, formatting, search, row layout, page metadata, today's extra)

Back up the database before applying them via `migrate`; readiness reports 503 until 0038 is applied. 0033/0034 replace the reading-list backend switch with `app_settings.karakeep_mirror` (on where Karakeep was selected), rename the Karakeep signal weight to `signal_weight_bookmark` and bookmark every article with a succeeded Karakeep request. 0035 adds `karakeep_imports`; 0036 adds `article_formatted_contents` and the unset `formatting` model role; 0037 splits the seeded views into „Ungelesen“ (without bookmark) and „Später“. 0041 adds `extra_requests`, `extra_day_utc` and `extra_granted_at` to `budget_settings` („+25 für heute“: more requests for the current UTC day only; the server ceiling still applies). 0040 adds `manual_page_metadata`; after it the worker looks up title, site and favicon of every manual article once (existing ones included). 0039 adds the nullable row layouts `app_settings.list_layout` and `reader_views.layout`. 0038 creates `article_search` with its triggers and indexes every existing article once, which reads all stored texts (up to 200,000 characters each) and can take a while on a large database.

Take over the active Karakeep bookmarks once, after migrating and with the worker's Karakeep configuration (read only towards Karakeep; a rerun skips what was taken over):

```sh
docker compose run --rm --no-deps worker import-karakeep
```

## Migration 0049 (time cost)

0049 adds `article_contents.media_seconds` (a video's length, recorded during preparation even when the captions are unusable) and the generated `word_count` (computed for every stored text while migrating), and adds the „Zeitaufwand“ item after the date to every stored row layout. Afterwards fill in the length of unread videos prepared before (YouTube player details only, one per second, no model calls; a rerun skips what is filled in):

```sh
docker compose run --rm --no-deps worker backfill-durations
```

## Migration 0050 (layered row layouts)

0050 turns the stored row layouts (`app_settings.list_layout`, `reader_views.layout`) into layers of groups. A group equal to what it would inherit is left out, every other group stays set, so every view looks as before; a view whose groups all match becomes null. Old clients still open in a browser show broken rows until they reload.

## Migration 0051 (score dots as their own row item)

All scores are now two row items: `scores` (badges with values) and `scoreDots` (coloured dots), each the same on every screen. Before, `scores` in the title's line was shown as dots on narrow screens. 0051 rewrites the mobile layers of `app_settings.list_layout` and `reader_views.layout` so every mobile row looks as before: `scores` in the title's line becomes `scoreDots`, and lines that would now resolve differently become own lines. Desktop layers are not changed. Old clients still open in a browser ignore `scoreDots` until they reload.

## Recovery after a stop or crash

Nothing queued is deleted. When a worker starts, before any claim loop, it recovers work that a stopped process left mid-flight:

- Inference tasks (category, tags, scores) left `running` are requeued only if they provably reserved no provider usage; otherwise they become `failed`/`interrupted` and need an explicit retry, which may cost again.
- Explicit and automatic preparations left `running` become `failed`/`interrupted`.
- Summary requests left `running` become `failed`/`interrupted`. Summaries still `queued` stay queued and run once the worker starts; they are not re-requested.

A background sweep (every 15 seconds) requeues tasks paused by concurrency, daily limits or provider 429 after backoff, and re-enqueues queued tasks whose job is missing. If local processing cannot start, the worker keeps imports and Karakeep running with processing `refused`; the log line names the reason, and the reader keeps serving.
