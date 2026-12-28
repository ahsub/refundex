"""
config.py — Refundex Engine Konfiguration
Pfade und Parameter hier anpassen, nicht in den Engine-Modulen.
"""
import os

# ── Steuerjahr ────────────────────────────────────────────────────────────────
STEUERJAHR = 2025
KONTO_ID   = os.environ.get('REFUNDEX_KONTO', '')   # leer = aus der XML-Datei; nie echte Nummer committen

# ── XML-Dateipfade (IBKR Flex Query Exporte) ─────────────────────────────────
# Mindestens 3 Jahre für korrekten FIFO-Stack (Vorjahresdaten für offene Positionen)
BASE_DIR = os.path.dirname(os.path.abspath(__file__))

XML_PFADE = [
    os.path.join(BASE_DIR, 'data', 'Steuerauswertung_2023.xml'),   # ältestes Jahr
    os.path.join(BASE_DIR, 'data', 'Steuerauswertung_2024.xml'),   # Vorjahr
    os.path.join(BASE_DIR, 'data', 'Steuerauswertung_2025.xml'),   # Steuerjahr
    os.path.join(BASE_DIR, 'data', 'Steuerauswertung_2026.xml'),   # Folgejahr (optional: Steuererstattungen)
]

# ── Output-Verzeichnis ────────────────────────────────────────────────────────
OUTPUT_DIR = os.path.join(BASE_DIR, 'output')

# ── Sparer-Pauschbetrag ───────────────────────────────────────────────────────
SPARER_PAUSCHBETRAG = 1000.0   # EUR je Person (2025: 1.000 EUR)

# ── Anrechenbare Quellensteuer auf Dividenden ─────────────────────────────────
# Mit DBA: Spalte „anrechenbar“ der BZSt-Übersicht, Stand 01.01.2024.
# IE, NO, GB: 0, weil Ermäßigungsanspruch im Quellenstaat besteht bzw. keine Steuer anfällt.
# Muss mit QST_HOECHSTSATZ in modules/ko-flex.js übereinstimmen (tests/test_kap.mjs).
DBA_SAETZE = {
    'US': 0.15, 'DK': 0.15, 'NL': 0.15, 'CH': 0.15, 'SE': 0.15, 'FI': 0.15, 'AT': 0.15,
    'BE': 0.15, 'ES': 0.15, 'IT': 0.15, 'PL': 0.15, 'JP': 0.15, 'CA': 0.15, 'PT': 0.15,
    'LU': 0.15, 'AU': 0.15, 'FR': 0.128, 'IE': 0.0, 'NO': 0.0, 'GB': 0.0, 'DE': 0.0,
}
# Ohne DBA: § 32d Abs. 5 Satz 1 EStG, gezahlte Steuer bis 25 % des einzelnen Ertrags
OHNE_DBA = {'BR': 0.25}

# ── Ländernamen für Report ────────────────────────────────────────────────────
LAENDER = {
    'US': '🇺🇸 USA',
    'GB': '🇬🇧 Großbritannien',
    'BR': '🇧🇷 Brasilien',
    'DK': '🇩🇰 Dänemark',
    'SE': '🇸🇪 Schweden',
    'NL': '🇳🇱 Niederlande',
    'DE': '🇩🇪 Deutschland',
    'IE': '🇮🇪 Irland',
}

# ── Kontoinhaber ──────────────────────────────────────────────────────────────
PERSONEN = int(os.environ.get('REFUNDEX_PERSONEN', '1'))   # 2 = Gemeinschaftskonto
