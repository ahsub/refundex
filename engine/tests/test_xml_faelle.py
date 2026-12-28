"""Vollständiger Rechenlauf mit denselben XML-Dateien wie tests/test_kap.mjs."""
import json, os
import pytest
from neuberechnung import berechne

with open(os.path.join(os.path.dirname(__file__), '..', '..', 'tests', 'xml_faelle.json'), encoding='utf-8') as f: FAELLE = json.load(f)


@pytest.mark.parametrize('f', FAELLE, ids=[f['name'] for f in FAELLE])
def test_fall(f, tmp_path):
    pfade = []
    for i, x in enumerate(f['dateien']):
        p = tmp_path / f'{i}.xml'; p.write_text(x); pfade.append(str(p))
    inp, _, fehler, _ = berechne(2025, pfade)
    assert bool(fehler) == f['meldung'], fehler
    if 'soll' in f: assert [inp.stillhalter_praemien, inp.stillhalter_glatt, inp.termin_gewinne, inp.termin_verluste] == pytest.approx(f['soll'])
