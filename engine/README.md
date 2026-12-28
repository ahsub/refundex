# Refundex Engine

Python-basierte Steuerberechnungs-Engine für deutsche IBKR/CapTrader-Depot-Auswertungen.

## Module

| Datei | § EStG | Topf | Status |
|-------|--------|------|--------|
| `fifo_fx.py` | § 20 Abs. 2 Nr. 7, Rn. 131 BMF | allgemein | ✅ v1.1 |
| `kapmassnm.py` | § 20 Abs. 4a (SO/TO/TC/DW) | allgemein | ✅ v1.0 |
| `vorabpauschale.py` | § 18 InvStG, § 20 InvStG | KAP-INV | ✅ v1.0 |
| `neuberechnung.py` | Rechenlauf mit Eingangsprüfung | — | ✅ v1.0 |
| `verlusttoepfe.py` | § 20 Abs. 6 | allgemein + Aktien | ✅ v2.0 |
| `aktien_fifo.py` | § 20 Abs. 2 Nr. 1 | Aktien | ✅ v1.0 |
| `termingeschaefte.py` | § 20 Abs. 2 Nr. 3 | allgemein | ✅ v1.0 |
| `build_report.py` | Anlage KAP HTML | — | ✅ v3.0 |
| `config.py` | Konfiguration | — | ✅ v1.0 |

## Verlustverrechnung (seit JStG 2024)

- **Allgemeiner Topf:** Dividenden, Zinsen, Stillhaltergeschäfte, Termingeschäfte, Währungen, Kapitalmaßnahmen. Keine 20.000-EUR-Grenze mehr.
- **Aktientopf:** Aktienverluste nur gegen Aktiengewinne (§ 20 Abs. 6 Satz 4 EStG). Laut BVerfG vom 17.11.2026 (2 BvL 3/21) verfassungswidrig, bis zur Neuregelung weiter anwendbar, längstens für Erträge bis 31.12.2027.

Zeile 19 ist der Saldo aller Erträge, die Zeilen 20, 22 und 23 sind darin enthalten. Zinsen und Wertpapierleihe
ausländischer Broker gehören ebenfalls in Zeile 19. Verlustvorträge ändern die Formularzeilen nicht.

**Gekaufte Optionen:** Erlös abzüglich Kaufpreis nach FIFO im Jahr des Verkaufs, Verfall als Verlust, siehe `optionen.py`.

**Zeile 41:** Grenze je Ausschüttung, siehe `quellensteuer.py`. Für Erstattungen die Datei des Folgejahres mitladen.

## Eingangsprüfung

`neuberechnung.py` meldet FEHLER bei fehlenden Feldern, unvollständigem Jahr, unbekannten Buchungsarten,
Trades ohne `transactionID`, ausgeübten gekauften Optionen, fehlendem Kaufpreis, Aktienverkäufen ohne vollständige Käufe, nicht belegten Optionsbeständen (Abschnitt `OpenPositions` nötig), überlappenden Dateien, ungeklärter Quellensteuer und wenn Trades und Statement of Funds nicht zusammenpassen. Dann sind die Zahlen nicht verwendbar.

## Quickstart

```bash
python neuberechnung.py 2025 2023.xml 2024.xml 2025.xml 2026.xml --personen 2   # Werte der Anlage KAP
REFUNDEX_PERSONEN=2 python build_report.py     # HTML-Report, Dateien nach engine/data/ (siehe config.py)
pytest tests/ -v           # Tests mit echten Daten nur mit REFUNDEX_TESTDATEN=<Ordner>, sonst übersprungen
cd .. && node --test tests/test_kap.mjs   # Browser-Logik, Fälle A bis E
```

---
*Refundex Engine · ahsub/refundex/engine*
