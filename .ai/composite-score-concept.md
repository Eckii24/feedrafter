# Konzept: Gesamtwert aus allen Bewertungen

Stand 2026-12-15. Entwurf zum Durchsprechen. Die Entscheidungen sind als **E1 … E9** markiert. Meine Empfehlung steht jeweils zuerst.

## Ausgangslage

- Jede Bewertung (Score-Definition) liefert pro Artikel einen Wert 0–100 (`article_scores`).
- Live gibt es vier Bewertungen:
  - Persönliche Relevanz: Ø 66, automatische Zusammenfassung ab 80
  - Facts: Ø 45
  - Signal: Ø 67
  - Hype: Ø 28, „niedriger ist besser“, heute nur als `invert_colors` für die Farbe
- Pro Bewertung kann man heute:
  - sortieren
  - filtern (Mindestwert)
  - gruppieren (Farbbänder)
  - eine automatische Zusammenfassung ab einem Schwellwert anfordern
  - Chips in der Zeile anzeigen
- Es fehlt eine Zahl, die alles zusammenfasst, und eine Richtung, die nicht nur die Farbe betrifft.

## Ziel

Ein **Gesamtwert 0–100** pro Artikel. Er gewichtet alle aktiven Bewertungen, dreht umgekehrte Bewertungen um und lässt sich überall nutzen, wo heute eine Einzelbewertung geht: Sortieren, Filtern, Gruppieren, automatische Zusammenfassung, Chip, gespeicherte Listen, API.

## E1 – Formel

| Option | Formel | Für | Gegen |
|---|---|---|---|
| **A. Gewichteter Mittelwert** (empfohlen) | Σ(wᵢ·vᵢ′) / Σwᵢ, vᵢ′ = vᵢ oder 100 − vᵢ | einfach, nachvollziehbar, erklärbar pro Bestandteil | ein sehr schlechter Einzelwert wird „weggemittelt“ |
| B. Mittelwert + K.-o.-Grenze | wie A, aber Deckel (z. B. Hype > 80 → Gesamt höchstens 40) | fängt Ausreißer ab | eine Einstellung mehr pro Bewertung, schwerer zu erklären |
| C. Gewichtetes geometrisches Mittel | Π(vᵢ′^wᵢ)^(1/Σwᵢ) | ein schwacher Wert zieht stark runter | eine 0 macht alles 0, wirkt unintuitiv |

## E2 – Richtung (umgekehrte Bewertungen)

- **A. Ein Schalter „Niedriger ist besser“** (empfohlen): Er ersetzt `invert_colors` und wirkt auf Farbe *und* Gesamtwert (100 − v). Das ist eine Wahrheit statt zwei.
- B. Zwei getrennte Schalter (Farbe / Gesamtwert): flexibler, aber schwer zu erklären.

## E3 – Gewicht

- **Pro Bewertung, Standard 1, Bereich 0–5 in Schritten von 0,5** (empfohlen). 0 heißt: zählt nicht zum Gesamtwert, bleibt aber als Einzelwert sichtbar.
- Alternative: Prozent-Anteile, die zusammen 100 % ergeben müssen. Das ist umständlicher beim Hinzufügen einer Bewertung.

## E4 – Fehlende Einzelwerte (noch nicht berechnet / fehlgeschlagen)

| Option | Verhalten |
|---|---|
| **A. Über vorhandene Werte mitteln, als „vorläufig“ kennzeichnen** (empfohlen) | Gesamtwert sofort sichtbar; Chip gestrichelt oder mit „~“, bis alle gewichteten Werte da sind |
| B. Erst wenn alle da sind | kein Wert, solange einer fehlt; ein dauerhaft fehlgeschlagener Score blockiert ihn |
| C. Fehlende Werte als 50 zählen | immer ein Wert, aber verzerrt |

Mit A gilt zusätzlich: Ohne einen einzigen gewichteten Wert gibt es keinen Gesamtwert.

## E5 – Umsetzung / Speicherung

- **A. Als besondere Bewertung („Gesamtwert“, Art `composite`, ohne Prompt), deren Werte in `article_scores` mitgeschrieben werden** (empfohlen).
  - Alle bestehenden Funktionen gelten ohne Umbau: Sortierung mit Cursor-Paging, Filter, Gruppen, Farben, Chips, Schwellwert für die automatische Zusammenfassung, gespeicherte Listen und API.
  - Neu berechnet wird (a) für einen Artikel, sobald eine Einzelbewertung gespeichert wird, und (b) für alle Artikel in *einer* SQL-Anweisung, wenn sich Gewichte oder Richtungen ändern. Das ist billig.
- B. Nur beim Lesen berechnen (SQL-Ausdruck). Das ist immer aktuell, aber jede Stelle, die heute eine `scoreId` nimmt, braucht einen Sonderfall, und die Schwellwert-Auslösung hätte keinen Zeitpunkt.

## E6 – Automatische Zusammenfassung

- **A. Schwellwert am Gesamtwert, zusätzlich zu den Einzel-Schwellwerten (ODER)** (empfohlen). Er wird erst ausgelöst, wenn der Wert nicht mehr vorläufig ist, also alle gewichteten Bewertungen dieser Textversion da oder endgültig fehlgeschlagen sind. So fordert kein halber Wert Budget an.
- B. Nur noch Gesamtwert; die Einzel-Schwellwerte entfallen.
- C. Auch auf vorläufigen Werten auslösen (schneller, aber teurer und ungenauer).
- Frage dazu: Soll eine Änderung der Gewichte nachträglich Zusammenfassungen für Artikel auslösen, die jetzt über die Schwelle rutschen? Meine Empfehlung: **nein**, nur neue Ergebnisse lösen aus, wie heute.

## E7 – Persönliche Präferenzen einbeziehen?

- Die „Persönliche Relevanz“ nutzt schon Gewichte aus Schlagwörtern, Quelle und Kategorie.
- **A. Nein, der Gesamtwert besteht nur aus Bewertungen** (empfohlen). Präferenzen fließen über die Relevanz-Bewertung ein.
- B. Die gelernte Präferenz als eigener Bestandteil mit Gewicht. Das reagiert direkt auf Stimmen ohne neuen KI-Lauf, mischt aber zwei Systeme.

## E8 – Oberfläche

- **Einstellungen → Bewertungen:**
  - Oben eine Karte „Gesamtwert“ mit Name, Schwellwert für die automatische Zusammenfassung, Vorschau der Formel und Verteilung (Histogramm über die letzten Artikel).
  - Pro Bewertung neu: Gewicht und „Niedriger ist besser“.
- **Liste:**
  - Chip „Σ 72“ als erster Score-Chip, farbig nach den Score-Farben.
  - Vorläufig: „Σ ~68“.
  - Im Zeilen-Layout ist er als eigenes Info-Element wählbar, auch ohne Einzel-Chips (z. B. mobil nur Σ).
- **Erklärung:** Ein Klick auf den Chip öffnet die Aufschlüsselung, z. B. „Relevanz 80 × 2 · Facts 45 × 1 · Hype 28 → 72 (umgedreht) × 1 …“.
- **Sortierung/Filter/Gruppe:** „Gesamtwert“ erscheint als erste Bewertung in den Auswahllisten. Optional wird er Standard-Sortierung der Startliste.

## E9 – Umfang der ersten Version

- **A. Formel A, Richtung, Gewicht, gespeicherter Gesamtwert, Chip + Sortierung/Filter/Gruppe, Schwellwert-Zusammenfassung, Aufschlüsselung** (empfohlen)
- B. Zusätzlich K.-o.-Grenzen (E1 B) und Präferenz-Bestandteil (E7 B)
- C. Minimal: nur Chip und Sortierung, ohne Automatik

## Daten und API (bei den Empfehlungen)

- **`score_definitions`:**
  - `weight` (double, Standard 1, 0–5)
  - `lower_is_better` (ersetzt `invert_colors` per Migration)
  - `kind` (`model` | `composite`; genau eine `composite`, nicht löschbar, ohne Prompt)
- **`article_scores`:** Zeilen der composite-Definition, mit `provisional` (bool).
- **API:**
  - `PATCH /api/v1/scores/{id}` nimmt `weight` und `lowerIsBetter`.
  - Die composite-Definition erscheint in `GET /api/v1/scores` mit `kind: "composite"`.
  - Agenten können Gewichte damit direkt setzen.
- **Neu berechnen:** als Funktion im Enrichment-Modul, aufgerufen beim Speichern eines Scores und nach einer Gewichts-/Richtungsänderung.
- **Tests:**
  - Formel inklusive Umdrehen, Gewicht 0 und fehlender Werte
  - Neuberechnung bei Gewichtsänderung
  - Schwellwert nur bei nicht-vorläufigem Wert
  - Sortierung mit Cursor-Paging

## Entscheidungen (2026-12-15)

| # | Entscheidung |
|---|---|
| E1 | Gewichteter Mittelwert |
| E2 | Ein Schalter „Niedriger ist besser“ ersetzt „Farben invertieren“ und wirkt auf Farbe und Gesamtwert |
| E3 | Gewicht pro Bewertung 0–5 (Schritt 0,5), Start: alle 1 |
| E4 | Vorläufig über vorhandene Werte, Anzeige „Σ ~68“, bis alle gewichteten Werte da sind |
| E5 | Als besondere Bewertung `composite` mit gespeicherten Werten |
| E6 | Schwellwert am Gesamtwert zusätzlich zu den Einzel-Schwellwerten (ODER), nur bei nicht-vorläufigem Wert, keine nachträgliche Auslösung nach Gewichtsänderungen. Start: **ab 80**. Relevanz ≥ 80 bleibt. |
| E7 | Keine Präferenzen im Gesamtwert, nur Bewertungen |
| E8 | Chip „Σ 72“ vor den Einzel-Chips, Aufschlüsselung per Klick, Startliste „Ungelesen“ sortiert standardmäßig nach Gesamtwert (absteigend; ohne Gesamtwert ans Ende) |
| E8b | **Jede Bewertung ist ein eigenes Element im Zeilen-Layout** (Σ, Relevanz, Facts, Signal, Hype), pro Gerät und Liste frei platzier- und ausblendbar. Das bisherige Sammel-Element „Bewertungen“ wird per Migration in die einzelnen Elemente aufgelöst, in Einstellungs-Reihenfolge und am selben Platz. |
| E9 | Komplette erste Version ohne Extras (keine K.-o.-Grenzen, kein Präferenz-Bestandteil) |

### Simulation auf den Live-Daten (alle Gewichte 1, Hype umgedreht)

- Bewertete Artikel: 366
- Ø Gesamtwert: 62,4, Median 64,0, 90. Perzentil 79,7
- Mindestens 80: 35 Artikel (≈ 10 %). Mindestens 70: 117 Artikel.
- Vorläufig, also nicht alle vier Werte: 2 Artikel

### Offene Detailpunkte für die Umsetzung

- Neue Bewertungen bekommen im Layout ihr eigenes Element. Wo erscheinen sie? Vorschlag: hinter der letzten sichtbaren Bewertung derselben Zeile; gibt es keine, ausgeblendet.
- Gelöschte Bewertungen fallen aus allen Layouts.
- Der Gesamtwert kann nicht gelöscht, aber wie jede Bewertung deaktiviert werden (dann keine Berechnung, kein Chip).

### Umsetzung (2026-12-15): Abweichungen vom Konzept

- **Layout:** Das Sammel-Element „Bewertungen“ bleibt als **„Alle Bewertungen“**. Zusätzlich ist jede Bewertung ein eigenes Element (`score:<id>`). Es gibt keine Layout-Migration. Neue Bewertungen erscheinen automatisch über „Alle Bewertungen“, gelöschte fallen weg. Wer gezielt ausblenden will, ersetzt „Alle Bewertungen“ durch die einzelnen Elemente.
- **Aufschlüsselung:**
  - Tooltip am Σ-Chip und ausführlich im geöffneten Artikel unter „Bewertungsgrundlagen“.
  - Kein eigener Klick-Popover, weil der Chip meist im Titel-Knopf der Zeile sitzt (ein Knopf darf keinen Knopf enthalten). Ein Klick auf die Zeile öffnet den Artikel samt Aufschlüsselung.
- **Datenbank:** Die Spalte `invert_colors` behält ihren Namen und heißt im Code `lowerIsBetter`.
- **Kein Histogramm** in den Einstellungen; die Verteilung steht oben in der Simulation.
