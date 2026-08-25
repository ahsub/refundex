"""
broker/__main__.py — On-Demand-Einstiegspunkt
====================================================================
Nutzung:
    python -m broker
    python -m broker --port 4002              (Paper-Trading-Gateway)
    python -m broker --output snapshot.json    (anderer Ausgabepfad)

Voraussetzung: IB Gateway läuft bereits lokal und ist eingeloggt
(inkl. 2FA) — dieses Skript startet IB Gateway NICHT selbst
(On-Demand-Prinzip, 24.08.2026 Entscheidung: kein Dauerbetrieb, kein
automatisierter Login).
"""

from __future__ import annotations

import argparse
import logging
import sys
from datetime import datetime, timezone
from pathlib import Path

from .connection import DEFAULT_CLIENT_ID, DEFAULT_HOST, DEFAULT_PORT_LIVE, DEFAULT_PORT_PAPER, ib_connection
from .export import export_snapshot
from .greeks import fetch_greeks_for_positions
from .health import DEFAULT_DELTA_WARNING_THRESHOLD, DEFAULT_DTE_WARNING_THRESHOLD, run_health_checks
from .positions import fetch_open_positions

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger(__name__)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="On-Demand-Snapshot offener CapTrader/IBKR-Positionen inkl. Live-Greeks."
    )
    parser.add_argument("--host", default=DEFAULT_HOST, help=f"IB-Gateway-Host (Default: {DEFAULT_HOST})")
    parser.add_argument(
        "--port", type=int, default=DEFAULT_PORT_LIVE,
        help=f"IB-Gateway-Port (Default: {DEFAULT_PORT_LIVE} = Live. "
             f"{DEFAULT_PORT_PAPER} = Paper Trading).",
    )
    parser.add_argument("--client-id", type=int, default=DEFAULT_CLIENT_ID)
    parser.add_argument(
        "--output", default=None,
        help="Ausgabepfad (Default: snapshots/positions_<timestamp>.json im broker/-Ordner).",
    )
    parser.add_argument(
        "--account", default="",
        help="Nur diesen Account abfragen (Default: alle unter diesem Login).",
    )
    parser.add_argument(
        "--dte-warning-days", type=int, default=DEFAULT_DTE_WARNING_THRESHOLD,
        help=f"DTE-Warnschwelle in Tagen (Default: {DEFAULT_DTE_WARNING_THRESHOLD}).",
    )
    parser.add_argument(
        "--delta-warning", type=float, default=DEFAULT_DELTA_WARNING_THRESHOLD,
        help=f"Delta-Warnschwelle, absoluter Betrag (Default: {DEFAULT_DELTA_WARNING_THRESHOLD}).",
    )
    args = parser.parse_args()

    output_path = args.output
    if output_path is None:
        ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        output_path = Path(__file__).parent / "snapshots" / f"positions_{ts}.json"

    try:
        with ib_connection(host=args.host, port=args.port, client_id=args.client_id) as ib:
            positions = fetch_open_positions(ib, account=args.account)
            if not positions:
                log.info("Keine offenen Positionen gefunden — Snapshot wird trotzdem geschrieben (leer).")
            greeks_by_con_id = fetch_greeks_for_positions(ib, positions)
    except ConnectionRefusedError as e:
        log.error(str(e))
        return 1

    health_flags = run_health_checks(
        positions, greeks_by_con_id,
        dte_warning_threshold_days=args.dte_warning_days,
        delta_warning_threshold=args.delta_warning,
    )
    for flag in health_flags:
        log.warning(f"[{flag.flag_type}] {flag.message}")

    export_snapshot(positions, greeks_by_con_id, output_path, health_flags=health_flags)
    return 0


if __name__ == "__main__":
    sys.exit(main())
