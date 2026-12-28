# Prüfauftrag Refundex v145

**Vergleich:** `main` (496b244) mit Branch `optionen-gekauft`. Nur prüfen, nichts ändern. Keine echten Steuerdaten anfordern.

## Geändert
1. **Gekaufte Optionen:** `engine/optionen.py` und `rechneOptionen()` in `modules/ko-flex.js`. Erlös abzüglich Kaufpreis nach FIFO, je zum Kurs des Handelstags, im Jahr des Verkaufs (§ 20 Abs. 2 Satz 1 Nr. 3, Abs. 4 EStG). Verfall: Verlust des Kaufpreises (BFH 12.01.2016, IX R 49/14). Ausübung: Meldung, keine Berechnung. Verkaufte Optionen unverändert nach Zufluss und Zahlung.
2. **Aktienverkäufe:** Summe aller Trades muss dem Endbestand laut Broker entsprechen, sonst Meldung (`neuberechnung.py`, `pruefeAktienbestand()`).
3. **App:** Optionswerte werden über alle geladenen Dateien berechnet (`sammleQst()` in `kap.html`), nicht mehr je Datei.

## Bitte prüfen
1. Trennung von Kauf und Stillhaltergeschäft, wenn ein Trade die Position dreht.
2. Kaufpreise aus Vorjahren: Werden sie nur verwendet, wenn sie den Anfangsbestand genau erklären?
3. Rechnen Engine und App in allen Fällen gleich?
4. Verändert die Änderung Ergebnisse ohne gekaufte Optionen?

## Tests
```bash
cd engine && pytest tests/                # 155 bestanden, 30 übersprungen
cd .. && node --test tests/test_kap.mjs   # 45 bestanden
```

## Bekannte Grenzen
- Ausübung gekaufter Optionen, Futures und CFDs werden gemeldet, nicht berechnet.
- Der CSV-Import nutzt weiter die Gewinnwerte des Brokers und prüft Bestände nicht. Maßgeblich ist der XML-Import.

## Ergebnis
Als Fehler nur melden, was mit konkreten Eingabedaten ohne Meldung zu falschen Zahlen führt. Testlücken und Vorschläge getrennt. Am Ende: Freigabe ja oder nein.
