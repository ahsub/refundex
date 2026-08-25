"""broker — On-Demand-Live-Anbindung an CapTrader/IBKR via IB Gateway.

Deckt die in DATENMODELL_JOURNAL.md § 6 dokumentierte Lücke ab: offene
Positionen inkl. Live-Greeks, als Ergänzung zu ko-journal.js (das nur
abgeschlossene Trades aus Flex-XML verarbeitet).

Architektur-Entscheidung (24.08.2026): on-demand, kein Dauerbetrieb,
lokal auf Axels eigenem Rechner. Bewusst NICHT in ko-journal.js/
localStorage verdrahtet — reine JSON-Export-Funktion, Integration ist
ein späterer, separater Schritt.
"""

__version__ = "0.1.0"
