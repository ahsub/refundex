"""
verlusttoepfe.py — Verlustverrechnung und Zeilenwerte der Anlage KAP (ab 2025)
Zwei Töpfe nach § 20 Abs. 6 EStG: allgemein (inkl. Termingeschäfte) und Aktien.
Die frühere 20.000-EUR-Grenze ist durch das JStG 2024 entfallen.

Aktienverluste (§ 20 Abs. 6 Satz 4 EStG): Das BVerfG hat die Beschränkung auf
Aktiengewinne am 17.11.2026 für verfassungswidrig erklärt (2 BvL 3/21). Sie bleibt
bis zu einer Neuregelung anwendbar, längstens für Erträge bis 31.12.2027.
"""

from dataclasses import dataclass, field
from typing import Optional
import json, os

# ─── Konstanten ───────────────────────────────────────────────────────────────
SPARER_PAUSCHBETRAG = 1_000.0   # § 20 Abs. 9 EStG (je Person)


# ─── Eingabe-Kategorien ───────────────────────────────────────────────────────

@dataclass
class KapitaleinkunfteInput:
    """
    Alle Kapitaleinkünfte eines Steuerjahres — aufgeteilt nach Töpfen.
    Werte in EUR. Positiv = Gewinn/Ertrag, Negativ = Verlust.

    Befüllung durch die anderen Engine-Module:
      fifo_fx.py     → fx_guthaben
      kapmassnm.py   → sachausch_km, gl_km
      stillhalter    → stillhalter_praemien, stillhalter_glatt
      aktien_fifo.py → aktien_gewinne, aktien_verluste  (⬜ geplant)
      termingesch.py → termin_gewinne, termin_verluste   (⬜ geplant)
      vorabpauschale → vorabpauschale_steuerpflichtig
    """
    steuerjahr: int

    # ── TOPF 1: Allgemein ────────────────────────────────────────────────────
    # Stillhaltergeschäfte (§ 20 Abs. 1 Nr. 11)
    stillhalter_praemien:   float = 0.0   # Eingenommene Prämien (positiv)
    stillhalter_glatt:      float = 0.0   # Glattstellungskosten (negativ)

    # Dividenden (§ 20 Abs. 1 Nr. 1)
    dividenden:             float = 0.0   # Brutto (positiv)

    # Zinsen + Wertpapierleihe (§ 20 Abs. 1 Nr. 7)
    zinsen:                 float = 0.0   # Guthabenzinsen (positiv)
    syep:                   float = 0.0   # Wertpapierleihe (positiv)

    # FX-Guthaben (§ 20 Abs. 2 Nr. 7)
    fx_gewinne:             float = 0.0   # Aus FX-FIFO (positiv)
    fx_verluste:            float = 0.0   # Aus FX-FIFO (negativ)

    # Kapitalmaßnahmen (§ 20 Abs. 4a)
    km_sachausch:           float = 0.0   # Sachausschüttungen SO (positiv)
    km_gl:                  float = 0.0   # Realisierte G/V aus KM (pos/neg)

    # Zertifikate/Knock-Outs (§ 20 Abs. 2 Nr. 1) — Topf 1!
    zertifikate_gewinne:    float = 0.0   # ⬜ noch nicht implementiert
    zertifikate_verluste:   float = 0.0   # ⬜ noch nicht implementiert

    # ── TOPF 2: Aktien ───────────────────────────────────────────────────────
    aktien_gewinne:         float = 0.0   # ⬜ aktien_fifo.py (geplant)
    aktien_verluste:        float = 0.0   # ⬜ aktien_fifo.py (geplant)

    # ── TOPF 3: Termingeschäfte ──────────────────────────────────────────────
    termin_gewinne:         float = 0.0   # CFD/Long-Opt/Fut Gewinne ⬜
    termin_verluste:        float = 0.0   # CFD/Long-Opt/Fut Verluste ⬜

    # ── Vorabpauschale (KAP-INV, separat) ────────────────────────────────────
    vorabpauschale_stpfl:   float = 0.0   # vorabpauschale.py (nach TFS)

    # ── Anrechenbare Quellensteuer ────────────────────────────────────────────
    quellensteuer_anr:      float = 0.0   # DBA-begrenzt, KAP Zeile 41

    # ── Sollzinsen (NICHT abzugsfähig) ───────────────────────────────────────
    sollzinsen:             float = 0.0   # § 20 Abs. 9 — dokumentieren, nicht abziehen

    @property
    def stillhalter_netto(self):
        return self.stillhalter_praemien + self.stillhalter_glatt

    @property
    def topf1_brutto_positiv(self):
        """Alle positiven Bestandteile Topf 1"""
        return (self.stillhalter_praemien
                + self.dividenden
                + self.zinsen + self.syep
                + self.fx_gewinne
                + self.km_sachausch
                + max(0, self.km_gl)
                + self.zertifikate_gewinne)

    @property
    def topf1_brutto_negativ(self):
        """Alle negativen Bestandteile Topf 1"""
        return (self.stillhalter_glatt
                + self.fx_verluste
                + min(0, self.km_gl)
                + self.zertifikate_verluste)

    @property
    def topf1_netto(self):
        return self.topf1_brutto_positiv + self.topf1_brutto_negativ

    @property
    def topf2_netto(self):
        return self.aktien_gewinne + self.aktien_verluste

    @property
    def topf3_netto(self):
        return self.termin_gewinne + self.termin_verluste


# ─── Verlustvortrag-Persistenz ────────────────────────────────────────────────

@dataclass
class VerlustvortragState:
    """Jahresübergreifender Verlustvortrag je Topf."""
    allgemein:       float = 0.0   # Topf 1 Vortrag (negativ = Verlust)
    aktien:          float = 0.0   # Topf 2 Vortrag (negativ)
    termingeschaefte: float = 0.0  # Topf 3 Vortrag (negativ)

    def to_dict(self):
        return {
            'allgemein': self.allgemein,
            'aktien': self.aktien,
            'termingeschaefte': self.termingeschaefte,
        }

    @classmethod
    def from_dict(cls, d: dict) -> 'VerlustvortragState':
        return cls(
            allgemein        = float(d.get('allgemein', 0)),
            aktien           = float(d.get('aktien', 0)),
            termingeschaefte = float(d.get('termingeschaefte', 0)),
        )


def lade_verlustvortrag(pfad: str, steuerjahr: int) -> VerlustvortragState:
    """Lädt Verlustvortrag aus JSON-Datei für das Vorjahr."""
    if not os.path.exists(pfad):
        return VerlustvortragState()
    try:
        with open(pfad) as f:
            data = json.load(f)
        vorjahr = str(steuerjahr - 1)
        if vorjahr in data:
            return VerlustvortragState.from_dict(data[vorjahr])
    except (json.JSONDecodeError, KeyError):
        pass
    return VerlustvortragState()


def speichere_verlustvortrag(pfad: str, steuerjahr: int,
                              vortrag: VerlustvortragState):
    """Speichert neuen Verlustvortrag ins JSON-File."""
    data = {}
    if os.path.exists(pfad):
        try:
            with open(pfad) as f:
                data = json.load(f)
        except json.JSONDecodeError:
            pass
    data[str(steuerjahr)] = vortrag.to_dict()
    with open(pfad, 'w') as f:
        json.dump(data, f, indent=2)


# ─── Ergebnis-Struktur ────────────────────────────────────────────────────────

@dataclass
class VerlusttoepfeErgebnis:
    """
    Steuerliches Endergebnis nach Verlustverrechnung.
    Enthält alle KAP-Zeilen-Werte und den neuen Verlustvortrag.
    """
    steuerjahr: int

    # ── KAP-Zeilen (Eingabe ins Steuerformular) ───────────────────────────────
    kap_z19:  float = 0.0   # Ausländische Kapitalerträge (Topf 1 + Termin)
    kap_z20:  float = 0.0   # Aktiengewinne (Topf 2)
    kap_z22:  float = 0.0   # Verluste in Z19 (ohne Aktien) — absolut!
    kap_z23:  float = 0.0   # Aktienverluste — absolut!
    kap_z41:  float = 0.0   # Anrechenbare Quellensteuer

    # ── Sparer-Pauschbetrag ───────────────────────────────────────────────────
    sparer_einzel:    float = SPARER_PAUSCHBETRAG
    kap_z19_nach_sparer: float = 0.0
    steuerpflichtig: float = 0.0

    # ── Neuer Verlustvortrag (für nächstes Jahr) ──────────────────────────────
    vortrag_neu: VerlustvortragState = field(
        default_factory=VerlustvortragState)

    # ── Audit-Trail ───────────────────────────────────────────────────────────
    audit: list = field(default_factory=list)

    # ── Warnungen ─────────────────────────────────────────────────────────────
    warnungen: list = field(default_factory=list)


# ─── Hauptberechnung ─────────────────────────────────────────────────────────

def berechne_verlusttoepfe(
        inp: KapitaleinkunfteInput,
        vortrag_vorjahr: Optional[VerlustvortragState] = None,
        sparer_pauschs: float = SPARER_PAUSCHBETRAG,
        ) -> VerlusttoepfeErgebnis:
    """
    Verrechnet alle Kapitaleinkünfte nach den drei Töpfen.

    Zwei Töpfe: allgemein (inkl. Termingeschäfte) und Aktien.
    """
    vv = vortrag_vorjahr or VerlustvortragState()
    erg = VerlusttoepfeErgebnis(steuerjahr=inp.steuerjahr)
    audit = erg.audit

    # Seit JStG 2024 (BGBl. 2024 I Nr. 387) gibt es keinen Termingeschäfte-Topf
    # mehr: § 20 Abs. 6 Satz 5 EStG a.F. ist für alle offenen Fälle gestrichen.
    # Termingewinne und -verluste laufen ohne Obergrenze im allgemeinen Topf.
    topf1_pos = inp.topf1_brutto_positiv + inp.termin_gewinne
    topf1_neg = inp.topf1_brutto_negativ + inp.termin_verluste
    aktien_saldo = inp.aktien_gewinne + inp.aktien_verluste

    # ── Formularwerte: Jahresbeträge OHNE Verlustvorträge ────────────────────
    # Zeile 19 ist der Saldo; die Zeilen 20, 22, 23 sind darin enthalten.
    erg.kap_z19 = topf1_pos + topf1_neg + aktien_saldo
    erg.kap_z20 = inp.aktien_gewinne
    erg.kap_z22 = abs(topf1_neg)
    erg.kap_z23 = abs(inp.aktien_verluste)
    erg.kap_z41 = inp.quellensteuer_anr

    # ── Interne Verlustverrechnung (informativ; das Finanzamt rechnet selbst) ─
    allgemein = topf1_pos + topf1_neg + vv.allgemein + vv.termingeschaefte
    aktien = aktien_saldo + vv.aktien
    if allgemein < 0 < aktien:            # allgemeine Verluste mindern Aktiengewinne
        nutzbar = min(-allgemein, aktien)
        allgemein += nutzbar
        aktien -= nutzbar
    if vv.termingeschaefte < 0:
        erg.warnungen.append(
            'Alter Termingeschäfte-Vortrag wurde dem allgemeinen Topf zugeordnet — '
            'gegen den Feststellungsbescheid prüfen.')
    if aktien_saldo + vv.aktien < 0:
        erg.warnungen.append(
            '§20 Abs. 6 Satz 4: Aktienverluste sind nur mit Aktiengewinnen verrechenbar '
            '(verfassungswidrig lt. BVerfG 2 BvL 3/21, aber bis zur Neuregelung anwendbar, längstens bis 31.12.2027).')
    if inp.steuerjahr > 2027:
        erg.warnungen.append('Aktientopf: Rechtslage ab 2028 prüfen (BVerfG 2 BvL 3/21).')

    erg.sparer_einzel = sparer_pauschs
    erg.steuerpflichtig = max(0.0, max(0, allgemein) + max(0, aktien) - sparer_pauschs)
    erg.kap_z19_nach_sparer = erg.steuerpflichtig
    erg.vortrag_neu = VerlustvortragState(
        allgemein=round(min(0.0, allgemein), 2),
        aktien=round(min(0.0, aktien), 2),
        termingeschaefte=0.0)
    audit.append({'allgemein_positiv': topf1_pos, 'allgemein_negativ': topf1_neg,
                  'aktien_saldo': aktien_saldo, 'vortrag_vorjahr': vv.to_dict(),
                  'vortrag_neu': erg.vortrag_neu.to_dict()})
    return erg


# ─── Formatierung ─────────────────────────────────────────────────────────────

def fmt_eur(v: float) -> str:
    sign = '+' if v >= 0 else '−'
    return f'{sign}{abs(v):,.2f} EUR'.replace(',', 'X').replace('.', ',').replace('X', '.')


def print_kap_uebersicht(erg: VerlusttoepfeErgebnis,
                          einzel: bool = True):
    """Gibt KAP-Zeilen-Übersicht auf der Konsole aus."""
    modus = 'Einzelkonto' if einzel else 'Gemeinschaftskonto (50 %)'
    f = 1.0 if einzel else 0.5

    print(f'\n══ Anlage KAP {erg.steuerjahr} — {modus} ══\n')
    print(f'  Zeile 19  Ausländische Kapitalerträge:  {fmt_eur(erg.kap_z19 * f)}')
    if erg.kap_z20 > 0:
        print(f'  Zeile 20  Kapitalerträge aus Aktien:    {fmt_eur(erg.kap_z20 * f)}')
    print(f'  Zeile 22  Enthaltene Verluste (Z19):    {fmt_eur(erg.kap_z22 * f)}')
    if erg.kap_z23 > 0:
        print(f'  Zeile 23  Aktienverluste:               {fmt_eur(erg.kap_z23 * f)}')
    print(f'  Zeile 41  Anrechenbare Quellensteuer:   {fmt_eur(erg.kap_z41 * f)}')
    print()
    print(f'  Nach Sparer-Pauschbetrag ({fmt_eur(erg.sparer_einzel * f)}):')
    print(f'  Zeile 19  steuerpflichtig:              {fmt_eur(erg.kap_z19_nach_sparer * f)}')

    if erg.vortrag_neu.allgemein < -0.01 or \
       erg.vortrag_neu.aktien < -0.01 or \
       erg.vortrag_neu.termingeschaefte < -0.01:
        print()
        print('  Verlustvortrag ins nächste Jahr:')
        if erg.vortrag_neu.allgemein < -0.01:
            print(f'     Allgemein:           {fmt_eur(erg.vortrag_neu.allgemein)}')
        if erg.vortrag_neu.aktien < -0.01:
            print(f'     Aktien:              {fmt_eur(erg.vortrag_neu.aktien)}')
        if erg.vortrag_neu.termingeschaefte < -0.01:
            print(f'     Termingeschäfte:     {fmt_eur(erg.vortrag_neu.termingeschaefte)}')

    if erg.warnungen:
        print()
        for w in erg.warnungen:
            print(f'  ⚠️  {w}')
