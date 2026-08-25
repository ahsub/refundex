"""
broker/connection.py — Verbindungsaufbau zu IB Gateway (On-Demand)
====================================================================
Architektur-Entscheidung (24.08.2026, UIQ-Übergabe): kein IBC, kein
Dauerbetrieb, kein VPS. On-Demand: Axel startet IB Gateway lokal, loggt
sich normal ein (inkl. 2FA), das Skript verbindet sich für die Dauer
eines Laufs und trennt sich danach wieder.

Bibliothek: ib_async (aktiv gepflegter Nachfolger von ib_insync, das
seit dem Tod des Maintainers archiviert ist). API-Signaturen gegen
ib_async 2.1.0 verifiziert (24.08.2026).

Port-Konvention (Standard IBKR/CapTrader):
  7497 = TWS Paper Trading      7496 = TWS Live
  4002 = IB Gateway Paper       4001 = IB Gateway Live
Da hier explizit "IB Gateway" (nicht volles TWS) beschlossen wurde,
Default = 4001 (Live). Paper-Trading-Port als Parameter überschreibbar.
"""

from __future__ import annotations

import logging
from contextlib import contextmanager
from typing import Iterator

from ib_async import IB

log = logging.getLogger(__name__)

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT_LIVE = 4001
DEFAULT_PORT_PAPER = 4002
DEFAULT_CLIENT_ID = 7  # beliebig, muss nur pro gleichzeitiger Verbindung eindeutig sein


@contextmanager
def ib_connection(
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT_LIVE,
    client_id: int = DEFAULT_CLIENT_ID,
    timeout: float = 10.0,
    readonly: bool = True,
) -> Iterator[IB]:
    """Context-Manager für eine On-Demand-Verbindung zu IB Gateway.

    readonly=True per Default — dieses Skript liest nur (Positionen,
    Kurse, Greeks), platziert keine Orders. Bewusste Sicherheitsbremse,
    kein versehentliches Order-Placement durch einen späteren Bug hier.

    Nutzung:
        with ib_connection() as ib:
            positions = ib.positions()

    Wirft ConnectionRefusedError mit einer verständlichen Meldung, falls
    IB Gateway nicht läuft — Axel muss es vorher manuell starten und
    einloggen (On-Demand-Prinzip, kein automatischer Start).
    """
    ib = IB()
    try:
        log.info(f"Verbinde zu IB Gateway ({host}:{port}, clientId={client_id})...")
        ib.connect(host=host, port=port, clientId=client_id, timeout=timeout, readonly=readonly)
        log.info(f"Verbunden. Accounts: {ib.managedAccounts()}")
        yield ib
    except (ConnectionRefusedError, TimeoutError, OSError) as e:
        raise ConnectionRefusedError(
            f"Konnte nicht zu IB Gateway verbinden ({host}:{port}). "
            f"Läuft IB Gateway und bist du eingeloggt? Original-Fehler: {e}"
        ) from e
    finally:
        if ib.isConnected():
            ib.disconnect()
            log.info("Verbindung zu IB Gateway getrennt.")
