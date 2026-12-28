# Prüfauftrag Refundex: Fehlerkorrekturen vom 28.12.2026

**Rolle:** unabhängiger Reviewer. Bitte nur prüfen, nichts umbauen. Rechtsaussagen mit Fundstelle belegen, Unsicheres als unsicher kennzeichnen.
**Vergleichsstand:** `ahsub/refundex`, Commit `e8187a2` (main vor der Änderung).
**Gegenstand:** Branch `neuberechnung-2025` (Stand nach der Änderung). Keine echten Steuerdaten anfordern oder hochladen.

## Was geändert wurde
1. `kap.html`: neue Funktion `kapZeilen()`. Zeilen 18, 19, 20, 22, 23, 41 statt 7, 8, 9, 12, 13, 14. Bis Steuerjahr 2024 zusätzlich 21 und 24.
2. `kap.html`, `modules/ko-fifo.js`, `engine/verlusttoepfe.py`: 20.000-€-Grenze entfernt (JStG 2024, BGBl. 2024 I Nr. 387).
3. `kap.html`, `parsePWCpdf()`: Beträge je Inhaber werden auf 100 % hochgerechnet, Dividenden und anrechenbare Steuer aus „Total foreign-registered assets“ gelesen, Optionen ab 2025 aus dem Saldo der Zeile 19 abgeleitet.
4. `modules/ko-flex.js`: Dividenden und Zinsen aus XML, `berechneAnrechenbareQst()` mit Höchstsatz je Land und Erstattungen aus dem Folgejahr.
5. `engine/neuberechnung.py` (neu), `engine/aktien_fifo.py`, `engine/build_report.py`.
6. Module werden relativ geladen (`ladeModul()`), Rückfall auf jsDelivr `@main`.

## Bitte gezielt prüfen
1. **Zeilenlogik:** Ist Zeile 19 als Saldo einschließlich Aktiengewinnen und -verlusten richtig? Sind 20, 22, 23 brutto richtig? Was gilt, wenn der Saldo negativ ist? Quelle: amtliche Anleitung zur Anlage KAP 2025.
2. **Bis 2024:** Sind die Zeilen 21, 22 und 24 richtig getrennt?
3. **Zeile 17:** Ist die neue Bezeichnung (Pauschbetrag für nicht erklärte Erträge) richtig?
4. **Zinsen in Zeile 18:** PWC führt sie dort. Vertragspartner ist IBKR Irland. Wäre Zeile 19 richtiger?
5. **Quellensteuer:** Stimmen die Sätze in `QST_HOECHSTSATZ`? Besonders Brasilien (kein DBA), Irland, Frankreich, Norwegen, Italien. Reicht die Begrenzung je Wertpapier und Jahr oder ist sie je Ausschüttung nötig?
6. **PDF-Import:** Was passiert bei Einzelkonto, bei mehr als zwei Inhabern, bei zwei Inhabern gleichen Namens oder wenn Zeile 22 außer Optionen weitere Verluste enthält?
7. **Verlustverrechnung** in `verlusttoepfe.py`: allgemeine Verluste mindern auch Aktiengewinne, Aktienverluste nur Aktiengewinne (BVerfG 2 BvL 3/21: verfassungswidrig, Weitergeltung längstens für Erträge bis 31.12.2027). Ist diese Weitergeltung für 2025 richtig umgesetzt? Behandlung alter Termingeschäfte-Vorträge?
8. **`neuberechnung.py`:** Erkennung gekaufter Optionen, Vorjahrespositionen, Buchungsarten in `BEKANNT`. Welche Fälle würden still falsch gerechnet?
9. **Seiteneffekte:** Kirchensteuer-Anzeige, CSV-Import, ETF-Bereich, Journal, Wechsel des Steuerjahres.

## Testfälle ohne echte Daten
| Fall | Eingabe | Erwartet |
|---|---|---|
| A | Dividenden 1.000, Optionseinnahmen 5.000, Optionskosten 3.000, 2025 | Z19 3.000, Z22 3.000 |
| B | wie A, dazu Aktiengewinn 500 und Aktienverlust 200 | Z19 3.300, Z20 500, Z22 3.000, Z23 200 |
| C | wie A, Steuerjahr 2024 | Z19 3.000, Z21 5.000, Z22 0, Z24 3.000 |
| D | Optionskosten 60.000, Einnahmen 20.000, Dividenden 1.000 | Z19 −39.000, keine Kappung |
| E | US-Dividende 100, einbehalten 15, Erstattung 5 im Folgejahr | Z41 15, mit Folgejahr-Datei 10 |

## Bekannte Einschränkungen
- Tests mit echten Kontodateien werden ohne `REFUNDEX_TESTDATEN` übersprungen. Start: `cd engine && pytest tests/`
- Vorabpauschale wird nach Teilfreistellung angezeigt, das Formular verlangt den Betrag davor.
- CSV-Import und Kirchensteuer-Anzeige wurden nicht mit echten Dateien getestet.

## Ergebnisformat
Je Befund: Schweregrad (kritisch / wichtig / gering), Datei und Funktion, konkretes Zahlenbeispiel, Fundstelle, Korrekturvorschlag. Am Ende: freigeben ja oder nein.
