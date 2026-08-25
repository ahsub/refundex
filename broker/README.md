# broker/ — On-Demand CapTrader/IBKR-Live-Anbindung

Schließt die in `docs/DATENMODELL_JOURNAL.md` § 6 dokumentierte Lücke:
**offene** Positionen inkl. Live-Greeks. `ko-journal.js` (Browser-JS)
deckt nur **abgeschlossene** Trades aus Flex-XML ab — dieses Python-
Modul ist der Gegenpart für den aktuellen Bestand.

## Architektur-Entscheidung (24.08.2026)

- **On-Demand, kein Dauerbetrieb.** Kein IBC, kein VPS, kein automatischer
  Login. Du startest IB Gateway selbst, loggst dich normal ein (inkl.
  2FA), das Skript verbindet sich für die Dauer eines Laufs.
- **`ib_async`, nicht `ib_insync`.** `ib_insync` ist tot (Maintainer
  verstorben) — `ib_async` ist der aktiv gepflegte Nachfolger.
- **Reiner JSON-Export, keine Verdrahtung in `ko-journal.js`/
  `localStorage`.** Das wäre ein bewusster, späterer Integrationsschritt.
- **`readonly=True` per Default.** Dieses Modul liest nur, platziert
  keine Orders.

## Voraussetzungen

1. IB Gateway lokal installiert und gestartet, eingeloggt (inkl. 2FA).
2. Python-Abhängigkeit installieren: `pip install -r broker/requirements.txt`

## Nutzung

```bash
python -m broker
python -m broker --port 4002              # Paper-Trading-Gateway statt Live
python -m broker --output snapshot.json   # anderer Ausgabepfad
python -m broker --account U1234567       # nur ein bestimmter Account
```

Standard-Ausgabepfad: `broker/snapshots/positions_<UTC-Zeitstempel>.json`

## Portkonvention (IBKR-Standard)

| Port | Anwendung |
|---|---|
| 4001 | IB Gateway, Live (Default hier) |
| 4002 | IB Gateway, Paper Trading |
| 7496 | TWS, Live |
| 7497 | TWS, Paper Trading |

## Ausgabeformat

```jsonc
{
  "generatedAt": "2026-08-25T14:32:00Z",
  "source": "ib_gateway_on_demand",
  "positionCount": 2,
  "positions": [
    {
      "account": "U1234567",
      "symbol": "AAPL",
      "secType": "OPT",
      "position": -1,
      "avgCost": 320.50,
      "currency": "USD",
      "right": "P",
      "strike": 190.0,
      "expiry": "20260919",
      "multiplier": "100",
      "underlying": "AAPL",
      "conId": 123456789,
      "greeks": {
        "delta": -0.31,
        "gamma": 0.02,
        "vega": 0.18,
        "theta": -0.09,
        "impliedVol": 0.27,
        "optionPrice": 3.15,
        "underlyingPrice": 195.20
      }
    }
  ]
}
```

## Bekannte Grenzen (Stand 24.08.2026, ungetestet gegen echtes Gateway)

- Noch nicht live gegen ein echtes IB Gateway getestet (kein Zugang in
  dieser Session) — nur Syntax- und Mock-Logik-geprüft.
- `modelGreeks` kann `None` sein (z. B. Markt geschlossen, Kontrakt
  gerade verfallen) — solche Positionen werden geloggt und ohne
  `greeks`-Feld exportiert, nicht mit falschen Nullwerten aufgefüllt.
