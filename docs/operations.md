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

FreshRSS is disabled by default. If explicitly enabled in an operator-maintained override, pass `FRESHRSS_ENABLED=true`, `FRESHRSS_BASE_URL`, `FRESHRSS_EMAIL`, and a protected read-only mounted secret file via `FRESHRSS_API_PASSWORD_FILE`; see [server/API](server-api.md). Protect Docker configuration and secret files. D1 **never sends FreshRSS read acknowledgements**, even when configured; pending intents remain visible. No provider credentials belong in the image, build context, documentation or logs.

## Synthetic local product test

The test-only fixture described in [README](../README.md#repeatable-synthetic-product-test) starts its own uniquely named disposable PostgreSQL 18 container and real PgBoss, injects fake AI in-process, and stops its own resources. It never accepts an external database URL. It uses real preparation and admission but does not wire automatic import, live providers, recovery or normal-serving category/tag workers. Queue provisioning remains an explicit migration operation. Local evidence is not authorization to activate production inference: target/rollback, provider/model/auth, article disclosure, usage limits and a separately approved canary remain open; see [verification](verification.md).

## Health and troubleshooting

The `worker` service has no HTTP port. Its Compose healthcheck queries `worker_heartbeats` and passes while the heartbeat is at most 60 seconds old. Run exactly one worker: a second `worker` process refuses to start (`Worker already running`). The reader reads worker state from `GET /api/v1/activity`.

`/api/v1/health/live` checks the process; `/api/v1/health/ready` checks DB connectivity and required schema/version, not provider availability or writable data mounts. The image healthcheck checks write access to `/data` and `/tmp`, then probes readiness locally with the configured Host. A 503 means DB/schema is unavailable or mismatched: verify configuration and migrate explicitly; no provider calls are made by the probe. When testing from the host or monitoring agent, send Host matching `APP_ORIGIN` (and route through the private boundary). Inspect health with `docker compose ps` and logs with `docker compose logs app`; restrict access to operational output. The application suppresses detailed startup and queue errors to avoid leaking credentials; inspect database-side diagnostics securely.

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

## Recovery after a stop or crash

No queued job is deleted. At startup, inference tasks left `running` are requeued when they never reserved provider usage, otherwise marked `failed`/`interrupted`; summary requests left open are marked failed (`interrupted` if they may have been sent). A background sweep requeues tasks paused by concurrency, daily limits or provider 429 after backoff and re-enqueues queued tasks whose job is missing. If local processing cannot start, the reader still serves with processing off; the log line names the reason.
