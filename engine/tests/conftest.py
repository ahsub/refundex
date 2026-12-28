"""
Importpfad und Testdaten. Tests mit echten IBKR-Dateien laufen nur, wenn
REFUNDEX_TESTDATEN auf einen Ordner mit Steuerauswertung_2023/2024/2025.xml zeigt.
Sonst werden sie übersprungen. Echte Dateien nie ins Repo legen.
"""
import os, sys
import pytest
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

ORDNER = os.environ.get('REFUNDEX_TESTDATEN', '')
XMLS = [os.path.join(ORDNER, f'Steuerauswertung_{j}.xml') for j in (2023, 2024, 2025)]
VORHANDEN = bool(ORDNER) and all(os.path.exists(p) for p in XMLS)
echte_daten = pytest.mark.skipif(not VORHANDEN, reason='REFUNDEX_TESTDATEN nicht gesetzt')
