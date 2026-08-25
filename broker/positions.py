"""
broker/positions.py — Offene Positionen abrufen
====================================================================
Genau die Lücke aus DATENMODELL_JOURNAL.md § 6: "Offene Positionen
werden nicht als Journal-Einträge behandelt" — ko-journal.js (Refundex)
deckt nur ABGESCHLOSSENE Trades aus Flex-XML ab. Dieses Modul liefert
den Gegenpart: was ist JETZT offen.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Optional

from ib_async import IB, Contract, Position

log = logging.getLogger(__name__)


@dataclass
class OpenPosition:
    """Einfache, serialisierbare Repräsentation einer offenen Position.

    Bewusst getrennt von ib_async.Position/Contract (die sind reich, aber
    nicht ohne Weiteres JSON-serialisierbar und an die Bibliothek gebunden —
    dieses schlanke DTO ist das, was broker/export.py tatsächlich schreibt).
    """

    account: str
    symbol: str
    sec_type: str  # "STK" | "OPT" | ...
    position: float  # positiv = long, negativ = short
    avg_cost: float
    currency: str

    # Nur bei Optionen (sec_type == "OPT") befüllt:
    right: Optional[str] = None  # "C" | "P"
    strike: Optional[float] = None
    expiry: Optional[str] = None  # YYYYMMDD (IBKR-Format, unverändert übernommen)
    multiplier: Optional[str] = None
    underlying: Optional[str] = None

    # Live-Daten (von broker/greeks.py nachträglich befüllt, hier None)
    con_id: int = 0
    _contract: Contract = field(default=None, repr=False, compare=False)  # für greeks.py


def fetch_open_positions(ib: IB, account: str = "") -> list[OpenPosition]:
    """Alle offenen Positionen abrufen (blockierend, ib.positions()).

    account: leer = alle Accounts (falls mehrere unter demselben Login).
    """
    raw_positions: list[Position] = ib.positions(account=account)
    log.info(f"{len(raw_positions)} offene Positionen von IB Gateway erhalten.")

    result: list[OpenPosition] = []
    for p in raw_positions:
        c = p.contract
        is_option = c.secType == "OPT"

        result.append(
            OpenPosition(
                account=p.account,
                symbol=c.symbol,
                sec_type=c.secType,
                position=p.position,
                avg_cost=p.avgCost,
                currency=c.currency,
                right=c.right if is_option else None,
                strike=c.strike if is_option else None,
                expiry=c.lastTradeDateOrContractMonth if is_option else None,
                multiplier=c.multiplier if is_option else None,
                underlying=c.symbol if is_option else None,  # bei OPT-Contracts ist .symbol bereits der Underlying-Ticker
                con_id=c.conId,
                _contract=c,
            )
        )

    return result
