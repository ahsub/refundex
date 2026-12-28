# Antwort auf den Prüfbericht zu Commit 11f623d

| Befund | Ergebnis | Umsetzung |
|---|---|---|
| 1.1, 4 Zinsen | bestätigt | `kapZeilen()`: Zinsen in Zeile 19, Zeile 18 entfällt. Gleiche Zuordnung wie in der Engine. |
| 1.3, D negativer Saldo | geklärt, keine Änderung | Haufe zu den Zeilen für Erträge ohne Steuerabzug: Dort kann auch ein negativer Wert stehen. Eintrag mit Minuszeichen. |
| 3 Günstigerprüfung | offen | Zeile 17 wird von Hand eingegeben, keine automatische Sperre. |
| 5.1 Ländersätze | bestätigt | Eine Tabelle je Sprache, Gleichheit per Test gesichert. Sätze laut BZSt-Übersicht, Stand 01.01.2024: FR 12,8 %, IE und NO 0 %, IT 15 %. Unbekannte Länder werden gemeldet. |
| 5.2 Brasilien | bestätigt | Eigene Tabelle ohne DBA: gezahlte Steuer bis 25 % des einzelnen Ertrags (§ 32d Abs. 5 Satz 1 EStG). |
| 5.3, E Erstattung | teilweise | IBKR bucht Erstattungen mit dem `settleDate` der ursprünglichen Dividende. Zusätzlich verknüpft jetzt die `actionID`, auch bei abweichendem Datum. In der Python-Engine war der Befund voll berechtigt. |
| 5.4 Land | Annahme trifft nicht zu, abgesichert | `issuerCountryCode` ist in CashTransactions gefüllt, der Kommentar im Code war veraltet. Ersatz: Land der Dividende oder Buchungstext, sonst Meldung. |
| 5.5 Grenze | bestätigt | Je Kapitalertrag (§ 32d Abs. 5 EStG; BFH 23.11.2021, VIII R 22/18). |
| 6.1 Inhaber | bestätigt | Zahl der Summenblätter statt der Namen. Warnung bei Abweichung und bei mehr als zwei Inhabern. PDFs ohne Zeile 19 werden abgelehnt. |
| 6.2 Zeile 22 | bestätigt | Optionsanteil aus der Transaktionsliste, Rest als sonstiger Verlust. Ohne Liste Warnung. |
| 7.2 Verlustvortrag | teilweise | Parameter `vortrag` / `--vortrag`. Die Formularzeilen waren nicht betroffen, weil Vorträge dort nicht eingetragen werden. |
| 7.3 Pauschbetrag | bestätigt | Parameter `personen` / `--personen`, Standard 1. |
| 8.1 Pflichtfelder | bestätigt | Prüfung je Datensatz. |
| 8.2 Vorjahresbestände | bestätigt | Startbestand mit Vorzeichen aus `OpenPositions` des Vorjahres. Gekaufte Optionen werden als Fehler gemeldet, nicht berechnet. Ohne Vorjahresdatei: Fehler. |
| 8.3 Buchungsarten | bestätigt | `BEKANNT` ersetzt durch `VERARBEITET`, `NEUTRAL`, `OHNE_GELD`. Nicht ausgewertete Kapitalmaßnahmen werden gemeldet. |
| 9.1 Rückfall `@main` | bestätigt | Entfernt. Bei `file://` erscheint eine Meldung. |
| 9.2 Nebenpfade | bestätigt, zwei weitere Fehler | Kirchensteuer war bei Gemeinschaftskonten doppelt halbiert. CSV-Import ignorierte Erstattungen und Höchstsatz und zählte Zinssteuer mit. Beides behoben und getestet. ETF-Bereich und Journal unverändert, weiter ohne eigene Tests. |
| 9.3 Bericht | bestätigt | Doppelte Addition entfernt. |
| A bis E als Tests | bestätigt | `tests/test_kap.mjs` (Browser, A bis E), `engine/tests/test_neuberechnung.py` (A, B, D, E). |

# Antwort auf den zweiten Prüfbericht (Commit ed40cf2)

| Befund | Ergebnis | Umsetzung |
|---|---|---|
| 1 Startbestand | bestätigt | Maßgeblich ist jetzt, ob die Vorjahresdatei den Abschnitt `OpenPositions` enthält, nicht ob die Datei vorhanden ist. Zusätzlich Gegenprobe: errechneter Bestand am Jahresende gegen `OpenPositions` des Steuerjahres. Fehlen beide Belege: Fehler. Positionen laufen über die `conid`, damit umbenannte Kontrakte erkannt werden. |
| 2 Dubletten | teilweise | Die beiden Funktionen wichen voneinander ab. Das Beispiel (doppelt geladene Datei, 30 statt 15 EUR) trat in der App nicht auf, weil `sammleQst()` in `kap.html` vor dem Aufruf Dubletten entfernte, allerdings ohne `actionID` im Schlüssel. Jetzt gilt eine Regel in beiden Sprachen: über Dateien hinweg einmal, gleiche Buchungen innerhalb einer Datei bleiben erhalten. 14 gemeinsame Fälle in `tests/qst_faelle.json`, von beiden Testreihen gelesen. |
| 3 Zeile 22 | Testlücke bestätigt | `teileZeile22()` herausgelöst und mit `fallbackFromTransactionList()` getestet. |
| zusätzlich gefunden | behoben | Die Python-Engine zählte bei überlappenden Dateien Dividenden und Zinsen doppelt. Gemeldet wurde das nur, wenn auch Optionen vorhanden waren. Überlappende Zeiträume sind jetzt immer ein Fehler. |
| zusätzlich gefunden | behoben | Befund 1 galt auch für den XML-Import der App: Sie rechnete gekaufte Optionen ohne Warnung als Stillhalterprämien. `pruefeOptionsbestand()` meldet das jetzt nach denselben Regeln wie die Engine. Die App warnt sichtbar, sperrt die Ausgabe aber nicht. |

# Antwort auf die Abschlussprüfung (Commit dfb41ff)

| Befund | Ergebnis | Umsetzung |
|---|---|---|
| 1 Leerer Vorjahresabschnitt, `PriorPeriodPosition` widerspricht, Endbestand fehlt | bestätigt | Zwei Änderungen in Engine und App: (a) Kontrakte aus `PriorPeriodPosition`, die der Anfangsbestand nicht kennt, gelten immer als unklar. (b) Der Endbestand ist Pflicht. Fehlt `OpenPositions` im Steuerjahr, gibt es immer einen Fehler. |

**Warum damit die ganze Fehlerklasse geschlossen ist:** Geprüft wird je Kontrakt: Anfangsbestand + Trades = Endbestand laut Broker.
Sind Trades und Endbestand vollständig, geht die Rechnung nur auf, wenn der Anfangsbestand stimmt. Fehlt der Endbestand, wird gemeldet.
Die Tests variieren den wahren Anfangsbestand von -2 bis 2: Eine Meldung bleibt nur aus, wenn er stimmt.

**Zu Testlücke 2:** Der beschriebene Fall wurde zusätzlich mit vollständigen XML-Dateien im Browser durchgespielt. Die App warnt.

## Teststart
```bash
cd engine && pytest tests/            # 125 bestanden, 30 übersprungen
cd .. && node --test tests/test_kap.mjs   # 29 bestanden
```
