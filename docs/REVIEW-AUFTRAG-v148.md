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
cd .. && node --test tests/test_kap.mjs tests/test_fifodoc.mjs   # 71 bestanden
```

## Bekannte Grenzen
- Kosten nach einer Abspaltung werden nicht aufgeteilt, sondern im Text genannt.
- Nur EUR-Konten. Kein CSV.
- Der Aktiengewinn in Zeile 20 und 23 nutzt weiter die bisherige FIFO-Rechnung ohne Kapitalmaßnahmen. Fehlen dadurch Käufe, warnt die App.

## Ergebnis
Als Fehler nur melden, was mit Daten aus einem echten IBKR-Export ohne Warnung zu falschen Zahlen führt. Vorschläge getrennt. Am Ende: Freigabe ja oder nein.

---

# Antwort auf den Prüfbericht zu bd59caf (jetzt v149)

| Befund | Ergebnis | Umsetzung |
|---|---|---|
| 1 und Frage 4: Währungskorrekturen im Zeitraum | bestätigt | Es zählt immer `reportDate`, ohne Unterscheidung nach Zeitraum. `date` nur, wenn `reportDate` fehlt. Test mit Korrektur im selben Jahr und dazwischenliegendem Abgang. |
| 2 Bezug gegen Zahlung | bestätigt | Käufe von Bezugsrechten (`WAR` und `STK`) laufen in die FIFO-Rechnung ein: 400 + 600 = 1.000 EUR. Fehlt der Kaufpreis ganz oder teilweise, sind die Kosten unbekannt („–“) und es gibt eine Warnung. Unentgeltlich zugeteilte Rechte haben keine bezahlten Kosten; der Text weist darauf hin. |
| Vorschlag DW | umgesetzt | Stückzahl und Anschaffungskosten werden genannt. Gab es Kosten, steht eine Warnung am Anfang: Der Verlust ist in keiner Summe enthalten, die steuerliche Behandlung bleibt offen. |

```bash
cd engine && pytest tests/                                       # 173 bestanden, 30 übersprungen
cd .. && node --test tests/test_kap.mjs tests/test_fifodoc.mjs   # 76 bestanden
```

---

# Antwort auf den Prüfbericht zu 387b414 (jetzt v150)

| Punkt | Ergebnis | Umsetzung |
|---|---|---|
| Punkt 4: Warnung zu älteren Maßnahmen bei `WAR` | bestätigt | Betroffen ist jedes Papier gleich welcher Kategorie, das am Stichtag errechnet oder laut Broker im Bestand ist, im Jahr gehandelt oder durch eine Maßnahme verändert wurde. |
| Eigener Fund: Kette von Maßnahmen | behoben | A → B unklar, später B → C: Die Warnung hing nur an A und B und fiel bei Bestand C weg, auch bei Aktien. Jetzt werden die Vorgänger rückwärts mitgenommen. Hinweise folgen derselben Regel. |
| Eigener Fund: Verkauf zugeteilter Optionsscheine | Warnung ergänzt | Abschnitt 2 und die Anlage KAP kennen nur Käufe und Verkäufe. Der Verkauf eines zugeteilten oder umgetauschten Optionsscheins steht dort als Stillhalterprämie. Es gab bereits allgemeine Warnungen, jetzt nennt die Dokumentation die Ursache. Die Rechnung selbst ist unverändert (offener Punkt). |

```bash
node --test tests/test_kap.mjs tests/test_fifodoc.mjs   # 80 bestanden
cd engine && pytest tests/                                       # 173 bestanden, 30 übersprungen
```

---

# Antwort auf den Prüfbericht zu b91d4c9 (jetzt v151)

**Befund bestätigt, Warnung neu aufgebaut.** `pruefeVeraenderteKontrakte()` in `modules/ko-fifodoc.js` fragt nicht mehr nach der Art des Erwerbs. Gemeldet wird jede Option und jeder Optionsschein (`OPT`, `FOP`, `WAR`) mit einer Kapitalmaßnahme bis zum Stichtag, wenn das Papier

- ab dem Tag der ersten Maßnahme im Prüfjahr gehandelt wurde oder
- nach der Optionsrechnung am Stichtag noch offen ist (sonst stünde zum Beispiel 10 statt 20 Stück im Bestand).

Ergänzung zum Bericht: Beim Split mit Verkauf im Folgejahr gab es schon in v150 zwei allgemeine Meldungen („Kaufpreis fehlt“, „Summen weichen ab“), aber ohne Ursache. Ganz ohne Meldung war der Fall „Split, danach gehalten“.

Tests: Split und Zusammenlegung, jeweils mit Verkauf, Teilverkauf und Bestand im Folgejahr; Split einer normalen Option; keine Meldung, wenn die Maßnahme erst nach dem Verkauf kam.

Zufallsvergleich (nicht im Repo): 60.000 Jahresfälle mit Kauf, Verkauf, Split, Zusammenlegung, Zuteilung und Umtausch gegen eine eigene Kontrollrechnung. In 19.012 Fällen war das Optionsergebnis der Dokumentation falsch, in allen stand die neue Warnung.

**Offener Punkt, nicht Teil dieser Änderung:** Die Optionsrechnung selbst (Dokumentation und Anlage KAP) berücksichtigt keine Kapitalmaßnahmen. Die Anlage KAP meldet das über den Bestandsabgleich. Im Zufallsvergleich blieb sie in 1 von 19.918 falschen Fällen stumm, weil sich zwei Zusammenlegungen und eine Zuteilung in der Stückzahl genau aufhoben.

```bash
node --test tests/test_kap.mjs tests/test_fifodoc.mjs   # 82 bestanden
cd engine && pytest tests/                              # 173 bestanden, 30 übersprungen
```
