"""
broker/greeks.py — Live-Greeks für offene Optionspositionen
====================================================================
Nutzt ib.reqTickers() (blockierend, Snapshot) statt reqMktData()-
Streaming — passt zum On-Demand-Prinzip (ein Lauf, ein Snapshot, keine
offene Subscription, die explizit wieder gecancelt werden müsste).

Greeks-Quelle: Ticker.modelGreeks (von IBKR modellberechnet, nicht aus
Bid/Ask abgeleitet — Standardverhalten bei reqTickers() für OPT-Contracts,
kein zusätzlicher genericTickList-Parameter nötig).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Optional

from ib_async import IB

from .positions import OpenPosition

log = logging.getLogger(__name__)


@dataclass
class Greeks:
    delta: Optional[float]
    gamma: Optional[float]
    vega: Optional[float]
    theta: Optional[float]
    implied_vol: Optional[float]
    option_price: Optional[float]  # modellierter Optionspreis (aus derselben Berechnung)
    underlying_price: Optional[float]


def fetch_greeks_for_positions(
    ib: IB, positions: list[OpenPosition]
) -> dict[int, Greeks]:
    """Live-Greeks für alle Optionspositionen abrufen.

    Rückgabe: {con_id: Greeks} — nur für Positionen mit sec_type == "OPT".
    Aktienpositionen brauchen keine Greeks, werden hier ausgelassen (nicht
    mit leeren/None-Greeks-Objekten aufgefüllt — hält den Rückgabewert
    ehrlich: kein Eintrag heißt "nicht zutreffend", nicht "Abruf fehlgeschlagen").

    Positionen ohne modelGreeks nach dem Snapshot (z.B. Kontrakt gerade
    verfallen, Markt geschlossen ohne Modellberechnung verfügbar) werden
    geloggt und ausgelassen statt stillschweigend mit None-Werten befüllt.
    """
    option_positions = [p for p in positions if p.sec_type == "OPT" and p._contract is not None]
    if not option_positions:
        log.info("Keine Optionspositionen — keine Greeks abzurufen.")
        return {}

    contracts = [p._contract for p in option_positions]
    log.info(f"Fordere Live-Snapshot-Ticker für {len(contracts)} Optionskontrakte an...")

    # qualifyContracts stellt sicher, dass Exchange/conId vollständig sind —
    # Positions-Contracts SOLLTEN das bereits sein, aber sicher ist sicher,
    # bevor ein teurer reqTickers()-Aufruf mangels Exchange leer zurückkommt.
    ib.qualifyContracts(*contracts)

    tickers = ib.reqTickers(*contracts)
    log.info(f"{len(tickers)} Ticker erhalten.")

    result: dict[int, Greeks] = {}
    for ticker in tickers:
        con_id = ticker.contract.conId
        mg = ticker.modelGreeks
        if mg is None:
            log.warning(
                f"Keine modelGreeks für conId={con_id} "
                f"({ticker.contract.symbol} {ticker.contract.lastTradeDateOrContractMonth} "
                f"{ticker.contract.strike}{ticker.contract.right}) — ausgelassen."
            )
            continue

        result[con_id] = Greeks(
            delta=mg.delta,
            gamma=mg.gamma,
            vega=mg.vega,
            theta=mg.theta,
            implied_vol=mg.impliedVol,
            option_price=mg.optPrice,
            underlying_price=mg.undPrice,
        )

    return result
