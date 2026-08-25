"""
broker/health.py — Regelbasierte Health-Checks für offene Optionspositionen
====================================================================
Bewusst rein deterministisch, keine KI — deckt sich mit keiner der
ROADMAP-2.12-Punkte (OptionsCoach/-Doktor, Trigger "nach 01.10.2026"),
weil hier keine KI-Bewertung stattfindet, nur feste Schwellenwert-Regeln.
Kann also unabhängig vom Oktober-Gate genutzt werden.

Zwei Checks, beide aus der Options-Doktor-Recherche vom 23.08.2026
(Friedenheim/Sinclair) bzw. gängiger Praxis:
  - DTE-Warnung: Standard-"21-Tage-Regel" — unter 21 Tagen Restlaufzeit
    steigt das Gamma-Risiko überproportional, viele Trader schließen/
    rollen ab diesem Punkt.
  - Delta-Warnung: Wenn das aktuelle Delta deutlich höher liegt als beim
    typischen Einstiegsbereich (0,15-0,30 für die meisten Short-Options-
    Strategien), ist die Position weiter Richtung ITM gelaufen als
    ursprünglich beabsichtigt — Signal zum genaueren Hinschauen, nicht
    automatisch "handeln".

WICHTIG: Diese Schwellenwerte sind gängige Heuristiken, keine für Axels
konkrete Strategie individuell kalibrierten Werte — als Parameter mit
sinnvollen Defaults ausgelegt, nicht hartkodiert vergraben.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from typing import Optional

from .greeks import Greeks
from .positions import OpenPosition

DEFAULT_DTE_WARNING_THRESHOLD = 21  # Tage
DEFAULT_DELTA_WARNING_THRESHOLD = 0.40  # |Delta|


@dataclass
class HealthFlag:
    con_id: int
    symbol: str
    flag_type: str  # "dte_warning" | "delta_warning"
    message: str


def _parse_ibkr_expiry(expiry: str) -> Optional[date]:
    """IBKR-Format YYYYMMDD (z.B. '20260918') -> date. None bei ungültigem Format."""
    try:
        return datetime.strptime(expiry, "%Y%m%d").date()
    except (ValueError, TypeError):
        return None


def check_dte(
    position: OpenPosition,
    today: Optional[date] = None,
    warning_threshold_days: int = DEFAULT_DTE_WARNING_THRESHOLD,
) -> Optional[HealthFlag]:
    """DTE-Warnung, falls Restlaufzeit <= warning_threshold_days.

    Gibt None zurück, wenn keine Option (kein expiry) oder Restlaufzeit
    noch komfortabel ist — kein Flag heißt "kein Warnbedarf erkannt",
    nicht "geprüft und für unproblematisch befunden" (reine Heuristik).
    """
    if position.sec_type != "OPT" or not position.expiry:
        return None

    expiry_date = _parse_ibkr_expiry(position.expiry)
    if expiry_date is None:
        return None

    reference_date = today or date.today()
    dte = (expiry_date - reference_date).days

    if dte <= warning_threshold_days:
        return HealthFlag(
            con_id=position.con_id,
            symbol=position.symbol,
            flag_type="dte_warning",
            message=(
                f"{position.symbol} {position.right}{position.strike:g} "
                f"läuft in {dte} Tagen ab ({position.expiry}) — "
                f"unter der {warning_threshold_days}-Tage-Schwelle."
            ),
        )
    return None


def check_delta(
    position: OpenPosition,
    greeks: Optional[Greeks],
    warning_threshold: float = DEFAULT_DELTA_WARNING_THRESHOLD,
) -> Optional[HealthFlag]:
    """Delta-Warnung, falls |Delta| >= warning_threshold.

    Braucht die zugehörigen Greeks (aus broker/greeks.py) — ohne Greeks
    (z.B. modelGreeks war None) kein Flag, kein falsches "unauffällig".
    """
    if position.sec_type != "OPT" or greeks is None or greeks.delta is None:
        return None

    if abs(greeks.delta) >= warning_threshold:
        return HealthFlag(
            con_id=position.con_id,
            symbol=position.symbol,
            flag_type="delta_warning",
            message=(
                f"{position.symbol} {position.right}{position.strike:g} "
                f"hat aktuell Delta {greeks.delta:.2f} — "
                f"Betrag über der {warning_threshold:.2f}-Schwelle, "
                f"Position ist Richtung ITM gelaufen."
            ),
        )
    return None


def run_health_checks(
    positions: list[OpenPosition],
    greeks_by_con_id: dict[int, Greeks],
    today: Optional[date] = None,
    dte_warning_threshold_days: int = DEFAULT_DTE_WARNING_THRESHOLD,
    delta_warning_threshold: float = DEFAULT_DELTA_WARNING_THRESHOLD,
) -> list[HealthFlag]:
    """Beide Checks über alle Positionen laufen lassen, Ergebnisse sammeln."""
    flags: list[HealthFlag] = []
    for p in positions:
        dte_flag = check_dte(p, today=today, warning_threshold_days=dte_warning_threshold_days)
        if dte_flag:
            flags.append(dte_flag)

        delta_flag = check_delta(
            p, greeks_by_con_id.get(p.con_id), warning_threshold=delta_warning_threshold
        )
        if delta_flag:
            flags.append(delta_flag)

    return flags
