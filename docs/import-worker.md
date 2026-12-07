# Import worker

Imports run in the `worker` process: `npm run worker`, or the `worker` Compose service. Node 24.21.0 and PostgreSQL are required. Migrate first (`npm run db:migrate` also provisions the pg-boss queues), then start the worker with runtime credentials:

```sh
mise exec node@24.21.0 -- npm run build
DATABASE_URL=... APP_ORIGIN=... FRESHRSS_ENABLED=true FRESHRSS_BASE_URL=... FRESHRSS_EMAIL=... FRESHRSS_API_PASSWORD_FILE=/absolute/path/to/password mise exec node@24.21.0 -- npm run worker
```

`FRESHRSS_BASE_URL` ends in `/api/greader.php`; the password is the FreshRSS API password, read from a file or the environment, never from a literal in shell history. `serve` needs only `FRESHRSS_BASE_URL` and `FRESHRSS_EMAIL` to record import starts; the password is read by the worker only.

Runtime does not run migrations or create queues. The worker schedules a wake each minute; persisted settings control the elapsed interval (default four hours) and enablement. Startup coalesces overdue work into one import for the configured context. The worker refuses to start while another worker holds its lock, and it accepts SIGTERM/SIGINT for shutdown.

FreshRSS read marking is controlled by the `freshrss_mark_read` setting (default off; Einstellungen → Verarbeitung → „Übernommene Artikel in FreshRSS als gelesen markieren“), read once per run before the acknowledgement phase. Failed or switched-off acknowledgements stay pending with run counts and are retried on later runs; switching it on acknowledges that backlog on the next import. No live FreshRSS access is required by tests.

The worker is scoped to its configured context. `startImportWorkers` accepts a context-to-client factory for hosts supporting multiple contexts; historical contexts are not scheduled by the worker.
