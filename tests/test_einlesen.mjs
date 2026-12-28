// Flex-Query-XML vereinheitlichen (leseFlexXML), nur erfundene Werte. Aufruf: node --test tests/test_einlesen.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DOMParser } from './mini-dom.mjs';
globalThis.DOMParser = DOMParser;
const { parseFlexFile, pruefeOptionsbestand, flexDatum } = await import('../modules/ko-flex.js');
const { leseDatei, erstelleModell } = await import('../modules/ko-fifodoc.js');

const el = (tag, o) => `<${tag} ${Object.entries(o).filter(([, v]) => v !== null).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`;
const trade = (id, d, q, cash, o = {}) => el('Trade', { levelOfDetail: 'EXECUTION', transactionID: id, ibOrderID: id, tradeID: id, tradeDate: d, dateTime: `${d};10:00:00`, buySell: q > 0 ? 'BUY' : 'SELL', openCloseIndicator: q > 0 ? 'O' : 'C', quantity: q, tradePrice: 1, netCash: cash, fxRateToBase: .9, currency: 'USD', assetCategory: 'STK', symbol: 'A', conid: 20250105, notes: '', ...o });
const bar = (typ, d, betrag, lv = 'SUMMARY') => el('CashTransaction', { levelOfDetail: lv, type: typ, symbol: 'A', settleDate: d, reportDate: d, dateTime: d, amount: betrag, fxRateToBase: .9, currency: 'USD', issuerCountryCode: 'US', actionID: 'x', description: '' });
const fonds = (d, betrag, kurs) => el('StatementOfFundsLine', { levelOfDetail: 'Currency', date: d, reportDate: d, activityCode: 'FOREX', currency: 'USD', amount: betrag, fxRateToBase: kurs });
const kurs = (d, k) => el('ConversionRate', { reportDate: d, fromCurrency: 'USD', toCurrency: 'EUR', rate: k });
const auszug = (von, bis, { trades = [], cash = [], zeilen = [], bestand = 0, usd = 0, kurse = [], konto = 'U0', basis = 'EUR', ohne = [] } = {}) => {
  const teile = { AccountInformation: null, Trades: trades, CashTransactions: cash, CorporateActions: [], StmtFunds: zeilen, ConversionRates: kurse,
    OpenPositions: bestand ? [el('OpenPosition', { levelOfDetail: 'SUMMARY', assetCategory: 'STK', conid: 20250105, symbol: 'A', position: bestand })] : [], CashReport: [el('CashReportCurrency', { currency: 'USD', endingCash: usd })] };
  return `<FlexStatement accountId="${konto}" fromDate="${von}" toDate="${bis}">${el('AccountInformation', { currency: basis })}${Object.entries(teile).filter(([k, v]) => v && !ohne.includes(k)).map(([k, v]) => `<${k}>${v.join('')}</${k}>`).join('')}</FlexStatement>`;
};
const xml = (...a) => `<FlexQueryResponse><FlexStatements>${a.join('')}</FlexStatements></FlexQueryResponse>`;
const voll = { trades: [trade(1, '2025-01-05', 10, -100), trade(2, '2025-03-05', -4, 60)], cash: [bar('Dividends', '2025-02-05', 100), bar('Withholding Tax', '2025-02-05', -15), bar('Broker Interest Received', '2025-04-05', 10)],
  zeilen: [fonds('2025-01-03', 100, .9), fonds('2025-05-05', -40, .95)], kurse: [kurs('2025-01-03', .9), kurs('2025-05-05', .95)], bestand: 6, usd: 60 };
const kompakt = s => s.replace(/="(\d{4})-(\d\d)-(\d\d)(?:;(\d\d):(\d\d):(\d\d))?"/g, (_, a, b, c, h, m, s) => `="${a}${b}${c}${h ? ';' + h + m + s : ''}"`);
const werte = s => {
  const p = parseFlexFile(s); assert.equal(p.error, undefined, p.error);
  const y = p.yearlyResults[2025], m = erstelleModell([leseDatei(s)], 2025);
  return JSON.stringify([y.z7_dividenden, y.z14_zinsen, y.z41_quellensteuer, p.trades.map(t => [t.date, t.symbol, t.netCashEur]), p.fromDate, p.toDate, pruefeOptionsbestand([p.optBestand], 2025), m.s, m.warnungen, m.aktien.bestand, m.waehrung]);
};
const original = xml(auszug('2025-01-01', '2025-12-31', voll)), soll = werte(original);
const hinweise = s => { const p = parseFlexFile(s); assert.equal(p.error, undefined, p.error); return pruefeOptionsbestand([p.optBestand], 2025).join('\n'); };

test('Ausgangsdatei: Werte wie von Hand gerechnet, keine Warnung', () => {
  const [div, zins, qst, , , , meldung, s, warnungen] = JSON.parse(soll);
  assert.deepEqual([div, zins, qst, meldung, warnungen], [90, 9, 13.5, [], []]);
  assert.ok(Math.abs(s.aktien - (54 - 36)) < 1e-9); assert.ok(Math.abs(s.waehrung - 40 * .05) < 1e-9);
});
test('Datum ohne Striche und andere Trennzeichen: gleiche Werte, Kontraktnummer bleibt unberührt', () => {
  assert.equal(werte(kompakt(original)), soll);
  for (const t of [' ', ',', 'T']) assert.equal(werte(original.replace(/;(\d\d:\d\d:\d\d)/g, t + '$1')), soll);
});
test('Unbekanntes Datumsformat wird abgelehnt', () => {
  for (const f of ['$3/$2/$1', '$2/$3/$1', '$3-$2-$1']) assert.match(parseFlexFile(original.replace(/(\d{4})-(\d\d)-(\d\d)/g, f)).error, /Datumsformat/);
  assert.match(parseFlexFile(original.replace('tradeDate="2025-03-05"', 'tradeDate="20250503x"')).error || '', /Datumsformat/);
});
test('Tagesauszüge ergeben dieselben Werte wie der Jahresauszug, auch unsortiert', () => {
  const tag = (d, o) => auszug(d, d, { bestand: 777, usd: 777, ...o });
  const tage = [tag('2025-01-01', {}), tag('2025-01-03', { zeilen: [voll.zeilen[0]], kurse: [voll.kurse[0]] }), tag('2025-01-05', { trades: [voll.trades[0]] }), tag('2025-02-05', { cash: voll.cash.slice(0, 2) }), tag('2025-03-05', { trades: [voll.trades[1]] }),
    tag('2025-04-05', { cash: [voll.cash[2]] }), tag('2025-05-05', { zeilen: [voll.zeilen[1]], kurse: [voll.kurse[1]] }), tag('2025-12-31', { bestand: 6, usd: 60 })];
  const ohneLuecken = s => s.replace(/"Datei 2025: In der Datei fehlen[^"]*",?/g, '').replace(/,\]/g, ']');
  assert.equal(ohneLuecken(werte(xml(...tage))), soll); assert.equal(ohneLuecken(werte(kompakt(xml(...tage.reverse())))), soll);
  assert.match(hinweise(xml(...tage)), /fehlen die Tage zwischen 2025-01-05 und 2025-02-05/);
});
test('Überschneidung, mehrere Konten und fremde Basiswährung werden abgelehnt', () => {
  assert.match(parseFlexFile(xml(auszug('2025-01-01', '2025-06-30', voll), auszug('2025-06-30', '2025-12-31'))).error, /überschneiden/);
  assert.match(parseFlexFile(xml(auszug('2025-01-01', '2025-12-31', voll), auszug('2025-01-01', '2025-12-31', { konto: 'U1' }))).error, /mehrere Konten/);
  assert.match(parseFlexFile(xml(auszug('2025-01-01', '2025-12-31', { ...voll, basis: 'USD' }))).error, /Basiswährung/);
});
test('Cash Transactions: nur Detail genügt, Summary und Detail zählen nicht doppelt', () => {
  const detail = voll.cash.map(c => c.replace('SUMMARY', 'DETAIL'));
  assert.equal(werte(xml(auszug('2025-01-01', '2025-12-31', { ...voll, cash: detail }))), soll);
  assert.equal(werte(xml(auszug('2025-01-01', '2025-12-31', { ...voll, cash: [...voll.cash, ...detail] }))), soll);
  assert.match(hinweise(original.replace(/(<CashTransaction )levelOfDetail="SUMMARY" /g, '$1')), /Level of Detail/);
});
test('Fehlende Abschnitte und Ebenen werden gemeldet, leere Abschnitte nicht', () => {
  for (const [k, n] of [['Trades', 'Trades'], ['CashTransactions', 'Cash Transactions'], ['CorporateActions', 'Corporate Actions'], ['StmtFunds', 'Statement of Funds']]) assert.ok(hinweise(xml(auszug('2025-01-01', '2025-12-31', { ...voll, ohne: [k] }))).includes(`„${n}“ fehlt`), k);
  assert.match(hinweise(original.replace(/<Trade /g, '<Order ')), /„Execution“/);
  assert.equal(hinweise(xml(auszug('2025-01-01', '2025-12-31'))), '');
});
test('Kurs 1 bei Fremdwährung: Tageskurs, sonst Trade des Tages, sonst Warnung', () => {
  const eins = s => s.replace(/(<StatementOfFundsLine [^>]*fxRateToBase=)"[\d.]+"/g, '$1"1"');
  assert.equal(werte(eins(original)), soll);
  const ohne = xml(auszug('2025-01-01', '2025-12-31', { ...voll, zeilen: [fonds('2025-01-05', 100, 1)], kurse: [] })), m = erstelleModell([leseDatei(ohne.replace('</Trades>', trade(3, '2025-01-05', 1, -1) + '</Trades>'))], 2025);
  assert.ok(!m.warnungen.some(w => /Umrechnungskurs/.test(w)));
  assert.match(hinweise(eins(original).replace(/<ConversionRate [^>]*>/g, '')), /Umrechnungskurs 1,00.*USD am 03\.01\.2025, USD am 05\.05\.2025/);
  const paritaet = eins(original).replace(/rate="[\d.]+"/g, 'rate="1"'); assert.equal(hinweise(paritaet), '');
});
test('Dateien verschiedener Konten werden gemeldet', () => {
  const a = parseFlexFile(original).optBestand, b = parseFlexFile(original.replace('"U0"', '"U1"')).optBestand;
  assert.ok(pruefeOptionsbestand([a, b], 2025).some(m => /verschiedenen Konten/.test(m)));
});
test('Auszug bis zum letzten Handelstag gilt als vollständiges Jahr', () => {
  const m = (von, bis, j) => erstelleModell([leseDatei(xml(auszug(von, bis)))], j).vollstaendig;
  assert.equal(m('2022-01-02', '2022-12-30', 2022), true); assert.equal(m('2026-01-01', '2026-12-25', 2026), false); assert.equal(m('2025-01-01', '2025-12-30', 2025), false);
});
test('App liest erst alle Dateien und bricht bei einem Fehler ab', async () => {
  const fn = readFileSync(new URL('../kap.html', import.meta.url), 'utf8').match(/^async function leseFlexDateien\([\s\S]*?^}/m)[0], lies = new Function('window', fn + ';return leseFlexDateien')({ koFlex: { parseFlexFile } });
  const f = (name, t) => ({ name, text: async () => t });
  assert.equal((await lies([f('a.xml', original)])).length, 1);
  await assert.rejects(lies([f('a.xml', original), f('b.xml', original.replace('currency="EUR"', 'currency="USD"'))]), /b\.xml: Die Basiswährung/);
});
test('Inhaber, Kontoart und Broker kommen aus Account Information', async () => {
  const mit = o => parseFlexFile(original.replace('<AccountInformation ', '<AccountInformation ' + Object.entries(o).map(([k, v]) => `${k}="${v}" `).join('')));
  const g = mit({ name: 'Eva Muster and Max Muster', accountType: 'Individual', customerType: 'Joint' });
  assert.deepEqual([g.kontoName, g.isJoint, g.inhaber, g.broker], ['Eva Muster and Max Muster', true, ['Eva Muster', 'Max Muster'], 'IBKR']);
  const e = mit({ name: 'Eva Muster', accountType: 'Broker Client', customerType: 'Individual' }); assert.deepEqual([e.isJoint, e.inhaber.length, e.broker], [false, 1, 'Vermittler']);
  const o = parseFlexFile(original); assert.deepEqual([o.kontoName, o.isJoint, o.broker], ['', false, '']);
  assert.ok(!/[<>]/.test(mit({ name: '&lt;img src=x&gt;' }).kontoName));
});

// ── Fälle aus dem Review zu 9d083c5 ──
test('Datum: gültige Schreibweisen, ungültige Kalendertage, Uhrzeiten und Zeitzonen (gleiche Fälle prüft die Engine)', () => {
  const f = JSON.parse(readFileSync(new URL('./datum_faelle.json', import.meta.url), 'utf8'));
  for (const [v, soll] of Object.entries(f.gueltig)) assert.equal(flexDatum(v), soll, v);
  for (const v of f.ungueltig) assert.equal(flexDatum(v), null, v);
  for (const v of ['2025-02-31', '2025-01-05;10:00:00Z']) assert.match(parseFlexFile(original.replace('dateTime="2025-01-05;10:00:00"', `dateTime="${v}"`)).error, /Datumsformat/);
});
test('Tagesauszüge: Als Altbestand zählt nur der früheste Tag', () => {
  const vor = (d, k) => el('PriorPeriodPosition', { date: d, conid: k, symbol: 'P' + k, assetCategory: 'OPT' });
  const tag = (d, ...v) => auszug(d, d).replace('</FlexStatement>', `<PriorPeriodPositions>${v.join('')}</PriorPeriodPositions></FlexStatement>`);
  const b = parseFlexFile(xml(tag('2025-01-07', vor('2025-01-07', 3)), tag('2025-01-02', vor('2025-01-02', 1), vor('2025-01-02', 2)), tag('2025-01-03', vor('2025-01-03', 2), vor('2025-01-03', 4)))).optBestand;
  assert.deepEqual([b.vor, b.vorAb, b.von], [['1', '2'], '20250102', '20250102']);
});
test('Basiswährung: am Euro-Kurs erkannt, sonst als unbekannt gemeldet', () => {
  const ohne = s => s.replace(/<AccountInformation [^>]*>/, '');
  assert.match(hinweise(ohne(original)), /Basiswährung des Kontos ist aus der Datei nicht erkennbar/);
  const usd = ohne(original).replace('</CashTransactions>', bar('Dividends', '2025-06-05', 10).replace('"USD"', '"EUR"').replace('"0.9"', '"1.1"') + '</CashTransactions>');
  assert.match(parseFlexFile(usd).error, /Basiswährung/);
});
test('Trades ohne Handelsdatum werden gemeldet', () => assert.match(hinweise(original.replace('tradeDate="2025-03-05"', 'tradeDate=""')), /1 Trades haben kein Handelsdatum/));
