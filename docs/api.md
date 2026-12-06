# D1 API reference

The generated `GET /api/v1/openapi.json` is authoritative for implemented JSON schemas, required fields, bounds and responses. Routes below reflect `src/server/http/app.ts`; [server-api.md](server-api.md) covers configuration and deployment security. D1 has no application login: use only behind the private access boundary. Supply the Host matching `APP_ORIGIN`; browser Origin, when present, must match exactly. Mutations require JSON and reject cross-site requests. Errors use `{ "error": { "code", "message", "requestId" } }`; errors are deliberately redacted.

| Method and path | D1 behavior |
| --- | --- |
| GET `/api/v1/health/live` | Process liveness. |
| GET `/api/v1/health/ready` | DB and schema readiness; 503 if unavailable or incompatible. Not a provider check. |
| GET `/api/v1/openapi.json` | Generated OpenAPI. |
| GET `/api/v1/articles` | Each item includes `category` `{id,label}` or null. Filter and globally sort before pagination. `read=unread|read|all`, `sort=date|title`, `direction=asc|desc`, `limit=1..100`, optional `source` UUID, `kind=article|video`, `title`, opaque `cursor`. Defaults: unread, date descending, 50. Returns `{items,nextCursor}`. |
| GET `/api/v1/articles/:id` | Article by application UUID, 404 if absent. `preparation` is `unavailable` in D1. |
| PATCH `/api/v1/articles/:id` | JSON `{ "isRead": true }` or false; returns persisted article, 404 if absent. This changes application read state, not FreshRSS. |
| POST `/api/v1/pipeline/runs` | JSON `{}` starts an import or returns the active run; 202 `{runId,state,reused}`. 503 if import is unavailable. Asynchronous: poll the run or reload after an event. |
| GET `/api/v1/pipeline/runs/:id` | Run phase/status and fetched, confirmed, pending counts; 404 if absent. Pending FreshRSS acknowledgements remain unsent in D1. |
| GET `/api/v1/settings/import` | Import enabled, interval in seconds, next scheduled time. |
| PATCH `/api/v1/settings/import` | JSON with `importEnabled` and/or integer `importIntervalSeconds` (60..2147483647). |
| GET `/api/v1/sources` | Source IDs and readable titles for the reader's filter and labels. |
| GET `/api/v1/settings/sources` | Per source: `articleCount`, `unreadCount`, `manualOffset`, `defaultCategory` `{id,label,archivedAt}` or null, `defaultTags` `[{id,label,archivedAt}]`. |
| PUT `/api/v1/sources/:id/defaults` | JSON `{ "categoryId": UUID or null, "tagIds": [UUID…] }` (max 20, distinct, non-archived tags; category non-archived and not the fallback “Nicht zugeordnet”, or null). Replaces both defaults; returns the source item as above; 404 unknown source, 400 invalid category (including the fallback) or tags. Applies to articles categorized afterwards only; no backfill. |
| POST `/api/v1/articles/read-state` | JSON `{ "ids": [UUID…] (1–100), "isRead": boolean }` sets local read state; returns `{ "updated": n }` (articles whose state changed). No FreshRSS acknowledgement, no per-article event. |
| POST `/api/v1/articles/:id/summary` | Explicit summary request (queued; the worker executes it), JSON `{}` or `{ "confirmRetry": true }`. 202 `{kind: started|already_running, taskId}`; 409 `{kind: content_missing}` or `{kind: confirmation_required, taskId}` when the previous attempt may already have reached the provider; 503 without local processing. Sends stored text to the configured generator; never runs on import. |
| GET `/api/v1/articles/:id/summary` | Saved summary (`current`, `limited`, `outdated`, or `missing`) with `model` and the latest `request` `{taskId,state,errorCode,updatedAt}` or null. |
| GET/PUT `/api/v1/settings/summary` | Base prompt for explicit summaries: `{prompt, defaultPrompt}`; PUT `{prompt}` (1–8000 characters). |
| POST `/api/v1/articles/:id/reevaluations` | Score-only reevaluation; 503 without local processing. |
| GET `/api/v1/activity` | Worker state `{state: online|offline|unknown, lastSeenAt, processing: enabled|disabled|refused|null}` (online: heartbeat within 30 seconds), latest import run (same shape as the run endpoint, or null), `counts` `{running, queued, waiting (retry_wait, waiting_dependency), paused (paused_budget, paused_auth, needs_input), failedRecent (failed, last 24 hours)}`, and up to 50 `items`: running first, then other active tasks, then failures of the last 24 hours. Items contain `taskId`, `articleId`, `articleTitle`, `action` (`prepare`, `category`, `tags`, `scores`, `summary`), `scoreName`, `state`, `errorCode`, `startedAt`, `updatedAt`. Karakeep tasks are excluded. |
| GET `/api/v1/events` | SSE. `activity.changed` with `articleIds` (at most 100; empty for import-only changes), sent at most once per 2-second poll tick, and only while at least one client is connected; the first client after an idle period starts from a fresh baseline. `article.changed` with `entityId` refreshes that one article (row, scores, open detail) and never reloads the list; `catalog.changed` and `settings.changed` are unscoped. 15-second heartbeats. Advisory and not a durable event log; stream cap 100. On reconnect reload authoritative state; no replay guarantee. |

Example pagination: request `/api/v1/articles?read=all&sort=date&direction=desc&limit=25`; if `nextCursor` is non-null, URL-encode it and request the same query plus `cursor=<encoded-value>`. Cursors bind the query and are not snapshots; restart at page one after changes. Never construct a cursor manually.

D1 has no mail, chat, score or enrichment endpoints; mail acknowledgements and chat reconnection examples belong to later deliveries and are not implied by this API. FreshRSS read acknowledgement is hard-disabled pending the separate compatibility gates.
