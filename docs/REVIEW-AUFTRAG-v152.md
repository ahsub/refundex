# Review-Auftrag v152: Flex-Query-XML einheitlich einlesen

**Anlass:** Beim Einrichten einer zweiten Flex Query (IBKR direkt) lieferte Refundex v151 je nach Einstellung **ohne Warnung** falsche Werte.

| Einstellung in der Flex Query | Folge in v151 |
|---|---|
| Datumsformat `yyyyMMdd` (Vorgabe von IBKR) | Gewinne und Verluste aus Aktien fehlten in der Anlage KAP |
| Cash Transactions nur „Detail“ | Dividenden, Zinsen und Quellensteuer waren 0 |
| Breakout by Day | Zeitraum und Bestände stammten vom ersten Tag |
| Statement of Funds mit Kurs 1 bei USD (Auszug 2021) | Währungsergebnis 0 in der FIFO-Dokumentation |

## Änderung

`leseFlexXML()` in `modules/ko-flex.js` vereinheitlicht jede Datei, bevor Anlage KAP und FIFO-Dokumentation sie auswerten. Die Rechenregeln sind unverändert.

1. **Datum:** `yyyyMMdd` und `yyyy-MM-dd`, mit oder ohne Zeit und mit den Trennzeichen `;`, `,`, Leerzeichen und `T`. Umgewandelt werden nur benannte Datumsfelder, damit achtstellige Kontraktnummern unberührt bleiben. Andere Formate werden abgelehnt.
2. **Tagesauszüge:** Bewegungen aus allen Tagen, Bestände (Open Positions, Cash Report) nur vom letzten Tag. Überschneidungen werden abgelehnt, Lücken über 5 Tage gemeldet.
3. **Cash Transactions ohne „Summary“:** Die Detail-Buchungen treten an ihre Stelle. In allen vier echten Dateien mit beiden Ebenen waren die Summen je Art, Wertpapier, Datum und Vorgang gleich.
4. **Kurs 1 bei Fremdwährung:** Kurs des Tages aus ConversionRates, sonst aus einem Trade des Tages, sonst Warnung. Echte Parität (ConversionRate = 1) bleibt ohne Warnung.
5. **Ablehnung:** Basiswährung ungleich EUR, mehrere Konten in einer Datei. Die App liest erst alle Dateien und übernimmt keine, wenn eine unbrauchbar ist.
6. **Warnung:** fehlende Abschnitte (Trades, Cash Transactions, Corporate Actions, Statement of Funds), Trades ohne „Execution“, fehlendes Feld „Level of Detail“, Dateien verschiedener Konten.
7. **Account Information:** Inhaber und Kontoart werden übernommen. Der Titel der FIFO-Dokumentation nennt IBKR oder den Broker aus dem Kontoprofil statt immer CapTrader.
8. **Jahresende:** Ein Auszug bis zum letzten Werktag (zum Beispiel 30.12.2022) gilt als vollständig.

Engine (`engine/neuberechnung.py`): bricht mit Fehler ab bei Cash Transactions ohne „Summary“ und bei fremder Basiswährung.

## Nachweise

- Vier echte Jahresdateien wurden in sechs Varianten umgewandelt (kompaktes Datum, Leerzeichen als Trenner, ohne Summary, Kurs 1, Tagesauszüge, alles zusammen). Alle Beträge, Bestände, Verkäufe und Warnungen sind gleich dem Ergebnis von v151 mit der Originaldatei. Abweichend sind nur zwei interne Zähler (`divCount`, `whtCount`) bei „ohne Summary“, weil Detail mehr Einzelbuchungen hat.
- Zehn der elf ersten Tests in `tests/test_einlesen.mjs` schlagen mit v151 fehl. Der übrige prüft nur die Ausgangsdatei.

```bash
node --test tests/test_kap.mjs tests/test_fifodoc.mjs tests/test_einlesen.mjs   # 94 bestanden
cd engine && pytest tests/                                                      # 173 bestanden, 30 übersprungen
```

## Prüffragen

1. Kann die Umwandlung eine bisher richtig gelesene Datei verändern?
2. Gibt es Einstellungen der Flex Query, die weiterhin ohne Meldung zu falschen Werten führen?
3. Ist es richtig, bei Tagesauszügen Prior Period Positions aus allen Tagen zu behalten? Verwendet wird nur das früheste Datum.

## Nicht Teil dieser Änderung

Optionen und Optionsscheine nach Kapitalmaßnahmen werden gemeldet, aber nicht richtig gerechnet. Zwei Konten werden nicht zusammengefasst. CSV-Dateien sind unverändert.

---

# Antwort auf den Prüfbericht zu 9d083c5 (jetzt v153)

| Befund | Ergebnis | Umsetzung |
|---|---|---|
| 1. Datumsprüfung zu locker | bestätigt | `flexDatum()` prüft den ganzen Wert: Kalendertag, Uhrzeit, einheitliche Trennung. Zeitzonen und jeder Zusatz führen zur Ablehnung. Geprüft werden nur Felder, die Refundex verwendet. |
| 2. Engine ohne Absicherung | bestätigt | Alle Engine-Module öffnen XML nur noch über `engine/eingabe.py`. Das Datum wird nach denselben Regeln vereinheitlicht. Mehrere Auszüge je Datei, Cash Transactions ohne „Summary“, Kurs 1 bei Fremdwährung und fremde Basiswährung führen zum Abbruch ohne Teilergebnis. |
| Basiswährung nicht erkennbar | umgesetzt | Ein Euro-Kurs ungleich 1 verrät eine fremde Basiswährung, die Datei wird abgelehnt. Gibt es keine Angabe, erscheint eine Warnung statt einer Ablehnung, weil Dateien in EUR sonst unnötig unbrauchbar würden. |
| 3. Testlücke Prior Period Positions | ergänzt | Unsortierte Tagesauszüge mit verschiedenen Altbeständen: Nur der früheste Tag zählt. |
| Eigener Fund | ergänzt | Trades ohne Handelsdatum werden gemeldet. |

`tests/datum_faelle.json` enthält 9 gültige und 21 ungültige Schreibweisen. App und Engine prüfen dieselbe Liste. Ein Engine-Test stellt sicher, dass kein Modul an `eingabe.py` vorbei liest.

Erneut geprüft: Die sechs Varianten der echten Jahresdateien ergeben in der App dieselben Beträge wie v151. Die Engine liefert für 2024 bis 2026 dieselbe Ausgabe wie v151, rechnet beide Datumsformate gleich und lehnt die übrigen Varianten ab.

```bash
node --test tests/test_kap.mjs tests/test_fifodoc.mjs tests/test_einlesen.mjs   # 98 bestanden
cd engine && pytest tests/                                                      # 184 bestanden, 30 übersprungen
```

---

# Antwort auf den Prüfbericht zu e89639c (jetzt v154)

| Befund | Ergebnis | Umsetzung |
|---|---|---|
| Engine meldet nicht erkennbare Basiswährung nicht | bestätigt | `lies(pfad, hinweise)` gibt den Hinweis an den Aufrufer weiter. `berechne()` liefert ihn in `hinweise`, die Kommandozeile gibt ihn aus. Die Rechnung läuft weiter. Module, die `lies()` ohne Liste aufrufen, melden auf stderr. |
| Eigener Fund: fehlendes Feld „Level of Detail“ | ergänzt | Die App warnte bereits, die Engine nicht. Jetzt gleicher Hinweis. |

Alle Meldungen der App wurden mit der Engine verglichen. Fehlende Abschnitte (Trades, Cash Transactions, Corporate Actions, Statement of Funds, Open Positions), Trades ohne „Execution“ und Trades ohne Datum meldet die Engine als Fehler.

An der App ist nur die Versionsnummer geändert.

```bash
node --test tests/test_kap.mjs tests/test_fifodoc.mjs tests/test_einlesen.mjs   # 98 bestanden
cd engine && pytest tests/                                                      # 188 bestanden, 30 übersprungen
```
