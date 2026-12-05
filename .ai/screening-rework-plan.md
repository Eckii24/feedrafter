# Feedrafter: Screening-Umbau – Plan

Stand: 2026-12-05, Basis `a8815d9`. Nutzerentscheidungen: Web + Worker getrennt; Default-Tags additiv zu KI-Tags; Gelesen nur explizit + „Seite als gelesen“; keine Tastaturkürzel (später).

## Ziel

Hauptzweck ist **Screening**: 80–90 % der Zeit in der Liste. Scores sehen, sofort `gelesen` / `für Mail` setzen. Aufklappen (FreshRSS-artig, inline) nur für Detailarbeit. Verarbeitung blockiert die UI nie und ist sichtbar (Paperless-ngx-artig).

## Befund „Absturz“ beim Import (5.12. 18:31)

- Kein Server-Crash: Container ohne Restart, Import + Verarbeitung (11 Artikel) bis 18:42 durchgelaufen.
- Ursache (aus Code belegt, nicht live reproduziert): `src/server/http/app.ts` sendet pro geändertem Task ein SSE-Event; `src/web/App.tsx` ruft je Event `invalidate()` → ~11 Requests (Liste, Scores, Detail, Inhalt, Katalog, Summary, Processing …), ohne Abbruch, plus Reset auf Seite 1. 60 neue Tasks in einem Tick → ~600 Requests; Browser-Verbindungslimit + gemeinsamer pg-Pool (Default 10, Worker halten Verbindungen während Modellaufrufen) → Timeouts, UI wirkt tot.
- Außerdem laufen explizite Verarbeitung (`processArticles`/`retryPreparation`) und Summaries heute im Web-Prozess.

## Slices (seriell, je eigener Commit)

### A · Prozess-Split + Aktivität (Backend)

- `main.ts`: Befehle `serve` (nur HTTP/SSE, pg-boss nur zum Senden, keine `work`-Registrierung, keine Inferenz, keine Recovery der Inferenz) und `worker` (Import-Worker, Karakeep-Worker+Recovery, `startLocalProcessing` inkl. automatischer Aufbereitung, Sweeper, Summary-Ausführung, Heartbeat). `migrate` bleibt.
- Web nimmt Aufträge nur an (DB-Zeile + ggf. `boss.send`), führt nichts aus:
  - Explizite Verarbeitung/Retry der Aufbereitung: Task anlegen, Worker führt aus (analog automatischer Aufbereitung). API antwortet mit angenommenem Zustand statt Endergebnis; UI entsprechend.
  - Summary-Anforderung: Task `queued` anlegen; Worker pollt/claimt und führt aus. Bestehende Bestätigungs-/Retry-Semantik bleibt.
  - Score-/Pipeline-Retry, Neubewertung, Import-Start, Karakeep: weiterhin nur Enqueue.
- Exklusive Inferenz-Eigentümerschaft bleibt beim (einzigen) Worker-Prozess; Recovery-Annahmen dokumentieren. Kein zweiter Worker gleichzeitig (Advisory-Lock o. ä. beim Start).
- Heartbeat: Migration `worker_heartbeats(worker text pk, started_at, seen_at, processing text)`; Worker aktualisiert alle 10 s; online, wenn `seen_at > now() - 30 s`. `processing`: `enabled` | `disabled` | `refused`.
- `GET /api/v1/activity` (Vertrag):
  ```
  { worker: { state: 'online'|'offline'|'unknown', lastSeenAt: string|null, processing: 'enabled'|'disabled'|'refused'|null },
    import: null | Run (wie /pipeline/runs/:id, jüngster Lauf),
    counts: { running, queued, waiting, paused, failedRecent },
    items: [{ taskId, articleId, articleTitle, action: 'prepare'|'category'|'tags'|'scores'|'summary', scoreName: string|null,
              state, errorCode: string|null, startedAt: string|null, updatedAt: string }] }
  ```
  `items`: aktive Zustände zuerst (running, dann queued/retry_wait/waiting_dependency/paused_*/needs_input), danach `failed` der letzten 24 h; max. 50.
- SSE `/api/v1/events`: höchstens eine Nachricht pro Poll-Tick: `{ type: 'activity.changed', articleIds: string[] }` (max. 100 IDs, Import-Änderung ohne IDs). Alle Task-Aktionen einbeziehen (inkl. prepare, summary). Keine Nachricht pro Task mehr.
- Web-Pool: explizites `max` und `connectionTimeoutMillis`; Worker eigener Prozess/Pool.
- Compose (`compose.yaml`, `compose.local.yaml`, `compose.local.freshrss.yaml`, `compose.local.tailscale.yaml` falls nötig): Service `worker` aus demselben Image, `command: ["worker"]`, gleiche Härtung (read_only, cap_drop, tmpfs, no-new-privileges, init). Secrets/Inferenz-Env/Pi-Auth nur, wo nötig (Worker); FreshRSS-Passwort nur Worker, falls Web es nicht braucht. Healthcheck des Workers ohne HTTP (Image-Healthcheck überschreiben). `restart: unless-stopped` analog app.
- Doku: `docs/architecture.md` §1/§6 (Entscheidung: zwei Prozesse, ein Image, PostgreSQL als Queue), README Compose/Betrieb, `docs/api.md`/`docs/server-api.md` für neue/angepasste Routen.

### B · Quellen-Konfiguration + Listen-API (Backend)

- Migration (additiv): `sources.default_category_id uuid null → categories(id)`; Tabelle `source_default_tags(source_id → sources on delete cascade, tag_id → tags, pk(source_id, tag_id))`.
- `GET /api/v1/settings/sources` → `{ items: [{ id, title, articleCount, unreadCount, defaultCategory: {id,label,archivedAt}|null, defaultTags: [{id,label,archivedAt}], manualOffset }] }`.
- `PUT /api/v1/sources/:id/defaults` Body `{ categoryId: uuid|null, tagIds: uuid[] (max 20, eindeutig, nicht archiviert) }` → Item wie oben.
- Pipeline: Kategorie-Schritt nutzt nicht archivierte Default-Kategorie der Quelle ohne Classifier-Aufruf (Task-Result kennzeichnet Herkunft `source_default`); manuelle Nutzerzuordnung bleibt vorrangig. Default-Tags werden im Kategorie-Schritt idempotent angehängt (vor Scores, damit persönliche Relevanz sie sieht); KI-Tags ergänzen additiv; Tag-Fehler entfernt sie nicht. Kein Backfill bestehender Artikel.
- Liste: `GET /api/v1/articles` Items zusätzlich `category: {id,label}|null`.
- `POST /api/v1/articles/read-state` Body `{ ids: uuid[1..100], isRead: boolean }` → `{ updated: number }` (lokal, kein FreshRSS-Ack).
- Tests: Unit/Integration für Default-Kategorie (Classifier nicht aufgerufen), Default-Tags additiv + idempotent, User-Override vorrangig, Bulk-Read, Validierung.

### C1 · Reader-UI (Frontend)

- Tailwind v4 (bereits installiert) über `@tailwindcss/vite` aktivieren; Legacy-CSS ersetzen. Keine neuen Abhängigkeiten ohne Not. Durchgehend Deutsch.
- Header (sticky): Marke · Aktivitätsanzeige („2 aktiv · 12 wartend“ / „Leerlauf“ / rot „Worker offline“) · „Importieren“ · „Einstellungen“.
- Aktivitätspanel (Popover/Drawer): laufender/letzter Import mit Zählern; Tasks mit Artikeltitel, Schritt (Inhalt abrufen, Kategorie, Tags, Bewertung: <Name>, Zusammenfassung), Zustand, relative Zeit; jüngste Fehler.
- Toolbar: Status (Ungelesen/Alle/Gelesen), Quelle, Art, Sortierung (Datum, Titel, je aktivem Score), Richtung, Suche; Aktion „Seite als gelesen markieren“.
- Liste einspaltig, volle Breite. Zeile: Gelesen-Toggle, Quelle · Datum · Videohinweis, Titel (fett wenn ungelesen), Score-Badges (Name + Wert, farbig nach Wert, Zustand bei laufend/fehlend), Kategorie-Chip, Mail-Toggle, Original ↗. Auf 320/390 px zweizeilig, keine horizontale Überbreite, Touch-Ziele ≥ 44 px.
- Klick auf Zeile klappt inline auf (immer nur eine): Aktionsleiste (Original, Gelesen, Mail, Zusammenfassung anfordern) → Score-Details → Zusammenfassung → Kategorie (Auswahl) + Tags als Chips mit × und Eingabe mit Autovervollständigung (vorhandenen Tag hinzufügen oder neuen anlegen via `POST /api/v1/tags`) → Feedback (👍 Mehr davon / 👎 Weniger davon / Neutral; Ziele Quelle + Tags als vorausgewählte Chips) → Verarbeitung kompakt mit Retry → „Rohtext anzeigen“ (Toggle, Inhalt erst beim Öffnen laden) → „Weitere Aktionen“ (Neu bewerten, Karakeep).
- Datenfluss: Liste + Batch-Scores; Details lazy beim Aufklappen. SSE `activity.changed` → entprellt (~1 s) Aktivität neu laden; Scores der sichtbaren Seite in einem Batch neu laden, wenn betroffene IDs sichtbar; aufgeklapptes Element nur bei eigener ID aktualisieren. Nie Seite/Scroll zurücksetzen. Überholte Requests per `AbortController` abbrechen.
- E2E (`tests/e2e`): veraltete Specs ersetzen/anpassen; Kernpfade: Liste mit Scores, Toggle gelesen/Mail in Liste, Seite als gelesen, Aufklappen, Tag-Chip entfernen/hinzufügen/neu, Rohtext-Toggle, Aktivitätspanel inkl. Worker offline, 320/390 px ohne Überlauf, kein Request-Sturm bei vielen Events.

### C2 · Einstellungen-UI (Frontend)

- Eine Einstellungsseite mit Tabs: Quellen · Kategorien & Tags · Bewertungen · Zusammenfassung · Präferenzen.
- Quellen: je Quelle Name, Artikelanzahl, Default-Kategorie („KI entscheidet“ = leer), Default-Tags als Chips (× / hinzufügen / neu anlegen), Gewicht (manueller Offset), Fallback-Freigabe (bestehende Endpunkte). Speichern je Quelle mit klarer Rückmeldung.
- Übrige Tabs: bestehende Komponenten auf Tailwind/Deutsch umstellen, Funktion erhalten.
- E2E anpassen.

### R · Review

Unabhängiges Review (Spec-Treue, Korrektheit, Sicherheit/Trust-Boundaries, Migrationen) über `a8815d9..HEAD`; Befunde beheben.

## Grenzen

- Kein Zugriff auf den laufenden Compose-Stack, Live-DB, Volumes oder Live-Provider. Tests nur mit Fakes/Wegwerf-DB.
- Keine Datenlöschung, keine destruktiven Migrationen, kein FreshRSS-Lesestatus, kein Mailversand, keine automatische Zusammenfassung.
- Deploy auf den laufenden Stack erst nach Nutzerfreigabe.

## Checks je Slice

`npm run lint`, `npm run typecheck`, `npm run build`, `npm run test:unit`, betroffene `test:integration`/`tests/api`, bei UI `npm run test:e2e` (mise exec node@24.21.0 -- …).
