#!/usr/bin/env python3
"""
options_strategies.py — Optionsstrategien-Regelwerk für den KI-Advisor.

Version: 1.0.0
Datum: August 2026

Enthält Definitionen, Auswahlkriterien und Basisregeln für alle Strategien.
Erweiterbar – neue Strategien können einfach hinzugefügt werden.

════════════════════════════════════════════════════════════════════════════
HERKUNFTS-HINWEIS (24.08.2026)

Gerettet aus dem Repo `ahsub/ibkr-tax-tool` (dort: src/options_strategies.py),
BEVOR dieses Repo als redundant zu Refundex gelöscht wurde (Details s.
Herkunfts-Hinweis in ai_advisor.py, das dieselbe Rettung erfahren hat und
diese Datei importiert).

STATUS: Reine Referenz, NICHT verdrahtet, NICHT Teil der laufenden App.
Bezug: ROADMAP.md Punkt 2.12 ("OptionsCoach + OptionsDoktor"), Trigger
"nach 01.10.2026" — diese Datei wird bis dahin nicht aktiviert.

WICHTIGER KONFLIKT, VOR AKTIVIERUNG ZU KLÄREN (24.08.2026 entdeckt):
Die Regime-Eignungsregeln hier nutzen das MARKTWEITE MSE-Regime
(BULL_QUIET/BULL_FRAGILE/POST_PANIC_REVERSION/STRESS_UNSTABLE, aus
regime_v2) — z. B. gilt Iron Condor hier nur in POST_PANIC_REVERSION als
"optimal", in den anderen drei Regimen als "verboten". Das UIQ-Multi-Leg-
Prefilter (ko-aggregator/market_aggregator.py, calc_multileg_season() +
score_multileg_prefilter(), Stand 24.08.2026) nutzt dagegen eine andere
Logik: VIX-Terminstruktur + SKEW-Perzentil marktweit, plus das PRO-TICKER-
Regime (bull/bear/side/volatile), nicht das MSE-4-Kategorien-Regime. Beide
Systeme kämen für denselben Tag/Ticker teils zu unterschiedlichen Iron-
Condor-Einschätzungen. Muss bewusst aufgelöst werden (welche Logik gilt,
oder wie beide kombiniert werden), bevor diese Datei live geht — nicht
stillschweigend eine Seite überschreiben.

Ursprüngliche Datei unverändert übernommen (nur dieser Header ergänzt).
════════════════════════════════════════════════════════════════════════════
"""

from typing import Dict, List, Any, Optional
from dataclasses import dataclass, field
from enum import Enum

class MarketRegime(Enum):
    """MSE-Regime (aus Aggregator) – SSOT!"""
    BULL_QUIET = "BULL_QUIET"
    BULL_FRAGILE = "BULL_FRAGILE"
    POST_PANIC_REVERSION = "POST_PANIC_REVERSION"
    STRESS_UNSTABLE = "STRESS_UNSTABLE"

@dataclass
class Strategy:
    """Basisklasse für eine Optionsstrategie."""
    name: str
    description: str
    direction: str  # 'bullish', 'bearish', 'neutral'
    risk_profile: str  # 'low', 'medium', 'high'
    capital_requirement: str  # 'low', 'medium', 'high'
    max_profit: str  # 'limited', 'unlimited'
    max_loss: str  # 'limited', 'unlimited'
    optimal_regimes: List[str] = field(default_factory=list)
    forbidden_regimes: List[str] = field(default_factory=list)
    min_iv_rank: int = 0
    max_iv_rank: int = 100
    min_dte: int = 0
    max_dte: int = 365
    min_price: Optional[float] = None
    max_price: Optional[float] = None
    min_volume: Optional[int] = None

# ============================================================================
# Definition aller Strategien mit ihren Regeln
# ============================================================================

STRATEGIES: Dict[str, Strategy] = {
    "CASH_SECURED_PUT": Strategy(
        name="Cash-Secured Put (CSP)",
        description="Verkauf eines Puts, gedeckt durch Cash, um eine Aktie zu einem gewünschten Preis zu kaufen oder Prämie zu vereinnahmen.",
        direction="bullish",
        risk_profile="medium",
        capital_requirement="high",
        max_profit="limited",
        max_loss="high",
        optimal_regimes=["BULL_QUIET", "BULL_FRAGILE", "POST_PANIC_REVERSION"],
        forbidden_regimes=["STRESS_UNSTABLE"],
        min_iv_rank=25,
        max_iv_rank=70,
        min_dte=14,
        max_dte=60,
        min_price=10.0,
    ),
    "COVERED_CALL": Strategy(
        name="Covered Call (CC)",
        description="Verkauf eines Calls auf eine bereits im Bestand befindliche Aktie, um Zusatzeinkommen zu generieren.",
        direction="neutral_bullish",
        risk_profile="low",
        capital_requirement="high",
        max_profit="limited",
        max_loss="limited",
        optimal_regimes=["BULL_QUIET", "BULL_FRAGILE", "POST_PANIC_REVERSION"],
        forbidden_regimes=["STRESS_UNSTABLE"],
        min_iv_rank=20,
        max_iv_rank=60,
        min_dte=14,
        max_dte=45,
        min_price=15.0,
    ),
    "SHORT_STRANGLE": Strategy(
        name="Short Strangle",
        description="Verkauf eines OTM-Puts und eines OTM-Calls auf denselben Basiswert, um von einer seitwärtsbewegung zu profitieren.",
        direction="neutral",
        risk_profile="high",
        capital_requirement="medium",
        max_profit="limited",
        max_loss="unlimited",
        optimal_regimes=["POST_PANIC_REVERSION"],
        forbidden_regimes=["BULL_QUIET", "BULL_FRAGILE", "STRESS_UNSTABLE"],
        min_iv_rank=50,
        max_iv_rank=85,
        min_dte=30,
        max_dte=60,
        min_price=20.0,
    ),
    "IRON_CONDOR": Strategy(
        name="Iron Condor",
        description="Kombination aus einem Bull Put Spread und einem Bear Call Spread. Profitiert von seitwärtsbewegung bei begrenztem Risiko.",
        direction="neutral",
        risk_profile="low_medium",
        capital_requirement="medium",
        max_profit="limited",
        max_loss="limited",
        optimal_regimes=["POST_PANIC_REVERSION"],
        forbidden_regimes=["BULL_QUIET", "BULL_FRAGILE", "STRESS_UNSTABLE"],
        min_iv_rank=40,
        max_iv_rank=75,
        min_dte=30,
        max_dte=60,
        min_price=20.0,
    ),
    "LONG_CALL": Strategy(
        name="Long Call",
        description="Kauf eines Calls, um von einem erwarteten Kursanstieg zu profitieren.",
        direction="bullish",
        risk_profile="medium",
        capital_requirement="low",
        max_profit="unlimited",
        max_loss="limited",
        optimal_regimes=["BULL_QUIET", "BULL_FRAGILE"],
        forbidden_regimes=["STRESS_UNSTABLE", "POST_PANIC_REVERSION"],
        min_iv_rank=10,
        max_iv_rank=50,
        min_dte=30,
        max_dte=90,
        min_price=5.0,
    ),
    "LONG_PUT": Strategy(
        name="Long Put",
        description="Kauf eines Puts, um von einem erwarteten Kursrückgang zu profitieren.",
        direction="bearish",
        risk_profile="medium",
        capital_requirement="low",
        max_profit="unlimited",
        max_loss="limited",
        optimal_regimes=["STRESS_UNSTABLE"],
        forbidden_regimes=["BULL_QUIET", "BULL_FRAGILE"],
        min_iv_rank=10,
        max_iv_rank=50,
        min_dte=30,
        max_dte=90,
        min_price=5.0,
    ),
    "BULL_PUT_SPREAD": Strategy(
        name="Bull Put Spread",
        description="Verkauf eines ATM-Puts und Kauf eines OTM-Puts (Credit Spread). Profitiert von leicht steigenden oder seitwärts laufenden Kursen.",
        direction="bullish",
        risk_profile="medium",
        capital_requirement="medium",
        max_profit="limited",
        max_loss="limited",
        optimal_regimes=["BULL_QUIET", "BULL_FRAGILE", "POST_PANIC_REVERSION"],
        forbidden_regimes=["STRESS_UNSTABLE"],
        min_iv_rank=30,
        max_iv_rank=70,
        min_dte=21,
        max_dte=60,
        min_price=15.0,
    ),
    "BEAR_CALL_SPREAD": Strategy(
        name="Bear Call Spread",
        description="Verkauf eines ATM-Calls und Kauf eines OTM-Calls (Credit Spread). Profitiert von leicht fallenden oder seitwärts laufenden Kursen.",
        direction="bearish",
        risk_profile="medium",
        capital_requirement="medium",
        max_profit="limited",
        max_loss="limited",
        optimal_regimes=["STRESS_UNSTABLE"],
        forbidden_regimes=["BULL_QUIET", "BULL_FRAGILE"],
        min_iv_rank=30,
        max_iv_rank=70,
        min_dte=21,
        max_dte=60,
        min_price=15.0,
    ),
    "SHORT_PUT": Strategy(
        name="Short Put (Naked Put)",
        description="Verkauf eines Puts ohne Cash-Deckung. Höhere Prämie, aber unbegrenztes Risiko bei starkem Kursverfall.",
        direction="bullish",
        risk_profile="high",
        capital_requirement="low",
        max_profit="limited",
        max_loss="unlimited",
        optimal_regimes=["BULL_QUIET"],
        forbidden_regimes=["STRESS_UNSTABLE", "POST_PANIC_REVERSION"],
        min_iv_rank=40,
        max_iv_rank=80,
        min_dte=14,
        max_dte=45,
        min_price=20.0,
    ),
}

def get_strategy_names() -> List[str]:
    """Gibt alle verfügbaren Strategienamen zurück."""
    return list(STRATEGIES.keys())

def get_strategy(strategy_name: str) -> Optional[Strategy]:
    """Gibt eine Strategiedefinition zurück."""
    return STRATEGIES.get(strategy_name)

def get_strategies_for_regime(regime: str) -> List[str]:
    """
    Gibt alle Strategien zurück, die für ein bestimmtes Regime geeignet sind.
    Berücksichtigt auch den Transition-Vektor (wird von außen übergeben).
    """
    suitable = []
    for name, strategy in STRATEGIES.items():
        if regime in strategy.optimal_regimes:
            suitable.append(name)
    return suitable

def get_strategies_by_direction(direction: str) -> List[str]:
    """Gibt alle Strategien mit einer bestimmten Richtung zurück."""
    return [name for name, strategy in STRATEGIES.items() if strategy.direction == direction]

def get_strategies_by_risk(risk_profile: str) -> List[str]:
    """Gibt alle Strategien mit einem bestimmten Risikoprofil zurück."""
    return [name for name, strategy in STRATEGIES.items() if strategy.risk_profile == risk_profile]
