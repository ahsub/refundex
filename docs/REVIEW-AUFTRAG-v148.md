# Prüfauftrag Refundex v148

**Vergleich:** `main` (08fb3ff) mit Branch `fifo-dokumentation`. Nur prüfen, nichts ändern. Keine echten Steuerdaten anfordern.

## Geändert
1. **Neu `modules/ko-fifodoc.js`:** Word-Datei mit Einzelnachweis je Steuerjahr. Liest die Flex-Query-XMLs selbst, rechnet Aktien (mit Kapitalmaßnahmen), Optionen und Währungen nach FIFO und vergleicht mit den Beständen des Brokers.
2. **`kap.html`:** Knopf „FIFO-Dokumentation herunterladen“, Version in der Kopfzeile, Bestände der Bildschirmansicht korrigiert, fehlerhafter Trade-Detail-Anhang im KAP-Dokument entfernt.
3. **`modules/ko-flex.js`:** eine Zeile. `berechneAnrechenbareQst()` merkt sich den Betrag je Ausschüttung (`e.anrechenbar`), Rechnung unverändert.

Die Werte der Anlage KAP ändern sich nicht.

## Bitte prüfen
1. Verändert die Änderung einen Wert der Anlage KAP?
2. Kann die Dokumentation falsche Beträge oder Bestände zeigen, ohne dass am Anfang eine Warnung steht?
3. Kapitalmaßnahmen: Umtausch (TO, TC), Abspaltung (SO), Bezug gegen Zahlung, Split (FS, RS), Ausbuchung (DW).
4. Währungen: Korrekturbuchungen mit altem Datum zählen am Buchungstag (`reportDate`).

## Tests
```bash
cd engine && pytest tests/                                       # 173 bestanden, 30 übersprungen
cd .. && node --test tests/test_kap.mjs tests/test_fifodoc.mjs   # 72 bestanden
```

## Bekannte Grenzen
- Kosten nach einer Abspaltung werden nicht aufgeteilt, sondern im Text genannt.
- Nur EUR-Konten. Kein CSV.
- Der Aktiengewinn in Zeile 20 und 23 nutzt weiter die bisherige FIFO-Rechnung ohne Kapitalmaßnahmen. Fehlen dadurch Käufe, warnt die App.

## Ergebnis
Als Fehler nur melden, was mit Daten aus einem echten IBKR-Export ohne Warnung zu falschen Zahlen führt. Vorschläge getrennt. Am Ende: Freigabe ja oder nein.
