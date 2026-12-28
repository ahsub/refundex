// Browser-Rechenlogik ohne Browser prüfen. Aufruf: node --test tests/test_kap.mjs
// Nur erfundene Werte. Fälle A bis E: docs/REVIEW-AUFTRAG-2026-12-28.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DOMParser } from './mini-dom.mjs';
import { berechneAnrechenbareQst as qst, vereinigeQstBuchungen, pruefeOptionsbestand as bestand, rechneOptionen, pruefeAktienbestand, optionenAusDateien, QST_HOECHSTSATZ, QST_OHNE_DBA, parseFlexFile } from '../modules/ko-flex.js';

const html = readFileSync(new URL('../kap.html', import.meta.url), 'utf8');
const fn = name => html.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'))[0];
const lade = (...n) => new Function('loadProfile', 'document', `const round2=n=>Math.round(n*100)/100;${n.map(fn).join('\n')};return {${n.join(',')}}`)(
  () => ({ inhaber1: { kist: 9 }, inhaber2: { kist: 0 } }), { getElementById: () => ({ value: 'joint' }) });
const { teileZeile22, fallbackFromTransactionList, kapZeilen, zaehleInhaber, projiziereErgebnis, getKiStSummary } = lade('teileZeile22', 'fallbackFromTransactionList', 'kapZeilen', 'zaehleInhaber', 'projiziereErgebnis', 'calcKirchensteuer', 'calcKiStFuerInhaber', 'getKiStSummary');
const kap = o => ({ divEur: 0, zinsEur: 0, optGain: 0, optLoss: 0, akGain: 0, akLoss: 0, whtEur: 0, fsa: 0, vorabpauschale: 0, ...o });
const A = { divEur: 1000, optGain: 5000, optLoss: -3000 };
const b = (steuer, eur, datum, o = {}) => ({ steuer, eur, datum, symbol: 'X', land: 'US', aktion: '1', ...o });

test('A: Saldo und Verluste 2025', () => { const z = kapZeilen(kap(A), 2025); assert.deepEqual([z.z19, z.z21, z.z22, z.z24], [3000, null, 3000, null]); });
test('B: mit Aktien', () => { const z = kapZeilen(kap({ ...A, akGain: 500, akLoss: -200 }), 2025); assert.deepEqual([z.z19, z.z20, z.z22, z.z23], [3300, 500, 3000, 200]); });
test('C: Formular 2024', () => { const z = kapZeilen(kap(A), 2024); assert.deepEqual([z.z19, z.z21, z.z22, z.z24], [3000, 5000, 0, 3000]); });
test('D: negativer Saldo ohne Kappung', () => assert.equal(kapZeilen(kap({ divEur: 1000, optGain: 20000, optLoss: -60000 }), 2025).z19, -39000));
test('E: Erstattung im Folgejahr', () => {
  const v = [b(false, 100, '2025-03-01'), b(true, -15, '2025-03-01')];
  assert.equal(qst(v, 2025).anrechenbar, 15);
  assert.equal(qst([...v, b(true, 5, '2025-03-01')], 2025).anrechenbar, 10);
  assert.equal(qst([...v, b(true, 5, '2026-01-30')], 2025).anrechenbar, 10);
});
test('Zinsen gehören in Zeile 19', () => { const z = kapZeilen(kap({ divEur: 1000, zinsEur: 500 }), 2025); assert.deepEqual([z.z18, z.z19], [0, 1500]); });
test('Grenze je Ausschüttung, unbekanntes Land gemeldet', () => {
  assert.equal(qst([b(false, 100, '2025-03-01'), b(true, -30, '2025-03-01'), b(false, 100, '2025-06-01', { aktion: '2' })], 2025).anrechenbar, 15);
  const u = qst([b(false, 100, '2025-03-01', { land: 'XX' }), b(true, -10, '2025-03-01', { land: 'XX' })], 2025);
  assert.equal(u.anrechenbar, 0); assert.equal(u.unbekannt.length, 1);
});
test('Ländersätze in Browser und Engine gleich', () => {
  const py = readFileSync(new URL('../engine/config.py', import.meta.url), 'utf8');
  const lies = n => Object.fromEntries([...py.match(new RegExp(`^${n} = \\{([\\s\\S]*?)\\}`, 'm'))[1].matchAll(/'([A-Z]{2})': ([\d.]+)/g)].map(m => [m[1], +m[2]]));
  assert.deepEqual({ ...QST_HOECHSTSATZ }, lies('DBA_SAETZE')); assert.deepEqual({ ...QST_OHNE_DBA }, lies('OHNE_DBA'));
});
test('PDF: Berichte zählen statt Namen', () => {
  const l = 'Line 19 Foreign capital income 100.00';
  for (const n of [0, 1, 2, 3]) assert.equal(zaehleInhaber(['Line 19 Gains and losses arising', ...Array(n).fill(l)]), n);
});
test('Kirchensteuer: Gemeinschaftskonto nur einmal halbiert', () => {
  const je = projiziereErgebnis({ x: 10000 }, 'joint').x; const k = getKiStSummary(je);
  assert.equal(k.i1.ertrag_anteil, 5000); assert.equal(k.i1.kist, 110.02); assert.equal(k.i2.kist, 0);
});
test('CSV-Import: Erstattung, Höchstsatz, Zinssteuer', () => {
  const T = '"ClientAccountID","AssetClass","Symbol","Buy/Sell","Quantity","TradeDate","FXRateToBase","FifoPnlRealized","NetCash"';
  const C = '"ClientAccountID","Type","Symbol","Description","Date/Time","Amount","FXRateToBase","CurrencyPrimary"';
  const z = (...a) => '"U0",' + a.map(x => `"${x}"`).join(',');
  const r = parseFlexFile([T, z('STK', 'X', 'BUY', 1, '20250102', 1, 0, -100), C,
    z('Dividends', 'X', 'X CASH DIVIDEND', '20250301', 100, 1, 'EUR'),
    z('Withholding Tax', 'X', 'X CASH DIVIDEND - US TAX', '20250301', -30, 1, 'EUR'),
    z('Withholding Tax', 'X', 'X CASH DIVIDEND - US TAX', '20250301', 20, 1, 'EUR'),
    z('Broker Interest Received', '', 'CREDIT INT', '20250105', 10, 1, 'EUR'),
    z('Withholding Tax', '', 'WITHHOLDING ON CREDIT INT', '20250105', -2, 1, 'EUR')].join('\n'));
  assert.equal(r.format, 'ki_flex_cash_csv');
  const y = r.yearlyResults['2025']; assert.deepEqual([y.z7_dividenden, y.z14_zinsen, y.z41_quellensteuer], [100, 10, 10]);
});
// Dieselbe Datei prüft engine/tests/test_quellensteuer.py: beide Rechenwege müssen übereinstimmen.
for (const f of JSON.parse(readFileSync(new URL('./qst_faelle.json', import.meta.url), 'utf8')))
  test('Quellensteuer: ' + f.name, () => {
    const alle = vereinigeQstBuchungen(f.dateien.map(d => d.map(b => ({ ...b, datum: b.datum.replace(/(....)(..)(..)/, '$1-$2-$3') }))));
    const r = qst(alle, 2025); assert.equal(r.anrechenbar, f.soll_2025); assert.equal(r.unbekannt.length, f.ungeklaert);
  });
test('Zeile 22: Aufteilung aus der Transaktionsliste', () => {
  const T = 'Transaction and Capital Changes';
  const liste = [T, 'X P100 Sell to Open 1 5,000.00 5,000.00', 'X P100 Buy to Close 1 (3,000.00) 2,000.00', T, 'X P100 Buy to Close 1 (3,000.00) 2,000.00'];
  const fb = fallbackFromTransactionList(liste);
  assert.deepEqual([fb.gains, fb.losses], [5000, 3000]);                          // zweiter Bericht zählt nicht
  assert.deepEqual(teileZeile22(4000, fb), { optionen: 3000, sonst: 1000 });
  assert.deepEqual(teileZeile22(3000.4, fb), { optionen: 3000.4, sonst: 0 });     // Rundung
  assert.deepEqual(teileZeile22(4000, null), { optionen: 4000, sonst: 0 });
  assert.equal(fallbackFromTransactionList(['ohne Liste']), null);
  const z = kapZeilen(kap({ optGain: 5000, optLoss: -3000, sonstVerlust: 1000 }), 2025); assert.deepEqual([z.z19, z.z22], [1000, 4000]);
});
let nr = 1;
const t = (datum, q, eur, k = 'X', name = k) => ({ datum, q, eur, k, name, tid: String(nr++) });
const dt = (von, trades, offen, vor = [], vorAb = '20250102') => ({ von, trades, offen: offen && Object.entries(offen).map(([k, q]) => ({ k, name: k, q })), vor, vorAb });
test('Optionsbestand: Stillhalter ohne Meldung', () => {
  assert.deepEqual(bestand([dt('20250101', [t('20250105', -1, 500), t('20250205', 1, -100)], {})], 2025), []);
  assert.deepEqual(bestand([dt('20240101', [], { X: -1 }), dt('20250101', [t('20250205', 1, -100)], {})], 2025), []);
  assert.deepEqual(bestand([dt('20250101', [t('20250105', -2, 143, '77', 'A'), t('20250815', 2, 0, '77', 'A1')], {})], 2025), []);  // umbenannt
});
test('Optionsbestand: gekaufte und unbelegte Positionen werden gemeldet', () => {
  const m = (d, re) => assert.ok(bestand(d, 2025).some(x => re.test(x)), JSON.stringify(bestand(d, 2025)));
  assert.deepEqual(bestand([dt('20250101', [t('20250105', 1, -100), t('20250205', -1, 500)], {})], 2025), []);
  m([dt('20240101', [], { X: 1 }), dt('20250101', [t('20250105', -1, 500)], {})], /Kaufpreis fehlt/);
  m([dt('20240101', [], null), dt('20250101', [t('20250105', -1, 500)], {}, ['X'])], /Vorjahr/);
  m([dt('20240101', [], null), dt('20250101', [t('20250105', -1, 500)], {})], /Jahresende/);
  m([dt('20250101', [t('20250105', -1, 500)], null)], /nicht belegbar/);
});
test('Optionsbestand: falscher Anfangsbestand fällt immer auf', () => {
  const v = [t('20250105', -1, 500)];
  for (const vorjahr of [null, {}]) for (const beginn of [-2, -1, 0, 1, 2])
    assert.equal(bestand([dt('20240101', [], vorjahr), dt('20250101', v, { X: beginn - 1 })], 2025).length === 0, beginn === 0);
  const m = bestand([dt('20240101', [], {}), dt('20250101', v, null, ['X'])], 2025);   // dritter Review
  assert.ok(m.some(x => /unklar/.test(x)) && m.some(x => /nicht belegbar/.test(x)));
  assert.equal(bestand([dt('20240101', [], {}), dt('20250101', v, null)], 2025).length, 1);
  assert.deepEqual(bestand([dt('20240101', [], {}), dt('20250101', [t('20250102', -1, 500)], { X: -1 }, ['X'])], 2025), []);
});
for (const f of JSON.parse(readFileSync(new URL('./optionen_faelle.json', import.meta.url), 'utf8')))
  test('Optionen: ' + f.name, () => {
    const r = rechneOptionen(f.trades, 2025, f.start), K = ['praemien', 'glattstellung', 'gewinn', 'verlust'];
    for (const k of K) assert.ok(Math.abs(r[k] - f[k]) < 1e-9, `${k}: ${r[k]} statt ${f[k]}`);
    assert.equal(r.fehler.length, f.fehler);
  });
test('Aktienverkauf: fehlende Käufe werden gemeldet', () => {
  const d = (kauf, ende) => [{ von: '20240101', aktien: kauf ? [t('20240105', 10, -900, 'A')] : [], aktienOffen: [] },
    { von: '20250101', aktien: [t('20250105', -10, 1350, 'A')], aktienOffen: ende === null ? null : [{ k: 'A', q: ende }] }];
  assert.deepEqual(pruefeAktienbestand(d(true, 0), 2025), []);
  assert.equal(pruefeAktienbestand(d(false, 0), 2025).length, 1);
  assert.equal(pruefeAktienbestand(d(true, 10), 2025).length, 1);
  assert.equal(pruefeAktienbestand(d(true, null), 2025).length, 1);
});
// Vollständiger Weg: XML lesen, sortieren, rechnen, melden. Dieselben Dateien prüft engine/tests/test_xml_faelle.py.
globalThis.DOMParser ??= DOMParser;
for (const f of JSON.parse(readFileSync(new URL('./xml_faelle.json', import.meta.url), 'utf8')))
  test('XML: ' + f.name, () => {
    const d = f.dateien.map(x => parseFlexFile(x).optBestand), o = optionenAusDateien(d, 2025);
    assert.equal([...bestand(d, 2025), ...pruefeAktienbestand(d, 2025)].length > 0, f.meldung);
    if (f.soll) [o.praemien, o.glattstellung, o.gewinn, o.verlust].forEach((x, i) => assert.ok(Math.abs(x - f.soll[i]) < 1e-9, `${x} statt ${f.soll[i]}`));
  });
