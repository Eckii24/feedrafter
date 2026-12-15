# Feedrafter

D1 is a private, same-origin reader for durably imported FreshRSS metadata. Node serves the reader and API (`serve`); a separate `worker` process runs all background work; production Compose uses external PostgreSQL. No application login exists. **Never expose this service publicly:** a private VPN/network, HTTPS termination and access controls are operator prerequisites.

See [operations](docs/operations.md) for setup, migrations, security, health, backup and restore; [API reference](docs/api.md) and [server configuration](docs/server-api.md) for D1 behavior; and [verification](docs/verification.md) for actual evidence and outstanding gates. FreshRSS read marking is off by default and switched on in Einstellungen → Verarbeitung → „Übernommene Artikel in FreshRSS als gelesen markieren“; no live provider is required for normal tests.

## Local Docker Compose

Requires Docker Compose, a running Docker daemon and OpenSSL. From the repository root, create a private local configuration with a unique URL-safe database password, then build, start PostgreSQL, explicitly migrate and start the app:

```sh
if [ ! -e .env.local ]; then
  umask 077
  cp .env.local.example .env.local
  printf '\nLOCAL_DB_PASSWORD=%s\n' "$(openssl rand -hex 24)" >> .env.local
  chmod 600 .env.local
fi
docker compose --env-file .env.local -f compose.local.yaml build
docker compose --env-file .env.local -f compose.local.yaml up -d --wait postgres
docker compose --env-file .env.local -f compose.local.yaml run --rm --no-deps app migrate
docker compose --env-file .env.local -f compose.local.yaml up -d --wait app worker
```

Two services run from one image: `app` serves the reader and API and only records requests; `worker` runs imports, Karakeep, local inference, explicit preparation and summaries. Start both. `worker` has no HTTP port; its healthcheck reads its heartbeat in PostgreSQL. Open <http://127.0.0.1:3000/>; readiness is at <http://127.0.0.1:3000/api/v1/health/ready>. Set `LOCAL_APP_PORT` in `.env.local` before startup if port 3000 is occupied, and use that port in the browser. Only loopback is published; PostgreSQL has no host port. Do not proxy or expose the app publicly: it has no login. Docker administrators can read container environment variables, volumes and credentials; keep `.env.local` private and do not publish `docker compose config` output.

Stop and remove containers and the network, **without deleting data**, with:

```sh
docker compose --env-file .env.local -f compose.local.yaml down
```

The default Compose project is `feedrafter-local`, separate from the deployment Compose project. The named `db` and `data` volumes persist across shutdowns. Keep `.env.local`: changing the password there does not change an existing PostgreSQL volume's password. Back up both volumes together while all writers are stopped, and back up before upgrades; see [operations](docs/operations.md#backup-and-restore) for the matched-backup principles. Before migrating an existing installation, stop the app, take a matched backup, rebuild and run the explicit migration above; do not run concurrent migrations. `serve` never migrates. Do not use `down --volumes` unless deliberately deleting all local data.

FreshRSS is disabled by default. To supply your own configuration, create an **untracked, private** `compose.local.freshrss.yaml` override containing the following (replace no values in the YAML):

```yaml
services:
  app:
    environment:
      FRESHRSS_ENABLED: "true"
      FRESHRSS_BASE_URL: ${FRESHRSS_BASE_URL:?Set FreshRSS URL}
      FRESHRSS_EMAIL: ${FRESHRSS_EMAIL:?Set FreshRSS account}
      FRESHRSS_API_PASSWORD_FILE: /run/secrets/freshrss-password
    volumes:
      - type: bind
        source: ${FRESHRSS_PASSWORD_PATH:?Set absolute password file path}
        target: /run/secrets/freshrss-password
        read_only: true
        bind:
          create_host_path: false
```

Add `FRESHRSS_BASE_URL`, `FRESHRSS_EMAIL` and absolute `FRESHRSS_PASSWORD_PATH` values to `.env.local`; the existing password file must be readable by container UID 1000 and protected from other users. Use HTTPS for remote FreshRSS. Container `localhost` is not the host. Start with the extra override after migration:

```sh
docker compose --env-file .env.local -f compose.local.yaml -f compose.local.freshrss.yaml up -d --wait app worker
```

Enabling FreshRSS can immediately scan the entire unread backlog. Read marking in FreshRSS stays off until switched on in the settings. To disable scheduled imports before enabling FreshRSS, run the PATCH command in [the manual-scan instructions](#optional-connect-freshrss-for-metadata-import) against the already-running local Compose app, then stop it with `docker compose --env-file .env.local -f compose.local.yaml stop app worker` before starting with the override. Do not use a real account for tests.

The bookmark action adds articles to the reading list in Feedrafter. The sidebar (on phones a drawer: swipe in from the left edge or use the lists button) lists the saved views with their counts and opens the filter panel (Filter), the view editor (✎) and new views (＋ Neu); above the list stay only the unread/read toggle and the search: **Ungelesen** shows unread articles without a bookmark, **Später** the unread bookmarked ones. The filter panel edits a view's conditions (status, bookmark, kind, sources, tags, categories, summary, feedback, minimum score, time window); the search box searches title, summary and text. **Einstellungen → Allgemein → Listenansicht** decides what a row shows and where (separately for phone and desktop): information in up to three lines, actions left or right of them, in the menu or hidden; a view can have its own layout (filter panel → Zeilenaufbau). Saving and removing leave read status and favourites alone, so a watched video can be marked read and stays bookmarked. **Einstellungen → Allgemein → Leseliste → Lesezeichen zusätzlich in Karakeep speichern** also creates each new bookmark in Karakeep (one-way; removing deletes nothing there).

Use **＋ Hinzufügen** at the top of the sidebar to save a public HTTP(S) URL; it is bookmarked right away. Bookmarked articles get their text formatted as Markdown (Text → Aufbereitet); the raw text stays available. Manually added links also appear in the reader under **Manuell hinzugefügt**. The worker fetches and prepares them; sorting into categories, tagging, scoring, and automatic summaries depend on the configured models and budgets. With the Karakeep mirror on, the link is also sent to that service.

Karakeep is disabled unless configured. To use the mirror, create an **untracked, private** `compose.local.karakeep.yaml` override:

```yaml
services:
  app:
    environment:
      KARAKEEP_ENABLED: "true"
  worker:
    environment:
      KARAKEEP_ENABLED: "true"
      KARAKEEP_BASE_URL: ${KARAKEEP_BASE_URL:?Set Karakeep URL}
      KARAKEEP_TOKEN_FILE: /run/secrets/karakeep-token
    volumes:
      - type: bind
        source: ${KARAKEEP_TOKEN_PATH:?Set absolute token file path}
        target: /run/secrets/karakeep-token
        read_only: true
        bind:
          create_host_path: false
```

Add `KARAKEEP_BASE_URL` (origin only, no path) and an absolute `KARAKEEP_TOKEN_PATH` to `.env.local`; the token file follows the same ownership rules as the FreshRSS password file. Add `-f compose.local.karakeep.yaml` to the `up` command. Only the worker holds the token; see [Karakeep client](docs/karakeep-client.md).

YouTube articles open with an embedded player from `www.youtube-nocookie.com`. The page CSP allows exactly that origin in `frame-src`; the player frame sends only the app origin as referrer because YouTube rejects embeds without one.

Normal serving does not enable inference. For the optional local-only activation and its safety prerequisites, see [local processing](#local-processing-opt-in). Never bake credentials into the image or commit them.

## Local development

Use Node 24.21.0 via mise. Preserve `.npmrc` policy (`min-release-age=3`, `ignore-scripts=true`).

### Run the local server

Requires Docker Compose and a running Docker daemon. The database below is disposable and only for local experiments; do not use real data. From the repository root:

```sh
mise exec node@24.21.0 -- npm ci
docker compose -f compose.test.yaml up -d --wait
export DATABASE_URL=postgresql://postgres:disposable-test-only@127.0.0.1:55432/feedrafter_test
export APP_ORIGIN=http://127.0.0.1:3000
mise exec node@24.21.0 -- npm run build
mise exec node@24.21.0 -- npm run db:migrate
mise exec node@24.21.0 -- npm start    # web: HTTP and request recording
mise exec node@24.21.0 -- npm run worker # second terminal: imports, processing, summaries
```

Open <http://127.0.0.1:3000/>. Health endpoints: <http://127.0.0.1:3000/api/v1/health/live> and <http://127.0.0.1:3000/api/v1/health/ready>. The server defaults to loopback port 3000. Stop it with Ctrl+C, then stop and remove the disposable database:

```sh
docker compose -f compose.test.yaml down
```

The database uses temporary storage; stopping it deletes its data. Normal serve registers no inference workers and activates no inference provider. A separate test-only fixture exercises synthetic preparation → category → tags → original scores through real PostgreSQL/PgBoss and fake AI, then reads persisted results in the built browser. It is not automatic import, recovery, live inference, or a production activation.

### Optional: connect FreshRSS for metadata import

This connects the existing reader/importer only, **not** Pi or automatic article preparation. Use a private FreshRSS instance with its Google Reader API enabled and an API password. The importer scans unread entries and can process an entire unread backlog; there is no per-run item limit. FreshRSS read marking is off by default. Use HTTPS for a remote instance; HTTP credentials are sent in clear text. Do not point a disposable test database at real data unless you accept importing that metadata and scanning the backlog.

Import scheduling defaults to enabled and enabling FreshRSS can start a scan immediately. To request a manual scan instead, start the server without FreshRSS as above, then run in another terminal:

```sh
curl -fsS -X PATCH http://127.0.0.1:3000/api/v1/settings/import \
  -H 'Content-Type: application/json' -d '{"importEnabled":false}'
```

Stop the server. In the same terminal used to start it, configure your own URL and account and point to an existing absolute-path file containing only the API password (restrict it to your user, e.g. `chmod 600 /absolute/path/to/freshrss-api-password`). Do not commit the file. Environment variables are not automatically loaded from `.env` by the Node server.

```sh
export FRESHRSS_ENABLED=true
export FRESHRSS_BASE_URL='https://YOUR-FRESHRSS/api/greader.php'
export FRESHRSS_EMAIL='YOUR-ACCOUNT'
export FRESHRSS_API_PASSWORD_FILE='/absolute/path/to/freshrss-api-password'
mise exec node@24.21.0 -- npm start     # web: HTTP and request recording only
mise exec node@24.21.0 -- npm run worker # second terminal, same variables: imports and processing
```

With the server running, request one scan and poll the returned `runId`:

```sh
curl -fsS -X POST http://127.0.0.1:3000/api/v1/pipeline/runs \
  -H 'Content-Type: application/json' -d '{}'
curl -fsS http://127.0.0.1:3000/api/v1/pipeline/runs/YOUR-RUN-ID
```

Imported metadata appears in the reader. The disabled scheduling setting persists in the database; manual runs still work. Do not use these example credentials or URLs literally. The local test database is deleted when stopped.

### Explicit category/tag pipeline recovery

With local processing enabled, inspect `GET /api/v1/articles/ARTICLE-UUID/processing` for the exact latest terminal failed category or tags task ID. A deliberate retry can dispatch new provider requests and consume budget, including category inference even when tags failed. It never retries automatically:

```sh
curl -fsS -X POST http://127.0.0.1:3000/api/v1/articles/ARTICLE-UUID/pipeline/retry \
  -H 'Content-Type: application/json' -d '{"failedTaskId":"FAILED-TASK-UUID"}'
```

The HTTP 202 response is `{ "kind": "admitted", "categoryTaskId": "...", "tagsTaskId": "...", "scoreTaskIds": ["..."] }` or `{ "kind": "not_eligible" | "needs_input" | "not_found" }`. HTTP 503 means local processing is unavailable; malformed requests receive 400. Admission requires an intact, latest failed chain, a current valid preparation receipt and only unactivated, jobless waiting descendants. Repeats, stale IDs, concurrent admissions and ambiguous or already-dispatched descendants are refused. The new generation starts with category, then tags, then currently active scores; old unactivated descendants become superseded, while failure records, usage and dispatched queue jobs remain untouched. Queue/startup preflight and provider usage limits remain in force. An admitted response is not proof the tasks succeeded: inspect processing history.

### Local processing opt-in

**Local experiment only, not a production safety boundary.** Use a dedicated processing database; run exactly one worker (the `worker` service, or one `npm run worker`) and no external database writers for its entire lifetime. The operator must enforce this exclusive ownership. Workers consume shared queues, not just requested IDs. Startup requires the category, tags and score queues to be provisioned. Pending jobs no longer block startup: every claim is fenced by the persisted task state, so a stale or duplicate job does nothing. A task left `running` by a stopped process is requeued only if it never reserved provider usage; otherwise it fails as `interrupted` and needs an explicit retry (which may cost again). Nothing is deleted. If local processing cannot start (missing auth, roles or queues), the app logs why and **the reader stays available** with processing switched off.

The opt-in uses TypeSafe `typesafe/jev-latest` for quality, category and scores, and Codex `openai-codex/gpt-6-luna` for tags, the long-text score path and (on request) summaries. Request sizing is an estimate on UTF-8 JSON bytes assuming at least ~3 bytes per token, not a tokenizer: quality/category requests up to 64,000 bytes (longer text is sampled from beginning, middle and end), score requests up to 90,000 bytes, tags 20,000 bytes (sampled), long-text scores and summaries up to 600,000 bytes. Context sizes come from Pi's model registry (jev-latest 64k, gpt-6-luna 272k tokens) and are **not verified against your account**. The provider's own refusal is the routing signal when the estimate is wrong.

**Found text is kept.** Extracted text or a transcript is stored even when the quality check is unsure (`uncertain`) or unavailable (`unassessed`); it is processed like `usable` text but never shown as verified complete. Only an explicit "unusable" verdict, access walls and retrieval errors fail. While the quality provider fails, automatic import still probes only one new article per five minutes.

**Scores.** A score request that fits goes to JEV with the complete text and the score's five descriptive levels. When it does not fit — by the estimate or because JEV refuses it as too long — one direct Luna call rates the complete text against the same prompt, levels and weights (no truncation, no per-score evidence chain). If Luna cannot take it either, the task needs input (`context_too_large`) and the text stays stored. Each score records the model that produced it; Luna results are a different model's judgement, not a calibrated equivalent, and neither is an independent fact check. The quality of the Luna path has not been compared against JEV on labelled examples yet.

**Tags.** A terminal tags failure (failed, needs input, auth) no longer blocks scores: they are released on the category result, and personal relevance then uses only previously stored tags (shown as "Ohne neue Schlagwörter berechnet"). A tags budget pause holds the scores until tags resume.

**Limits and waiting.** The limits are edited in Einstellungen → Verarbeitung (`budget_settings`) and apply to the next request, without a restart. JEV (classifier bucket) has **no daily request cap**; its concurrency is editable. `LOCAL_CLASSIFIER_DAILY` is ignored with a warning, and migration 0012 clears only the seeded database default (2000). The automatic bucket (Luna: tags, long-text scores, automatic summaries) and the interactive bucket (manual summaries) have a daily limit (or unlimited) and a concurrency. `LOCAL_CLASSIFIER_CONCURRENCY`, `LOCAL_AUTOMATIC_DAILY` and `LOCAL_AUTOMATIC_CONCURRENCY` are **optional** emergency ceilings: leave them out to let the settings decide, or set them to cap the settings from above (the stricter value applies; the tab shows them as “Server-Obergrenze”). A ceiling is read when the worker starts, so changing one needs a restart; set the same values for `app` and `worker` so the tab shows what the worker enforces (`compose.local.yaml` does). A concurrency limit, a daily limit or a provider HTTP 429 pauses the task; a sweep every 15 seconds resumes it after a bounded backoff (30 s doubling to 15 min; 429 from 1 min; daily limits after the next UTC midnight, so raising a daily limit does not wake tasks already paused for it before then). Auth failures, provider errors and uncertain sends are never retried automatically. Pi's Codex builder does **not** enforce an output-token cap. Subscription usage and cost are unknown; usage counts are recorded but are not cost limits.

For Compose, start with the empty dedicated `feedrafter-local` database, migrate and run the app disabled using the commands above. Keep it private and do not start a second app or writer. Copy your own Pi Codex OAuth `auth.json` and TypeSafe API key from private local files into the app-owned volume (never commit them or include them in shell arguments):

```sh
docker compose --env-file .env.local -f compose.local.yaml exec -T worker sh -c 'umask 077; mkdir -p /data/pi-auth; chmod 700 /data/pi-auth; cat > /data/pi-auth/auth.json' < /absolute/path/to/your/pi-auth.json
docker compose --env-file .env.local -f compose.local.yaml exec -T worker sh -c 'umask 077; cat > /data/pi-auth/typesafe-key' < /absolute/path/to/your/typesafe-key
```

The directory and `auth.json` must be owned by the app user, private and writable, including the parent for OAuth rotation; the key file must be owner-only. `/data` persists secrets: protect and back up the volume accordingly. Custom `models.json` and Pi credential commands are not loaded. The OAuth file must already contain valid Codex credentials; refresh may write rotated credentials. No credentials or providers are supplied by this project.

Stop the app, then set the model roles in the dedicated database and explicitly acknowledge the risks in `.env.local` (see `.env.local.example`; remove the `#` of the three acknowledgements). The request limits are not required there: they are set in Einstellungen → Verarbeitung, and the optional `LOCAL_*` ceilings only cap them from above:

```sh
docker compose --env-file .env.local -f compose.local.yaml stop app worker
docker compose --env-file .env.local -f compose.local.yaml exec -T postgres psql -v ON_ERROR_STOP=1 -U feedrafter -d feedrafter -c "update model_roles set provider='typesafe', model='jev-latest', fallback_provider=null, fallback_model=null where role in ('quality','category','scores'); update model_roles set provider='openai-codex', model='gpt-6-luna', fallback_provider=null, fallback_model=null where role in ('tags','context_reduction');"
docker compose --env-file .env.local -f compose.local.yaml up -d --force-recreate --wait app worker
```

No inference starts merely by enabling the app. With local processing opted in, newly inserted FreshRSS articles with URLs get durable preparation tasks and are processed automatically; existing imported backlog is not automatically selected. The processing fetches public web content and sends it to the configured providers, subject to the classifier, automatic and interactive limits above. Repeated imports do not retry existing tasks. Explicitly select an eligible, first-time backlog article by replacing `ARTICLE-UUID` with its imported ID:

```sh
curl -fsS -X POST http://127.0.0.1:3000/api/v1/articles/ARTICLE-UUID/processing \
  -H 'Content-Type: application/json' -d '{}'
```

Disabled mode returns 503. Enabled mode returns `202 {"kind":"queued","prepareTaskId":"UUID"}`: the request is only recorded, and the worker fetches the public web content and runs the provider calls; poll `GET /api/v1/articles/ARTICLE-UUID/processing`. The processing that follows fetches public web content, sends it to the providers and admits category → tags → active scores. Review privacy and provider terms before use. Existing content or any prior prepare/category/tag/score task makes the article ineligible. Score-only reevaluation (`POST /api/v1/articles/ARTICLE-UUID/reevaluations`) is available while local processing runs. Supported content: public HTML pages, YouTube captions and the existing Spotify-for-Creators podcast transcript path; a missing transcript is reported with a next step. YouTube links are stored as kind `video` (migration 0011 corrected existing ones; see operations). The public web adapter rejects private addresses but cannot establish publisher permission or content correctness.

### Summaries

A summary is created when you press "Zusammenfassung anfordern" (`POST /api/v1/articles/ARTICLE-UUID/summary`) or when a score definition with "Automatisch zusammenfassen" (`autoSummaryMinScore`) publishes a new result at or above its threshold for an article that has no summary yet; import itself never summarizes. Both paths record the same kind of queued request for the same worker and confirmation rule, and an automatic request never confirms a retry after a possibly dispatched attempt. A manual request runs in the interactive budget bucket; an automatic one is marked `origin: automatic` on its task and runs in the automatic bucket (`LOCAL_AUTOMATIC_DAILY`, `LOCAL_AUTOMATIC_CONCURRENCY`, `budget_settings`), so it ends like other automatic work when that budget is used up. A budget pause ends the attempt as failed with the reason (`daily_limit`, …); a later score result or a manual request starts a new attempt without confirmation. Pressing the button while an automatic request is still queued makes it interactive. Existing scores are not summarized when a threshold is set or changed. The editable base prompt lives in Einstellungen → Zusammenfassung (`GET/PUT /api/v1/settings/summary`) and is stored in the database. The request sends the stored article text to `openai-codex/gpt-6-luna` (interactive budget bucket for manual requests), unless the `summary` model role is mapped to a different model, in which case summaries stay unavailable. The result is saved with the content revision, base prompt and model; after a content change it is shown as outdated, not discarded. Codex ignores output-token limits, so an answer longer than 16 KiB is rejected rather than truncated. If a request may already have reached the provider (`dispatch_uncertain`, `interrupted`), a new one requires explicit confirmation because it can cost again. Summaries are never mailed automatically.

### Repeatable synthetic product test

Requires the cached `postgres:18` image, local Docker socket access, locked dependencies and a compatible cached Chromium. The fixture creates and deletes its own uniquely named loopback PostgreSQL container; it does not accept `DATABASE_URL` or use the manual database above. It explicitly registers fake-backed workers in the test process, prepares synthetic in-memory HTML and calls the real admission adapter; there is no fake-AI API or serve switch.

```sh
mise exec node@24.21.0 -- npm run build
mise exec node@24.21.0 -- npm run test:e2e -- tests/e2e/enrichment.spec.ts
mise exec node@24.21.0 -- ./node_modules/.bin/vitest run tests/integration/explicit-article-processing.test.ts tests/integration/article-processing-api.test.ts tests/integration/freshrss-product-chain.test.ts
```

The browser test uses the real Fastify API and persistence, reloads saved category/tags/scores, and exercises score-only reevaluation including failure preservation. The import-chain test uses a locally intercepted FreshRSS protocol fixture and real import jobs, then invokes the explicit single-article HTTP endpoint with an injected processor before starting fake-AI workers. Additional synthetic integration tests exercise opt-in automatic import and the local application wiring; they do not prove provider behavior. The fixture ends with the test; it is not a persistent interactive demo. See [verification](docs/verification.md) for tested browser path and remaining gates.

### Local checks and tests

```sh
mise exec node@24.21.0 -- npm run lint
mise exec node@24.21.0 -- npm run typecheck
mise exec node@24.21.0 -- npm run build
mise exec node@24.21.0 -- npm run test:unit
docker pull postgres:18
mise exec node@24.21.0 -- npm run test:integration
mise exec node@24.21.0 -- npm run test:e2e
docker build -t feedrafter:local .
bash tests/container/operations.sh feedrafter:local
bash tests/container/local-compose.sh
```

Unit and integration tests do not contact a live inference provider. Integration and real-server browser tests create their own disposable PostgreSQL 18 containers on loopback; they do not use the manual `DATABASE_URL`. Unit tests do not all require PostgreSQL. Playwright requires cached compatible Chromium: install it with `mise exec node@24.21.0 -- npm exec -- playwright install chromium`, or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to an existing compatible browser. The container regression uses its own isolated Docker network and database, tests explicit migration, restart and database restore, then deletes them. Normal tests do not contact live providers.
