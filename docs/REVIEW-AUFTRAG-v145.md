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

---

# Antwort auf den Prüfbericht zu 3dab810 (jetzt v146)

| Punkt | Ergebnis | Umsetzung |
|---|---|---|
| Frage 3, Sortierung | bestätigt | Eine Regel für beide Seiten: Handelstag, Uhrzeit, `transactionID` als Zahl, danach Reihenfolge der Datei. `tradeID` zählt nicht mehr. Lässt sich die Reihenfolge von Kauf und Verkauf desselben Kontrakts nicht feststellen (gleiche Zeit ohne `transactionID`, oder Uhrzeit fehlt bei einem von beiden), melden beide Seiten das. Das Beispiel aus dem Bericht ergibt jetzt in beiden eine Meldung. |
| Testlücke 1 bis 3 | umgesetzt | `tests/xml_faelle.json`: 10 vollständige XML-Fälle, geprüft in `engine/tests/test_xml_faelle.py` und `tests/test_kap.mjs` (Parser, Sortierung, Rechnung, Meldung). |
| zusätzlich gefunden | behoben | Ohne `transactionID` galt eine gleiche `tradeID` als Dublette, auch bei verschiedenen Trades. Ein Trade konnte dadurch ohne Meldung fehlen. Jetzt muss der ganze Trade übereinstimmen. |

Zusätzlich lokal verglichen: 19.000 zufällig erzeugte Depots (gleiche Uhrzeiten, fehlende Nummern, falsche Anfangsbestände, Verfall, Ausübung). Engine und App stimmen bei Zahlen und Meldungen in allen Fällen überein.

```bash
cd engine && pytest tests/                # 165 bestanden, 30 übersprungen
cd .. && node --test tests/test_kap.mjs   # 55 bestanden
```

---

# Antwort auf den Prüfbericht zu fd8c021 (jetzt v147)

| Punkt | Ergebnis | Umsetzung |
|---|---|---|
| Dublettenprüfung ohne `conid` | bestätigt | Der Ersatzschlüssel ist gestrichen. `transactionID` ist Pflicht: Fehlt sie bei einem Trade, melden Engine und App das immer. Dieselbe Nummer bei verschiedenen Trades wird ebenfalls gemeldet. Zusammengefasst wird nur bei gleicher Nummer und gleichem Inhalt. |
| Schwelle von 5 EUR | bestätigt | Trades gegen Statement of Funds jetzt auf 0,05 EUR, für jedes geladene Jahr, neu auch in der App. |
| Bestandsabgleich nur für gehandelte Kontrakte | bestätigt | Auch Optionen, die der Broker am Jahresende meldet und zu denen kein Trade vorliegt, werden geprüft. |
| zusätzlich gefunden | behoben | (1) War der Kaufpreis eines Altbestands unbekannt und wurde nachgekauft, nahm die Rechnung ohne Meldung den neuen Preis. (2) Reihenfolge jetzt auch bei gleichgerichteten Trades ohne Uhrzeit geprüft. (3) Zugang ohne Zahlung gilt als Kauf mit unbekanntem Preis. |

**Schadenstest (lokal):** Einwandfreie Depots mit je zwei Jahresdateien wurden auf 15 Arten beschädigt: Trade gelöscht oder verdoppelt, Nummer geleert, kopiert oder doppelt, `conid`, Betrag, Menge, Richtung, Kurs, Uhrzeit oder Jahr verändert, Bestände oder Vorjahrestrades gelöscht. 43.915 beschädigte Dateipaare, kein falsches Ergebnis ohne Meldung, weder in der Engine noch in der App.

```bash
cd engine && pytest tests/                # 173 bestanden, 30 übersprungen
cd .. && node --test tests/test_kap.mjs   # 63 bestanden
```
