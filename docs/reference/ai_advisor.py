#!/usr/bin/env python3
"""
ai_advisor.py — KI-gestützter Options-Advisor für UIQ.

Version: 1.0.1
Datum: August 2026

SSOT-Prinzip: Liest Marktregime und Makrodaten ausschließlich aus dem Aggregator (MSE).

════════════════════════════════════════════════════════════════════════════
HERKUNFTS-HINWEIS (24.08.2026)

Gerettet aus dem Repo `ahsub/ibkr-tax-tool` (dort: src/ai_advisor.py),
BEVOR dieses Repo als redundant zu Refundex gelöscht wurde. Grund für die
Löschung: ibkr-tax-tool duplizierte weitgehend bereits vorhandene, weiter
fortgeschrittene und gegen echte PWC-Steuerbescheinigungen (2023-2025)
validierte Refundex-Funktionalität (Flex-Parsing, FIFO, Reporting).

Diese Datei war die Ausnahme — eine funktionsfähige (nicht nur spezifizierte)
Implementierung eines KI-Options-Beraters, die es in Refundex noch nicht gab.

STATUS: Reine Referenz, NICHT verdrahtet, NICHT Teil der laufenden App.

Bezug zu ROADMAP.md Punkt 2.12 ("OptionsCoach + OptionsDoktor — KI
Options-Coaching", SUITE.md Backlog Nr. 37): Diese Datei deckt einen Teil
des dort spezifizierten "OptionsCoach"-Modus (prospektiv, vor Trade-
Eröffnung) ab. Punkt 2.12 hat einen bewussten Trigger "nach 01.10.2026"
(Track Record muss erst reif sein) — diese Datei liegt bis dahin nur als
Kopf-vorsprung-Referenz hier, wird NICHT vorab aktiviert oder verdrahtet.

Bekannter Wartungspunkt bei Aktivierung: nutzt den Modellstring
"claude-sonnet-4-6" (Zeile in _call_anthropic_api) — das ist kein aktuell
gültiger Modellname mehr und müsste vor Inbetriebnahme aktualisiert werden.

Ursprüngliche Datei unverändert übernommen (nur dieser Header ergänzt).
════════════════════════════════════════════════════════════════════════════
"""

import sys
import os
from pathlib import Path

_PROJECT_ROOT = Path(__file__).parent.parent
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

try:
    from dotenv import load_dotenv
    env_path = _PROJECT_ROOT / '.env'
    if env_path.exists():
        load_dotenv(env_path)
        print(f"✅ .env geladen von: {env_path}")
except ImportError:
    pass

import json
import logging
from datetime import datetime
from typing import Dict, List, Any, Optional
from dataclasses import dataclass, asdict

from src.options_strategies import STRATEGIES, get_strategies_for_regime

logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(message)s')
log = logging.getLogger(__name__)

try:
    import requests
    REQUESTS_AVAILABLE = True
except ImportError:
    REQUESTS_AVAILABLE = False
    log.warning("requests nicht installiert.")

@dataclass
class UnderlyingData:
    symbol: str
    price: float
    iv_rank: float
    rsi: float
    regime: str
    score: float
    sector: str
    volume: int
    options_volume: int
    earnings_in_days: Optional[int] = None
    hvp: Optional[float] = None
    dist_to_avwap: Optional[float] = None

class AIAdvisor:
    def __init__(self, api_key: Optional[str] = None):
        self.api_key = api_key or os.environ.get("ANTHROPIC_API_KEY")
        if self.api_key:
            log.info(f"✅ API-Key gefunden (Länge: {len(self.api_key)})")
        else:
            log.warning("❌ Kein API-Key gefunden – Fallback-Modus")

        self.history: List[Dict] = []
        self.uIQ_data: Optional[Dict] = None
        self.regime: str = "UNKNOWN"
        self.regime_history: List[str] = []
        self.transition_vector: str = "STABLE"
        self.market_data: Optional[Dict] = None

    def load_market_data_from_kv(self, kv_json_path: Path) -> Dict:
        try:
            with open(kv_json_path, 'r') as f:
                self.uIQ_data = json.load(f)

            self.regime = self.uIQ_data.get("regimeUsed", "UNKNOWN")
            mse_history = self.uIQ_data.get("market", {}).get("mseHistory", {})
            self.regime_history = mse_history.get("regimeLabels", [])
            self.transition_vector = mse_history.get("transitionVector", "STABLE")
            self.market_data = {
                "vix": mse_history.get("vix", [None])[-1] if mse_history.get("vix") else None,
                "vix_ratio": mse_history.get("vixRatio", [None])[-1] if mse_history.get("vixRatio") else None,
                "skew": mse_history.get("skew", [None])[-1] if mse_history.get("skew") else None,
            }

            log.info(f"✅ SSOT: Regime geladen: {self.regime} (Vector: {self.transition_vector})")
            log.info(f"   Historie: {len(self.regime_history)} Tage")
            log.info(f"   VIX: {self.market_data.get('vix')} | Ratio: {self.market_data.get('vix_ratio')}")
            return self.uIQ_data

        except Exception as e:
            log.error(f"Fehler beim Laden der KV-Daten: {e}")
            self.regime = "UNKNOWN"
            return {}

    def get_current_regime(self) -> str:
        return self.regime

    def get_regime_history(self) -> List[str]:
        return self.regime_history

    def get_transition_vector(self) -> str:
        return self.transition_vector

    def get_market_data(self) -> Dict:
        return self.market_data or {}

    def _build_analysis_context(self, underlying_data: UnderlyingData) -> Dict[str, Any]:
        suitable_strategies = get_strategies_for_regime(self.regime)

        context = {
            "market_regime": self.regime,
            "transition_vector": self.transition_vector,
            "regime_history": self.regime_history[-5:],
            "market_data": self.market_data,
            "underlying": {
                "symbol": underlying_data.symbol,
                "price": underlying_data.price,
                "iv_rank": underlying_data.iv_rank,
                "rsi": underlying_data.rsi,
                "score": underlying_data.score,
                "sector": underlying_data.sector,
                "volume": underlying_data.volume,
                "options_volume": underlying_data.options_volume,
                "earnings_in_days": underlying_data.earnings_in_days,
                "hvp": underlying_data.hvp,
                "dist_to_avwap": underlying_data.dist_to_avwap,
            },
            "suitable_strategies": suitable_strategies,
            "strategy_rules": {name: asdict(STRATEGIES[name]) for name in suitable_strategies},
            "timestamp": datetime.now().isoformat(),
        }
        return context

    def _build_prompt(self, context: Dict[str, Any]) -> str:
        prompt = f"""
# AUFGABE
Erstelle eine präzise Optionsstrategie-Empfehlung für {context['underlying']['symbol']}.

# REGELN (STRENG EINZUHALTEN)
1. **Keine Halluzination:** Verwende NUR die unten aufgeführten Daten.
2. **Kein eigenes Regime:** Regime ist {context['market_regime']}.
3. **Transition-Kontext:** {context['transition_vector']}.
4. **Konkrete Empfehlung:** Strategie, Strike, DTE.
5. **Handlungsempfehlung:** OPEN, WAIT oder PASS.

# MARKTDATEN (SSOT)
- Regime: {context['market_regime']}
- Transition: {context['transition_vector']}
- Historie (letzte 5): {context['regime_history']}
- VIX: {context['market_data'].get('vix', 'n/v')}
- VIX3M/VIX: {context['market_data'].get('vix_ratio', 'n/v')}

# UNDERLYING
- Symbol: {context['underlying']['symbol']}
- Kurs: {context['underlying']['price']:.2f} USD
- IV Rank: {context['underlying']['iv_rank']:.1f}%
- RSI: {context['underlying']['rsi']:.1f}
- UIQ Score: {context['underlying']['score']:.1f}
- Sektor: {context['underlying']['sector']}
- Earnings in {context['underlying']['earnings_in_days'] or 'n/v'} Tagen
- HVP: {context['underlying']['hvp'] or 'n/v'}
- Abstand AVWAP: {context['underlying']['dist_to_avwap'] or 'n/v'}%

# GEEIGNETE STRATEGIEN (basierend auf Regime)
{json.dumps(context['suitable_strategies'], indent=2)}

# AUSGABE (NUR JSON – KEIN MARKDOWN)
{{
  "strategy": "STRATEGIE_NAME",
  "strike": FLOAT,
  "expiry_dte": INTEGER,
  "max_profit": FLOAT,
  "max_loss": FLOAT,
  "risk_reward_ratio": FLOAT,
  "justification": "STRING (max. 3 Sätze)",
  "risk_assessment": "STRING",
  "action": "OPEN/WAIT/PASS"
}}
"""
        return prompt

    def get_recommendation(self, underlying_data: UnderlyingData) -> Dict[str, Any]:
        if not self.api_key:
            log.warning("Kein API-Key vorhanden.")
            return self._fallback_recommendation(underlying_data, "Kein API-Key")

        if self.regime == "UNKNOWN":
            log.warning("Kein SSOT-Regime.")
            return self._fallback_recommendation(underlying_data, "Kein SSOT-Regime")

        context = self._build_analysis_context(underlying_data)
        prompt = self._build_prompt(context)

        try:
            response = self._call_anthropic_api(prompt)
            recommendation = self._parse_response(response, underlying_data.symbol)
            self.history.append(recommendation)
            return recommendation
        except Exception as e:
            log.error(f"Fehler bei KI-Anfrage: {e}")
            return self._fallback_recommendation(underlying_data, f"API-Fehler: {e}")

    def _call_anthropic_api(self, prompt: str) -> Dict:
        if not REQUESTS_AVAILABLE:
            return {"error": "requests not installed"}

        url = "https://api.anthropic.com/v1/messages"
        headers = {
            "x-api-key": self.api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        payload = {
            "model": "claude-sonnet-4-6",
            "max_tokens": 1024,
            "messages": [{"role": "user", "content": prompt}],
        }

        log.info(f"📤 Sende Anfrage an Anthropic API...")
        response = requests.post(url, headers=headers, json=payload, timeout=60)
        response.raise_for_status()
        return response.json()

    def _parse_response(self, response: Dict, symbol: str) -> Dict[str, Any]:
        try:
            content = response.get("content", [{}])[0].get("text", "{}")
            if content.startswith("```json"):
                content = content.replace("```json", "").replace("```", "").strip()
            data = json.loads(content)

            required = ["strategy", "strike", "expiry_dte", "action"]
            for field in required:
                if field not in data:
                    raise ValueError(f"Feld '{field}' fehlt")

            if data["strategy"] not in STRATEGIES:
                data["strategy"] = "CASH_SECURED_PUT"

            return {
                "symbol": symbol,
                "recommendation": data,
                "timestamp": datetime.now().isoformat(),
                "source": "anthropic",
                "regime_used": self.regime,
                "transition_vector": self.transition_vector,
            }
        except Exception as e:
            log.error(f"Parse-Fehler: {e}")
            return self._fallback_recommendation(symbol, f"Parse-Fehler: {e}")

    def _fallback_recommendation(self, underlying_data: UnderlyingData, reason: str = "") -> Dict[str, Any]:
        return {
            "symbol": underlying_data.symbol,
            "recommendation": {
                "strategy": "CASH_SECURED_PUT",
                "strike": round(underlying_data.price * 0.95, 2),
                "expiry_dte": 30,
                "max_profit": 0.0,
                "max_loss": round(underlying_data.price * 0.95, 2),
                "risk_reward_ratio": 0.0,
                "justification": f"Fallback: {reason or 'KI nicht verfügbar'}",
                "risk_assessment": "Unbekannt – konservative Haltung",
                "action": "PASS",
            },
            "timestamp": datetime.now().isoformat(),
            "source": "fallback",
            "regime_used": self.regime,
            "transition_vector": self.transition_vector,
        }

def main():
    import argparse
    parser = argparse.ArgumentParser(description='KI-Advisor Test')
    parser.add_argument('--kv-data', '-k', default='reports/aggregator_analysis.json',
                        help='Pfad zur KV-Daten-JSON')
    args = parser.parse_args()

    test_underlying = UnderlyingData(
        symbol="NVDA",
        price=120.00,
        iv_rank=65,
        rsi=62,
        regime="BULL_QUIET",
        score=75,
        sector="Semiconductors",
        volume=25000000,
        options_volume=125000,
        earnings_in_days=8,
        hvp=45,
        dist_to_avwap=2.5
    )

    advisor = AIAdvisor()

    print("\n" + "=" * 60)
    print("📊 KI-Advisor Test – SSOT-Integration")
    print("=" * 60)

    advisor.load_market_data_from_kv(Path(args.kv_data))

    print(f"Regime: {advisor.get_current_regime()}")
    print(f"Transition: {advisor.get_transition_vector()}")
    print(f"Regime-Historie: {advisor.get_regime_history()[-5:]}")
    print("=" * 60)

    recommendation = advisor.get_recommendation(test_underlying)
    print(json.dumps(recommendation, indent=2))

if __name__ == "__main__":
    main()
