"""
broker/export.py — Ausgabe als JSON-Datei
====================================================================
Bewusst NUR JSON-Datei, keine Verdrahtung in ko-journal.js/localStorage
(24.08.2026 mit Axel besprochen — das wäre ein eigener, späterer
Integrationsschritt). Diese Datei kann Axel manuell ansehen oder später
in ein Tool seiner Wahl einlesen.
"""

from __future__ import annotations

import json
import logging
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

from .greeks import Greeks
from .health import HealthFlag
from .positions import OpenPosition

log = logging.getLogger(__name__)


def _position_to_dict(p: OpenPosition, greeks: Greeks | None) -> dict:
    d = asdict(p)
    d.pop("_contract", None)  # nicht serialisierbar, nur intern für greeks.py gebraucht

    # camelCase statt Python-Snake-Case (24.08.2026): Refundex' eigenes
    # DATENMODELL_JOURNAL.md-Schema ist durchgängig camelCase (assetCategory,
    # openDate, ...) — dieser Export soll sich ohne Reibung einfügen, falls
    # er spaeter mal von ko-journal.js/JS-Code gelesen wird.
    key_map = {
        "sec_type": "secType",
        "avg_cost": "avgCost",
        "con_id": "conId",
    }
    d = {key_map.get(k, k): v for k, v in d.items()}

    if greeks is not None:
        g = asdict(greeks)
        greeks_key_map = {
            "implied_vol": "impliedVol",
            "option_price": "optionPrice",
            "underlying_price": "underlyingPrice",
        }
        d["greeks"] = {greeks_key_map.get(k, k): v for k, v in g.items()}
    return d


def export_snapshot(
    positions: list[OpenPosition],
    greeks_by_con_id: dict[int, Greeks],
    output_path: str | Path,
    health_flags: list[HealthFlag] | None = None,
) -> Path:
    """Schreibt einen vollständigen Snapshot (Positionen + Greeks + Health-Flags) als JSON.

    Struktur:
    {
      "generatedAt": "2026-08-25T14:32:00Z",
      "source": "ib_gateway_on_demand",
      "positionCount": 3,
      "positions": [ {...}, {...}, ... ],
      "healthFlags": [ {...}, ... ]   // nur enthalten, wenn health_flags übergeben wurde
    }
    """
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    snapshot = {
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "ib_gateway_on_demand",
        "positionCount": len(positions),
        "positions": [
            _position_to_dict(p, greeks_by_con_id.get(p.con_id))
            for p in positions
        ],
    }

    if health_flags is not None:
        snapshot["healthFlags"] = [
            {"conId": f.con_id, "symbol": f.symbol, "flagType": f.flag_type, "message": f.message}
            for f in health_flags
        ]

    with output_path.open("w", encoding="utf-8") as f:
        json.dump(snapshot, f, indent=2, ensure_ascii=False)

    log.info(f"Snapshot geschrieben: {output_path} ({len(positions)} Positionen)")
    if health_flags:
        log.info(f"  {len(health_flags)} Health-Flag(s) ausgelöst.")
    return output_path
