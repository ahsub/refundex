// FIFO-Dokumentation ohne Browser prüfen, nur erfundene Werte. Aufruf: node --test tests/test_fifodoc.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from './mini-dom.mjs';
globalThis.DOMParser = DOMParser;
const { leseDatei, erstelleModell } = await import('../modules/ko-fifodoc.js');

let nr = 1;
const el = (tag, o) => `<${tag} ${Object.entries(o).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`;
const trade = (d, q, cash, o = {}) => el('Trade', { levelOfDetail: 'EXECUTION', transactionID: nr++, tradeDate: d, dateTime: `${d};100000`, buySell: q > 0 ? 'BUY' : 'SELL', quantity: q, netCash: cash, fxRateToBase: 1, assetCategory: 'STK', symbol: 'A', conid: 1, notes: '', ...o });
const ca = (d, typ, k, sym, q, id, o = {}) => el('CorporateAction', { levelOfDetail: 'DETAIL', transactionID: nr++, actionID: id, type: typ, conid: k, symbol: sym, quantity: q, proceeds: 0, fxRateToBase: 1, assetCategory: 'STK', dateTime: `${d};202500`, reportDate: d, actionDescription: '', ...o });
const fx = (d, betrag, kurs, o = {}) => el('StatementOfFundsLine', { levelOfDetail: 'Currency', date: d, reportDate: d, activityCode: 'FOREX', currency: 'USD', amount: betrag, fxRateToBase: kurs, ...o });
const cash = (typ, d, eur, id, o = {}) => el('CashTransaction', { levelOfDetail: 'SUMMARY', type: typ, symbol: 'A', settleDate: d, reportDate: d, amount: eur, fxRateToBase: 1, currency: 'USD', issuerCountryCode: 'US', actionID: id, description: '', ...o });
const datei = (j, { trades = [], aktionen = [], zeilen = [], bar = [], offen = {}, usd = 0, bis = '1231', kurse = true } = {}) => leseDatei(`<FlexQueryResponse><FlexStatements><FlexStatement accountId="U0" fromDate="${j}0101" toDate="${j}${bis}"><AccountInformation currency="EUR"/><Trades>${trades.join('')}</Trades><CorporateActions>${aktionen.join('')}</CorporateActions><StmtFunds>${zeilen.join('')}</StmtFunds><CashTransactions>${bar.join('')}</CashTransactions><OpenPositions>${Object.entries(offen).map(([k, q]) => el('OpenPosition', { levelOfDetail: 'SUMMARY', assetCategory: k === '75' || k === '76' ? 'WAR' : +k >= 70 ? 'OPT' : 'STK', conid: k, symbol: 'S' + k, position: q })).join('')}</OpenPositions><CashReport>${el('CashReportCurrency', { currency: 'USD', endingCash: usd })}</CashReport><ConversionRates>${kurse ? zeilen.map(z => el('ConversionRate', { reportDate: /reportDate="(\d+)/.exec(z)[1], fromCurrency: 'USD', toCurrency: 'EUR', rate: /fxRateToBase="([\d.]+)/.exec(z)[1] })).join('') : ''}</ConversionRates></FlexStatement></FlexStatements></FlexQueryResponse>`);
const opt = { assetCategory: 'OPT', symbol: 'X P100', conid: 77, underlyingSymbol: 'X', expiry: '20250620', putCall: 'P', strike: 100 };
const lots = m => m.aktien.bestand.map(b => [b.name, b.datum, b.m, b.kosten]);

test('Umtausch führt Anschaffungsdatum und Kosten fort, auch über zwei Stufen', () => {
  const m = erstelleModell([datei(2024, { trades: [trade('20240105', 100, -1000)], aktionen: [ca('20240301', 'TO', 1, 'A', -100, 'x'), ca('20240301', 'TO', 2, 'A.CNV', 100, 'x'), ca('20240401', 'TC', 2, 'A.CNV', -100, 'y'), ca('20240401', 'TC', 3, 'B', 200, 'y')], offen: { 3: 200 } })], 2024);
  assert.deepEqual(lots(m), [['B', '20240105', 200, 1000]]); assert.deepEqual(m.warnungen, []);
});
test('Abspaltung ohne Kosten, Split, Bezug gegen Zahlung', () => {
  const m = erstelleModell([datei(2024, { trades: [trade('20240105', 100, -1000)], aktionen: [ca('20240201', 'SO', 4, 'W', 10, 'a', { assetCategory: 'WAR', actionDescription: 'A(US1) SPINOFF 1 FOR 10' }), ca('20240301', 'FS', 1, 'A', 100, 'b'),
    ca('20240401', 'TO', 4, 'W', -10, 'c', { assetCategory: 'WAR', proceeds: -50 }), ca('20240401', 'TO', 1, 'A', 10, 'c')], offen: { 1: 210 } })], 2024);
  assert.deepEqual(lots(m), [['A', '20240105', 200, 1000], ['A', '20240401', 10, 50]]); assert.deepEqual(m.warnungen, []);
});
test('Aktienverkauf nach FIFO, Leerverkauf, fehlender Kauf', () => {
  const m = erstelleModell([datei(2024, { trades: [trade('20240105', 10, -100), trade('20240205', 10, -200), trade('20240305', -15, 300)], offen: { 1: 5 } })], 2024);
  assert.equal(m.s.aktien, 300 - 100 - 100); assert.deepEqual(lots(m), [['A', '20240205', 5, 100]]);
  const k = erstelleModell([datei(2024, { trades: [trade('20240105', -10, 150), trade('20240105', 10, -100, { dateTime: '20240105;120000' })] })], 2024);
  assert.equal(k.s.aktien, 50); assert.equal(k.aktien.verkaeufe[0].art, 'Leerverkauf');
  assert.ok(erstelleModell([datei(2024, { trades: [trade('20240105', -10, 150)] })], 2024).warnungen.some(w => /Aktienbestand/.test(w)));
});
test('Späteres Jahr verändert den Bestand am Jahresende nicht', () => {
  const a = datei(2024, { trades: [trade('20240105', 10, -100)], offen: { 1: 10 } }), b = datei(2025, { trades: [trade('20250105', -10, 150)] });
  for (const d of [[a], [a, b], [b, a, a]]) { const m = erstelleModell(d, 2024); assert.deepEqual(lots(m), [['A', '20240105', 10, 100]]); assert.deepEqual(m.warnungen, []); }
});
test('Optionen: Umbenennung, Vorjahr, offen, gekauft', () => {
  const a = datei(2024, { trades: [trade('20241201', -1, 100, opt)], offen: { 77: -1 } });
  const b = datei(2025, { trades: [trade('20250105', 1, 0, { ...opt, symbol: 'X1 P100', notes: 'Ep' }), trade('20250201', -2, 300, { ...opt, conid: 78 }), trade('20250301', 1, -50, { ...opt, conid: 78 }), trade('20250401', 1, -80, { ...opt, conid: 79 }), trade('20250402', -1, 120, { ...opt, conid: 79 })], offen: { 78: -1 } });
  const m = erstelleModell([a, b], 2025), o = m.optionen;
  assert.deepEqual(m.warnungen, []); assert.deepEqual([o.alt.length, o.alt[0].art, o.neu.length, o.offenNeu.length, o.gekauft.length], [1, 'Verfall', 1, 1, 1]);
  assert.deepEqual([m.s.praemien, m.s.kosten, m.s.gekauft], [300, -50, 40]); assert.equal(o.neu[0].name, 'X 20.06.25 Put 100');
});
test('Währung: FIFO, Überziehung, nachträgliche Korrektur zählt am Buchungstag', () => {
  const a = datei(2024, { zeilen: [fx('20240105', 100, .9), fx('20240205', 100, .8), fx('20240305', -150, 1), fx('20240405', -100, 1), fx('20240505', 60, 1)], usd: 10 });
  const m = erstelleModell([a], 2024); assert.ok(Math.abs(m.s.waehrung - (100 * .1 + 100 * .2)) < 1e-9); assert.deepEqual(m.warnungen, []);
  const b = datei(2025, { zeilen: [fx('20240310', 5, .5, { reportDate: '20250130' })], usd: 15 });
  assert.equal(erstelleModell([a, b], 2024).s.waehrung, m.s.waehrung); assert.deepEqual(erstelleModell([a, b], 2024).warnungen, []);
});
test('Dividenden: Steuer je Ausschüttung, Erstattung im Folgejahr', () => {
  const a = datei(2025, { bar: [cash('Dividends', '20250301', 100, 'd'), cash('Withholding Tax', '20250301', -30, 'd')] }), b = datei(2026, { bar: [cash('Withholding Tax', '20250301', 20, 'd', { reportDate: '20260130' })] });
  const z = d => { const m = erstelleModell(d, 2025); return [m.dividenden[0].einbehalten, m.dividenden[0].anrechenbar, m.s.anrechenbar]; };
  assert.deepEqual(z([a]), [30, 15, 15]); assert.deepEqual(z([a, b]), [10, 10, 10]);
});
test('Unvollständige Unterlagen werden gemeldet', () => {
  const w = (d, re) => assert.ok(erstelleModell(d, 2024).warnungen.some(x => re.test(x)));
  w([datei(2024, { offen: { 1: 5 } })], /Aktienbestand/); w([datei(2024, { usd: 99, zeilen: [fx('20240105', 1, 1)] })], /Guthaben/);
  w([datei(2024, { offen: { 5: 5 }, aktionen: [ca('20240301', 'XX', 5, 'Z', 5, 'q')] })], /nicht eingeordnet/);
  assert.throws(() => erstelleModell([datei(2024)], 2023), /keine Flex-Query/);
  assert.equal(erstelleModell([datei(2024, { bis: '0930' })], 2024).vollstaendig, false);
});

// ── Fälle aus dem Review zu bd59caf ──
test('Währungskorrektur innerhalb des Zeitraums zählt am Buchungstag', () => {
  // Abgang vom 05.03. darf nicht den erst am 05.06. gebuchten Zugang (altes Datum 05.01.) verbrauchen
  const m = erstelleModell([datei(2024, { zeilen: [fx('20240105', 50, .5, { reportDate: '20240605' }), fx('20240205', 100, .9), fx('20240305', -50, 1)], usd: 100 })], 2024);
  assert.ok(Math.abs(m.s.waehrung - 5) < 1e-9, String(m.s.waehrung)); assert.equal(m.waehrung.je.USD[0].zu, '20240205'); assert.deepEqual(m.warnungen, []);
});
const recht = (cat, trades) => ({ trades, aktionen: [ca('20240401', 'TO', 5, 'R', -10, 'r', { assetCategory: cat, proceeds: -600 }), ca('20240401', 'TO', 1, 'A', 10, 'r')], offen: { 1: 10 } });
test('Bezug: Kaufpreis der Rechte gehört zu den Anschaffungskosten', () => {
  for (const cat of ['WAR', 'STK']) {
    const m = erstelleModell([datei(2024, recht(cat, [trade('20240301', 10, -400, { assetCategory: cat, symbol: 'R', conid: 5 })]))], 2024);
    assert.deepEqual(lots(m), [['A', '20240401', 10, 1000]]); assert.ok(m.aktien.hinweise[0].includes('400,00 EUR ist enthalten'));
  }
});
test('Bezug: fehlt der Kaufpreis der Rechte, sind die Kosten unbekannt und es gibt eine Warnung', () => {
  for (const t of [[], [trade('20240301', 4, -160, { assetCategory: 'WAR', symbol: 'R', conid: 5 })]]) {
    const m = erstelleModell([datei(2024, recht('WAR', t))], 2024);
    assert.equal(lots(m)[0][3], null); assert.ok(m.warnungen.some(w => /Kaufpreis der Bezugsrechte/.test(w)));
  }
});
test('Ausbuchung: Kosten werden genannt und gemeldet, zugeteilte Rechte nicht', () => {
  const m = erstelleModell([datei(2024, { trades: [trade('20240105', 10, -100)], aktionen: [ca('20240401', 'DW', 1, 'A', -10, 'w')] })], 2024);
  assert.ok(m.warnungen.some(w => /wertlos ausgebucht, Anschaffungskosten 100,00 EUR/.test(w))); assert.equal(m.s.aktien, 0);
  const z = erstelleModell([datei(2024, { aktionen: [ca('20240201', 'SO', 4, 'W', 10, 'a', { assetCategory: 'WAR' }), ca('20240401', 'DW', 4, 'W', -10, 'w', { assetCategory: 'WAR' })] })], 2024);
  assert.deepEqual(z.warnungen, []);
});
test('Gekaufte Optionsscheine stehen nur unter Optionen', () => {
  const m = erstelleModell([datei(2024, { trades: [trade('20240301', 10, -400, { assetCategory: 'WAR', symbol: 'W', conid: 75 })], offen: { 75: 10 } })], 2024);
  assert.equal(m.aktien.bestand.length, 0); assert.equal(m.optionen.long.length, 1); assert.deepEqual(m.warnungen, []);
});

// ── Fälle aus dem Review zu 387b414: ältere Kapitalmaßnahme, Papier im Prüfjahr noch betroffen ──
const schein = { assetCategory: 'WAR', symbol: 'W', conid: 75 }, unklare = m => m.warnungen.filter(w => /nicht eingeordnet/.test(w)).length;
const vorjahr = () => datei(2024, { trades: [trade('20240301', 10, -400, schein)], aktionen: [-10, 10, 5].map(q => ca('20240401', 'XX', 75, 'W', q, 'u', { assetCategory: 'WAR' })), offen: { 75: 15 } });
const verkauf = () => datei(2025, { trades: [trade('20250301', -15, 600, schein)] });
test('Alte Warnung zu Optionsscheinen bleibt bei Bestand und Verkauf, entfällt danach', () => {
  assert.equal(unklare(erstelleModell([vorjahr(), datei(2025, { offen: { 75: 15 } })], 2025)), 1);
  assert.equal(unklare(erstelleModell([vorjahr(), verkauf()], 2025)), 1);
  assert.equal(unklare(erstelleModell([vorjahr(), verkauf(), datei(2026)], 2026)), 0);
});
test('Alte Warnung bleibt, wenn der Broker das Papier noch führt, die Rechnung aber nicht', () => {
  const a = datei(2024, { trades: [trade('20240301', 10, -400, schein)], aktionen: [ca('20240401', 'XX', 75, 'W', -10, 'u', { assetCategory: 'WAR' })], offen: { 75: 10 } });
  assert.equal(unklare(erstelleModell([a, datei(2025, { offen: { 75: 10 } })], 2025)), 1);
});
test('Alte Warnung folgt dem Papier durch spätere Umtausche', () => {
  const a = datei(2023, { trades: [trade('20230105', 10, -100)], aktionen: [ca('20230401', 'XX', 1, 'A', -10, 'u'), ca('20230401', 'XX', 2, 'B', 5, 'u'), ca('20230401', 'XX', 3, 'D', 5, 'u')], offen: { 2: 5, 3: 5 } });
  const b = datei(2024, { trades: [trade('20240105', -5, 50, { conid: 3, symbol: 'D' })], aktionen: [ca('20240401', 'TC', 2, 'B', -5, 'v'), ca('20240401', 'TC', 4, 'C', 5, 'v')], offen: { 4: 5 } });
  assert.equal(unklare(erstelleModell([a, b, datei(2025, { offen: { 4: 5 } })], 2025)), 1);
  const c = datei(2025, { trades: [trade('20250105', -5, 50, { conid: 4, symbol: 'C' })] });
  assert.equal(unklare(erstelleModell([a, b, c], 2025)), 1); assert.equal(unklare(erstelleModell([a, b, c, datei(2026)], 2026)), 0);
});
const veraendert = m => m.warnungen.filter(w => /durch Kapitalmaßnahme verändert/.test(w)).length;
test('Verkauf zugeteilter Optionsscheine wird gemeldet, Verkauf gekaufter nicht', () => {
  const a = datei(2024, { aktionen: [ca('20240401', 'SO', 75, 'W', 10, 'a', { assetCategory: 'WAR' })], offen: { 75: 10 } });
  assert.equal(veraendert(erstelleModell([a], 2024)), 0);   // nur zugeteilt, nichts gehandelt
  assert.equal(veraendert(erstelleModell([a, datei(2025, { trades: [trade('20250301', -10, 600, schein)] })], 2025)), 1);
  const k = erstelleModell([datei(2024, { trades: [trade('20240301', 10, -400, schein), trade('20240501', -10, 600, schein)] })], 2024);
  assert.deepEqual(k.warnungen, []); assert.equal(k.s.gekauft, 200);
});
// ── Fälle aus dem Review zu b91d4c9: Stückzahl durch Split verändert ──
test('Split gekaufter Optionsscheine wird bei Verkauf, Teilverkauf und Bestand gemeldet', () => {
  for (const [typ, q, ende] of [['FS', 10, 20], ['RS', -5, 5]]) {
    const a = datei(2024, { trades: [trade('20240301', 10, -400, schein)], aktionen: [ca('20240401', typ, 75, 'W', q, 's', { assetCategory: 'WAR' })], offen: { 75: ende } });
    for (const verkauft of [0, 5, ende]) {
      const m = erstelleModell([a, datei(2025, { trades: verkauft ? [trade('20250301', -verkauft, 600, schein)] : [], offen: ende > verkauft ? { 75: ende - verkauft } : {} })], 2025);
      assert.equal(veraendert(m), 1, `${typ} ${verkauft}`);
    }
  }
});
test('Split normaler Optionen wird gemeldet, eine Maßnahme nach dem Verkauf nicht', () => {
  const a = datei(2024, { trades: [trade('20240301', -1, 400, opt)], aktionen: [ca('20240401', 'FS', 77, 'X', -1, 's', { assetCategory: 'OPT' })], offen: { 77: -2 } });
  assert.equal(veraendert(erstelleModell([a, datei(2025, { trades: [trade('20250301', 2, -100, opt)] })], 2025)), 1);
  const v = [trade('20240301', 10, -400, schein), trade('20240501', -10, 600, schein)], b = datei(2024, { trades: v, aktionen: [ca('20240601', 'SO', 75, 'W', 10, 's', { assetCategory: 'WAR' })], offen: { 75: 10 } });
  assert.equal(veraendert(erstelleModell([b], 2024)), 0);
});
