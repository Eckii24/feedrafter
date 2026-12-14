# Karakeep ablösen: Lesezeichen nativ (Plan)

Stand 2026-12-14. Ziel: schmale Watch-List. Videos und Artikel für später speichern, gelesen wird über den Original-Link. Keine Leseansicht, keine manuellen Listen, keine Markierungen, keine Bilder.

## Entscheidungen
- Lesezeichen und gelesen sind unabhängig. Speichern markiert nicht mehr als gelesen; „erledigt“ = gelesen setzen, das Lesezeichen bleibt.
- Lesezeichen entfernen heißt „war ein Versehen“: das Präferenzgewicht zählt nur für aktive Lesezeichen.
- Karakeep ist nur noch Spiegel (einseitig, nur Anlegen), in den Einstellungen an/aus. Zugangsdaten bleiben in Env.
- Manuell hinzugefügte URLs bekommen sofort ein Lesezeichen.
- Drei Textstufen: Rohtext (unverändert, Beleg), aufbereiteter Text (LLM, Markdown), Zusammenfassung.
- Aufbereitung läuft nur beim Setzen eines Lesezeichens (inkl. Extraktion, falls noch kein Text), nicht proaktiv sonst.
- Zusammenfassung nutzt den aufbereiteten Text; nur wenn der fehlt, den Rohtext.
- Standardansichten: „Ungelesen“ = ungelesen ohne Lesezeichen, „Später“ = ungelesen mit Lesezeichen.

## Schritte (je ein getesteter Commit)
1. **Lesezeichen-Kern**
   - Backend-Schalter `reading_list_backend` + `ReadingListBackend` entfernen; immer nativ.
   - `markReadOnSave` entfernen.
   - Einstellung `karakeep_mirror_enabled`; Lesezeichen setzen legt in derselben Transaktion den Karakeep-Auftrag an, wenn aktiv und konfiguriert. Endpunkte `/api/v1/karakeep` und `/articles/:id/karakeep` entfallen.
   - Migration: Artikel mit erfolgreichem Karakeep-Auftrag → Lesezeichen (`added_at` = Auftragsende).
   - Präferenzsignal `karakeep` → `bookmark` (Spalte, Typen, Einstellungs-UI), Quelle: aktive Lesezeichen.
2. **Karakeep-Bestand übernehmen** (einmalig, wiederholbar)
   - CLI-Befehl (wie `migrate`), liest nur **aktive (nicht archivierte)** Link-Bookmarks paginiert aus Karakeep (Stand: 24). Listen-Endpunkt vorher read-only gegen die Instanz verifizieren und in `docs/karakeep-client.md` dokumentieren.
   - Abgleich über kanonische URL mit bestehenden Artikeln: vorhanden → Lesezeichen setzen; sonst Artikel im manuellen Import-Kontext anlegen + Lesezeichen.
   - Zuordnungstabelle `karakeep_imports (karakeep_id, article_id)` macht Wiederholungen idempotent.
   - `added_at` = Karakeep-`createdAt`. Archivierte Karakeep-Bookmarks werden nicht übernommen.
   - Importe lösen keinen Karakeep-Spiegel aus.
   - Rohtext direkt aus Karakeep übernehmen, wenn Karakeep Text hat; sonst (z. B. Videos) eigene Extraktion.
   - Danach volle Pipeline wie bei jedem neuen Lesezeichen (Aufbereitung, Zusammenfassung, Scores).
3. **Filter + Smart-Listen**
   - Filterfeld `bookmark: '' | 'with' | 'without'` (Server heute nur „mit“); Sondermodus `nativeView` in `App.tsx` entfernen.
   - Migration der Ansichten (Ungelesen nur anpassen, wenn noch Originalfilter; „Später“ ergänzen).
   - Bedingungs-Editor ersetzt `ViewSettings`; neu serverseitig: Score-Schwelle, Zeitraum.
4. **Seitenleiste**
   - Ansichten als Seitenleiste (Desktop) bzw. Drawer (mobil), „＋ Hinzufügen“ oben, Zähler je Ansicht (Zähl-Endpunkt auf Basis der Gruppenzählung), Ansicht anlegen/bearbeiten direkt dort.
5. **Aufbereiteter Text**
   - Extraktion liefert zusätzlich deterministisches Markdown aus Readability-HTML als Modelleingabe.
   - Tabelle `article_formatted_contents` (article_id, content_revision, markdown, model, prompt_version, limitation, completed_at).
   - Aufgabe `format`: hängt von Extraktion ab, Budget-Admission, eigene Modellrolle, abschnittsweise (≤ 8.000 Zeichen je Aufruf), Treue-Prüfung (Längenverhältnis, Wortüberdeckung), Rückfall auf Rohtext. Auslöser: Lesezeichen gesetzt; neue Inhaltsrevision bei aktivem Lesezeichen.
   - Zusammenfassung: Eingabe aufbereiteter Text, sonst Rohtext.
   - UI: Reiter „Aufbereitet“ / „Rohtext“, Zusammenfassung getrennt.
6. **Volltextsuche**: Postgres-`tsvector` über Titel, Rohtext, aufbereiteten Text, Zusammenfassung; Filter `q` ersetzt Titelsuche, auch im Editor.
7. **Aufräumen**: Doku (`karakeep-client.md`, `api.md`, `operations.md`), E2E (`karakeep*.spec`, `reading-list.spec`, `bulk-actions.spec`).

8. **Zeilen-Layout konfigurierbar** (eigener Change am Ende)
   - Alle Infos (Titel, Quelle, Datum, Kategorie, Scores, Status-Marker …) und Aktionen (gelesen, Favorit, Mail, Lesezeichen, Zusammenfassung, Original, 👍/👎, Neuberechnungen …) frei platzierbar: Zeile 1/2/3 in Reihenfolge, Aktionen links/rechts vom Titel, im Menü (mit eigenen Trennern) oder ausgeblendet; getrennt für mobil und Desktop.
   - Zentraler Standard in den allgemeinen Einstellungen; jede Ansicht nutzt den Standard oder ein eigenes vollständiges Layout (startet als Kopie).

## Entscheidungen (2026-12-14, zweite Runde)
- Aufbereitung: eigene Modellrolle „Aufbereitung“, leer → Zusammenfassungsmodell.
- Zusammenfassung nach Aufbereitung: nur erzeugen, wenn noch keine existiert.
- Layout-Überschreibung pro Ansicht: ganz oder gar nicht.
- Mobile Seitenleiste: Drawer über Menü-Knopf.

## Offen
- nichts
