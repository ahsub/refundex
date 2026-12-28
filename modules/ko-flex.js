/**
 * ko-flex.js — Refundex Flex Query Parser
 * =========================================
 * Parst CapTrader/IBKR Flex Query Exporte.
 *
 * Unterstützte Formate:
 * 1. Lots CSV    → Offene Positionen + FIFO-Einstandspreise
 * 2. Kontoauszug → Tages-Wechselkurse (direkt von IBKR)
 * 3. Activity XML → Vollständige Trade-History (geplant)
 *
 * Version: 1.1.0
 */

"use strict";

// ── FORMAT-ERKENNUNG ─────────────────────────────────────────

/**
 * Erkennt automatisch das Format der hochgeladenen Datei.
 * @param {string} text - Dateiinhalt
 * @returns {'lots_csv'|'activity_csv'|'activity_xml'|'kontoauszug'|'unknown'}
 */
export function detectFormat(text) {
  if (text.trim().startsWith('<?xml') || text.includes('<FlexQueryResponse'))
    return 'activity_xml';
  // ki_flex_full_csv: Account Info + Trades + Cash (neue Version mit 3 Sektionen)
  if (text.includes('"Name","AccountType"') || text.includes('"ClientAccountID","Name"'))
    return 'ki_flex_full_csv';
  // ki_flex_cash_csv: Trades + Cash Transactions (älteres Format)
  if (text.includes('ClientAccountID') && text.includes('FXRateToBase') &&
      (text.includes('Dividends') || text.includes('Withholding Tax') || text.includes('Broker Interest')))
    return 'ki_flex_cash_csv';
  // ki_flex_csv: nur Trades, kein Cash
  if (text.includes('ClientAccountID') && text.includes('FXRateToBase') && text.includes('TradeDate'))
    return 'ki_flex_csv';
  // activity_flex_csv zuerst: enthält auch "Symbol" Sektion
  if (text.includes('"BOF"') && text.includes('"BOS"') && text.includes('"TRNT"'))
    return 'activity_flex_csv';
  if (text.includes('"Symbol","Description","Quantity","Multiplier"'))
    return 'lots_csv';
  if (text.includes('Transaction History,Header') || text.includes('Transaction Type'))
    return 'transaction_history';
  if (text.startsWith('Statement,Header') || text.includes('Wechselkurs der Basiswährung'))
    return 'kontoauszug';
  if (text.includes('TradeDate') && text.includes('BuySell'))
    return 'activity_csv';
  return 'unknown';
}

// ── LOTS CSV PARSER ──────────────────────────────────────────

/**
 * Parst den "Open Positions + Lots" CSV Export.
 * Enthält zwei Sektionen:
 * - Sektion 1: Aggregierte offene Positionen (für UIQ Tax-Aware)
 * - Sektion 2: Einzelne Lots mit Einstandspreisen (für FIFO)
 *
 * @param {string} csvText
 * @returns {LotsResult}
 */
export function parseLotsCSV(csvText) {
  const lines = csvText.split(/\r?\n/);

  // Beide Header-Zeilen finden
  const headerIdxs = lines
    .map((l, i) => l.startsWith('"Symbol"') ? i : -1)
    .filter(i => i >= 0);

  if (headerIdxs.length < 1) throw new Error('Kein Lots-CSV Format erkannt');

  // Sektion 1: Aggregierte Positionen
  const sec1End = headerIdxs.length > 1 ? headerIdxs[1] : lines.length;
  const positions = parseSection(lines, 0, sec1End);

  // Sektion 2: Einzelne Lots (falls vorhanden)
  const lots = headerIdxs.length > 1
    ? parseSection(lines, headerIdxs[1], lines.length)
    : [];

  // Aktien und Optionen trennen
  const stockPositions = positions.filter(p => !p.Strike?.trim());
  const optionPositions = positions.filter(p => p.Strike?.trim());
  const stockLots = lots.filter(l => !l.Strike?.trim());
  const optionLots = lots.filter(l => l.Strike?.trim());

  // FIFO-Lots aufbauen (für ko-fifo.js)
  const fifoLots = buildFifoLots(stockLots, optionLots);

  // UIQ Tax-Aware Daten
  const taxAware = buildTaxAware(stockPositions, optionPositions, stockLots, optionLots);

  return {
    format: 'lots_csv',
    positions: { stocks: stockPositions, options: optionPositions },
    lots: { stocks: stockLots, options: optionLots },
    fifoLots,
    taxAware,
    summary: buildLotsSummary(stockPositions, optionPositions, stockLots, optionLots),
  };
}

function parseSection(lines, startIdx, endIdx) {
  const rows = [];
  const headerLine = lines[startIdx];
  if (!headerLine) return rows;

  const headers = splitCSVLine(headerLine);

  for (let i = startIdx + 1; i < endIdx; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    const vals = splitCSVLine(line);
    if (vals.length < headers.length) continue;
    const row = {};
    headers.forEach((h, idx) => { row[h] = vals[idx] || ''; });
    if (row.Symbol) rows.push(row);
  }
  return rows;
}

function splitCSVLine(line) {
  const result = [];
  let cur = '', inQ = false;
  for (const c of line) {
    if (c === '"') { inQ = !inQ; }
    else if (c === ',' && !inQ) { result.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  result.push(cur.trim());
  return result;
}

// ── FIFO-LOTS AUFBAUEN ────────────────────────────────────────

/**
 * Konvertiert Lots-Daten in ko-fifo.js kompatibles Format.
 * Kann als Startpunkt für FIFO-Berechnungen verwendet werden.
 */
function buildFifoLots(stockLots, optionLots) {
  const result = {};

  // Aktien-Lots
  for (const lot of stockLots) {
    const sym = lot.UnderlyingSymbol || lot.Symbol;
    if (!sym) continue;
    const qty = parseFloat(lot.Quantity || '0');
    const cost = parseFloat(lot.CostBasis || '0');
    const price = parseFloat(lot.TradePrice || '0');
    const currency = lot.CurrencyPrimary || 'USD';

    if (!result[sym]) result[sym] = [];
    result[sym].push({
      symbol:       sym,
      date:         '',  // Datum nicht in Lots-CSV verfügbar
      qty:          Math.abs(qty),
      costPerUnit:  qty !== 0 ? Math.abs(cost / qty) : price,
      totalCostUsd: Math.abs(cost),
      currency,
      isShort:      qty < 0,
      source:       'lots_csv',
    });
  }

  // Optionen-Lots (Short = Stillhalter, Long = Termingeschäft)
  for (const lot of optionLots) {
    const underlying = lot.UnderlyingSymbol || lot.Symbol?.split(' ')[0];
    const sym = lot.Symbol;
    if (!sym) continue;
    const qty = parseFloat(lot.Quantity || '0');
    const cost = parseFloat(lot.CostBasis || '0');
    const price = parseFloat(lot.TradePrice || '0');
    const strike = parseFloat(lot.Strike || '0');
    const putCall = lot['Put/Call'] || '';
    const expiry = lot.Expiry || '';
    const mult = parseFloat(lot.Multiplier || '100');
    const currency = lot.CurrencyPrimary || 'USD';

    const key = underlying + '_opts';
    if (!result[key]) result[key] = [];
    result[key].push({
      symbol:      sym,
      underlying,
      date:        '',
      qty:         Math.abs(qty),
      costPerUnit: qty !== 0 ? Math.abs(cost / qty) : price,
      totalCostUsd: Math.abs(cost),
      currency,
      isShort:     qty < 0,
      putCall,
      strike,
      expiry,
      multiplier:  mult,
      source:      'lots_csv',
      // Steuerliche Klassifizierung
      taxType:     qty < 0 ? 'stillhalter' : 'termingeschaeft',
    });
  }

  return result;
}

// ── UIQ TAX-AWARE DATEN ───────────────────────────────────────

/**
 * Bereitet Daten für den UIQ Tax-Aware Screener auf.
 * Zeigt: offene Prämien, unrealisierte G/V, Topf-Auslastung.
 */
function buildTaxAware(stockPos, optionPos, stockLots, optionLots) {
  const byUnderlying = {};

  // Aktien-Positionen
  for (const pos of stockPos) {
    const sym = pos.Symbol;
    if (!byUnderlying[sym]) byUnderlying[sym] = initTaxAware(sym);
    byUnderlying[sym].stockQty    = parseFloat(pos.Quantity || '0');
    byUnderlying[sym].stockCostBasis = parseFloat(pos.CostBasisPrice || '0');
    byUnderlying[sym].markPrice   = parseFloat(pos.MarkPrice || '0');
    byUnderlying[sym].currency    = pos.CurrencyPrimary || 'USD';
    byUnderlying[sym].unrealizedPnl = parseFloat(pos.FifoPnlUnrealized || '0');
  }

  // Optionen nach Underlying gruppieren
  for (const lot of optionLots) {
    const underlying = lot.UnderlyingSymbol || lot.Symbol?.split(' ')[0];
    if (!underlying) continue;
    if (!byUnderlying[underlying]) byUnderlying[underlying] = initTaxAware(underlying);

    const qty = parseFloat(lot.Quantity || '0');
    const cost = parseFloat(lot.CostBasis || '0');
    const strike = parseFloat(lot.Strike || '0');
    const putCall = lot['Put/Call'] || '';
    const expiry = lot.Expiry || '';
    const mult = parseFloat(lot.Multiplier || '100');

    if (qty < 0) {
      // Short Option (Stillhalter) — erhaltene Prämie
      byUnderlying[underlying].shortOptions.push({
        symbol: lot.Symbol, qty: Math.abs(qty),
        premium: Math.abs(cost), strike, putCall, expiry, mult,
      });
      byUnderlying[underlying].totalPremiumReceived += Math.abs(cost);
    } else if (qty > 0 && cost > 0) {
      // Long Option (Termingeschäft) — investiertes Kapital
      byUnderlying[underlying].longOptions.push({
        symbol: lot.Symbol, qty: Math.abs(qty),
        cost: Math.abs(cost), strike, putCall, expiry, mult,
      });
      byUnderlying[underlying].totalLongCost += Math.abs(cost);
    }
  }

  return byUnderlying;
}

function initTaxAware(sym) {
  return {
    symbol: sym,
    stockQty: 0, stockCostBasis: 0, markPrice: 0,
    currency: 'USD', unrealizedPnl: 0,
    shortOptions: [], longOptions: [],
    totalPremiumReceived: 0, totalLongCost: 0,
  };
}

function buildLotsSummary(stockPos, optionPos, stockLots, optionLots) {
  // Short-CostBasis = erhaltene Prämien (negativ im CSV)
  const totalPremiumBrutto = optionLots
    .filter(l => parseFloat(l.Quantity || '0') < 0)
    .reduce((s, l) => s + Math.abs(parseFloat(l.CostBasis || '0')), 0);

  // Long-CostBasis mit positivem Wert = Rückkäufe (Glattstellungen)
  const totalRueckkauf = optionLots
    .filter(l => parseFloat(l.Quantity || '0') > 0 && parseFloat(l.CostBasis || '0') > 0)
    .reduce((s, l) => s + parseFloat(l.CostBasis || '0'), 0);

  // Netto = erhaltene Prämien - bezahlte Rückkäufe
  const totalPremiumNetto = totalPremiumBrutto - totalRueckkauf;

  return {
    stockPositions:       stockPos.length,
    optionPositions:      optionPos.length,
    stockLots:            stockLots.length,
    optionLots:           optionLots.length,
    shortOptions:         optionLots.filter(l => parseFloat(l.Quantity||'0') < 0).length,
    longOptions:          optionLots.filter(l => parseFloat(l.Quantity||'0') > 0).length,
    totalPremiumBruttoUsd: Math.round(totalPremiumBrutto * 100) / 100,
    totalRueckkaufUsd:    Math.round(totalRueckkauf * 100) / 100,
    totalPremiumNettoUsd: Math.round(totalPremiumNetto * 100) / 100,
  };
}

// ── KONTOAUSZUG PARSER (Wechselkurse) ────────────────────────

/**
 * Parst den CapTrader Tages-Kontoauszug.
 * Extrahiert IBKR-eigene Wechselkurse — für EZB-unabhängige Umrechnung.
 *
 * @param {string} csvText
 * @returns {KontoauszugResult}
 */
export function parseKontoauszug(csvText) {
  const lines = csvText.split(/\r?\n/);
  const fxRates = {};
  let date = '';
  let accountId = '';
  let kontoName = '';

  for (const line of lines) {
    const p = line.split(',');

    // Datum
    if (p[0] === 'Statement' && p[1] === 'Data' && p[2] === 'Period') {
      const raw = p[3]?.replace(/"/g, '').trim();
      // "Juni 24, 2026" → "2026-06-24"
      const m = raw.match(/(\w+)\s+(\d+),\s+(\d{4})/);
      if (m) {
        const months = {
          'Januar':1,'Februar':2,'März':3,'April':4,'Mai':5,'Juni':6,
          'Juli':7,'August':8,'September':9,'Oktober':10,'November':11,'Dezember':12
        };
        const mon = months[m[1]] || 1;
        date = `${m[3]}-${String(mon).padStart(2,'0')}-${String(m[2]).padStart(2,'0')}`;
      }
    }

    // Kontoinhaber
    if (p[0] === 'Kontoinformation' && p[1] === 'Data' && p[2] === 'Name')
      kontoName = p[3]?.replace(/"/g, '').trim();
    if (p[0] === 'Kontoinformation' && p[1] === 'Data' && p[2] === 'Account')
      accountId = p[3]?.replace(/"/g, '').trim();

    // Wechselkurse (EUR-Basis)
    if (p[0] === 'Wechselkurs der Basiswährung' && p[1] === 'Data') {
      const currency = p[2]?.replace(/"/g, '').trim();
      const rate = parseFloat(p[3]?.replace(/"/g, '').trim() || '0');
      if (currency && rate > 0) fxRates[currency] = rate;
    }
  }

  // Offene Dividenden
  const pendingDividends = [];
  for (const line of lines) {
    const p = line.split(',');
    if (p[0] === 'Offener Dividendenanfall' && p[1] === 'Data' && p[3]) {
      pendingDividends.push({
        assetClass: p[2]?.replace(/"/g,'').trim(),
        currency:   p[3]?.replace(/"/g,'').trim(),
        symbol:     p[4]?.replace(/"/g,'').trim(),
        exDate:     p[5]?.replace(/"/g,'').trim(),
        payDate:    p[6]?.replace(/"/g,'').trim(),
        quantity:   parseFloat(p[7] || '0'),
        tax:        parseFloat(p[8] || '0'),
        grossRate:  parseFloat(p[10] || '0'),
        grossAmount: parseFloat(p[11] || '0'),
        netAmount:  parseFloat(p[12] || '0'),
      });
    }
  }

  return {
    format: 'kontoauszug',
    date,
    accountId,
    kontoName,
    fxRates,        // { USD: 0.8804, GBP: 1.1593, ... }
    pendingDividends,
    summary: {
      date,
      currencies: Object.keys(fxRates).length,
      usdRate: fxRates['USD'] || null,
      gbpRate: fxRates['GBP'] || null,
      pendingDividends: pendingDividends.length,
    },
  };
}

// ── UNIVERSELLER PARSER ───────────────────────────────────────

/**
 * Erkennt Format automatisch und parst entsprechend.
 * @param {string} text
 * @returns {LotsResult|KontoauszugResult|ActivityResult}
 */
export function parseFlexFile(text) {
  const format = detectFormat(text);
  switch (format) {
    case 'lots_csv':     return parseLotsCSV(text);
    case 'kontoauszug':  return parseKontoauszug(text);
    case 'ki_flex_full_csv':    return parseKiFlexFullCSV(text);
    case 'ki_flex_cash_csv':    return parseKiFlexCashCSV(text);
    case 'ki_flex_csv':         return parseKiFlexCSV(text);
    case 'activity_flex_csv':   return parseActivityFlexCSV(text);
    case 'activity_xml':        return parseActivityXML(text);
    case 'activity_csv':        return { format, error: 'Activity CSV Parser — coming soon' };
    case 'transaction_history': return parseTransactionHistory(text);
    default: throw new Error('Unbekanntes Dateiformat. Bitte Flex Query CSV oder XML hochladen.');
  }
}


// ── TRANSACTION HISTORY CSV PARSER ───────────────────────────

/**
 * Parst den CapTrader "Transaction History" CSV Export.
 * (Umsatzübersicht → Export als CSV)
 *
 * Vorteile gegenüber Jahresauszug CSV:
 * - Transaction Type ist eindeutig (Buy/Sell/Assignment)
 * - Kein Code-Rätselraten (O/C/A/Ep)
 * - Leerverkäufe klar erkennbar
 * - Assignment eindeutig (Put vs Call)
 *
 * @param {string} csvText
 * @returns {TransactionResult}
 */
export function parseTransactionHistory(csvText) {
  const lines = csvText.split(/\r?\n/);

  // Header finden
  const thIdx = lines.findIndex(l => l.startsWith('Transaction History,Header'));
  if (thIdx < 0) throw new Error('Kein Transaction History Format erkannt');

  // CSV parsen
  const rows = [];
  for (let i = thIdx; i < lines.length; i++) {
    const row = splitCSVLine(lines[i]);
    if (row[0] === 'Transaction History') rows.push(row);
  }

  const header = rows[0].slice(2).map(h => h.trim());
  const rawData = rows.slice(1)
    .filter(r => r[1] === 'Data')
    .map(r => {
      const obj = {};
      header.forEach((h, i) => obj[h] = (r[i+2] || '').trim());
      return obj;
    });

  // Trades klassifizieren
  const trades = [];
  const dividends = [];
  const interest = [];

  for (const d of rawData) {
    const type = d['Transaction Type'] || '';
    const sym  = d['Symbol'] || '';
    const qty  = parseFloat(d['Quantity'] || '0') || 0;
    const price = parseFloat(d['Price'] || '0') || 0;
    const gross = parseFloat(d['Gross Amount'] || '0') || 0;
    const comm  = parseFloat(d['Commission'] || '0') || 0;
    const date  = d['Date'] || '';
    const cur   = d['Price Currency'] || 'USD';
    const desc  = d['Description'] || '';

    // Option erkennen: Symbol länger als 6 Zeichen mit Ziffern
    const isOption = sym.length > 8 && /\d/.test(sym);
    const underlying = isOption ? sym.split(/\s+/)[0] : sym;

    // Klassifizierung
    let classification = '';
    let assetClass = '';
    let topf = '';

    if (type === 'Buy' && !isOption) {
      classification = qty > 0 ? 'stock_buy' : 'short_sell_cover';
      assetClass = 'Aktien';
      topf = '2_aktien';
    } else if (type === 'Sell' && !isOption) {
      classification = qty < 0 ? 'stock_sell' : 'short_sell_open';
      assetClass = 'Aktien';
      topf = '2_aktien';
    } else if (type === 'Sell' && isOption && qty < 0) {
      classification = 'short_option_open';  // Stillhalter
      assetClass = 'Aktien- und Indexoptionen';
      topf = '1_allgemein';
    } else if (type === 'Buy' && isOption && qty > 0) {
      classification = 'long_option_open';   // Termingeschäft
      assetClass = 'Aktien- und Indexoptionen';
      topf = '3_termin';
    } else if (type === 'Buy' && isOption && qty < 0) {
      classification = 'short_option_close'; // Glattstellung Short
      assetClass = 'Aktien- und Indexoptionen';
      topf = '1_allgemein';
    } else if (type === 'Sell' && isOption && qty > 0) {
      classification = 'long_option_close';  // Glattstellung Long
      assetClass = 'Aktien- und Indexoptionen';
      topf = '3_termin';
    } else if (type === 'Assignment' && qty > 0) {
      classification = 'put_assignment';     // Short Put ausgeübt → Aktien kaufen
      assetClass = 'Aktien';
      topf = '2_aktien';
    } else if (type === 'Assignment' && qty < 0) {
      classification = 'call_assignment';    // Short Call ausgeübt → Aktien liefern
      assetClass = 'Aktien';
      topf = '2_aktien';
    } else if (type === 'Dividend' || type === 'Payment in Lieu') {
      dividends.push({ date, symbol: sym, amount: gross, currency: cur, type, description: desc });
      continue;
    } else if (type === 'Foreign Tax Withholding') {
      dividends.push({ date, symbol: sym, amount: gross, currency: cur, type: 'wht', description: desc });
      continue;
    } else if (type === 'Credit Interest' || type === 'Debit Interest') {
      interest.push({ date, amount: gross, currency: cur, type });
      continue;
    } else {
      continue; // Deposit, Adjustment, etc. ignorieren
    }

    trades.push({
      date,
      dateTime: date + ' 00:00:00',
      assetClass,
      currency: cur,
      symbol: sym,
      underlying,
      description: desc,
      qty,
      price,
      proceeds: gross,
      commFee: comm,
      netAmount: parseFloat(d['Net Amount'] || '0') || 0,
      classification,
      topf,
      isOption,
      // Codes für ko-fifo.js Kompatibilität
      codes: buildCodes(classification),
      // Aus Transaction Type ableitbar
      buySell: type === 'Buy' ? 'BUY' : 'SELL',
      openCloseIndicator: (classification === 'short_option_open' || classification === 'long_option_open' || classification === 'stock_buy') ? 'O' : 'C',
    });
  }

  // Dividenden zusammenfassen
  const divTotal = dividends
    .filter(d => d.type === 'Dividend' || d.type === 'Payment in Lieu')
    .reduce((s, d) => s + d.amount, 0);
  const whtTotal = dividends
    .filter(d => d.type === 'wht')
    .reduce((s, d) => s + Math.abs(d.amount), 0);
  const interestTotal = interest.reduce((s, i) => s + i.amount, 0);

  return {
    format: 'transaction_history',
    period: extractPeriod(lines),
    accountId: extractAccountId(lines),
    trades: trades.sort((a, b) => a.dateTime.localeCompare(b.dateTime)),
    dividends,
    interest,
    summary: {
      totalTrades:      trades.length,
      stockBuys:        trades.filter(t => t.classification === 'stock_buy').length,
      stockSells:       trades.filter(t => t.classification === 'stock_sell').length,
      shortOptions:     trades.filter(t => t.classification === 'short_option_open').length,
      longOptions:      trades.filter(t => t.classification === 'long_option_open').length,
      assignments:      trades.filter(t => t.classification.includes('assignment')).length,
      dividendsUSD:     Math.round(divTotal * 100) / 100,
      whtUSD:           Math.round(whtTotal * 100) / 100,
      interestUSD:      Math.round(interestTotal * 100) / 100,
    },
  };
}

function buildCodes(classification) {
  switch(classification) {
    case 'short_option_open':  return ['O'];          // Stillhalter eröffnen
    case 'long_option_open':   return ['O'];           // Long Option kaufen
    case 'short_option_close': return ['C'];           // Short glattstellen
    case 'long_option_close':  return ['C'];           // Long verkaufen
    case 'put_assignment':     return ['A', 'O'];      // Put ausgeübt → Aktien kaufen
    case 'call_assignment':    return ['A', 'C'];      // Call ausgeübt → Aktien liefern
    case 'stock_buy':          return ['O'];
    case 'stock_sell':         return ['C'];
    default: return ['O'];
  }
}

function extractPeriod(lines) {
  const l = lines.find(l => l.includes('Period'));
  return l ? l.split(',').slice(-1)[0].replace(/"/g,'').trim() : '';
}

function extractAccountId(lines) {
  const l = lines.find(l => l.includes('Account,U'));
  return l ? l.split(',').find(p => p.startsWith('U')) || '' : '';
}

// ── ACTIVITY FLEX QUERY CSV PARSER ───────────────────────────

/**
 * Parst den CapTrader "Kontoumsatz-Flex-Query" CSV Export.
 * 
 * Struktur:
 *   BOF  → Datei-Header
 *   BOS POST → Open Positions (13 Spalten)
 *   BOS TRNT → Trades (31 Spalten inkl. FXRateToBase, CostBasis)
 *   BOS RATE → Wechselkurse je Tag (5850+ Zeilen)
 *
 * Vorteile:
 *   ✅ FXRateToBase direkt je Trade → kein EZB-API-Call nötig
 *   ✅ CostBasis = IBKR FIFO-Einstand → kein eigenes FIFO nötig
 *   ✅ FifoPnlRealized = bereits berechneter G/V
 *   ✅ Buy/Sell + OpenCloseIndicator eindeutig
 *   ✅ ISIN für ETF-Erkennung
 *
 * @param {string} csvText
 * @returns {ActivityFlexResult}
 */
export function parseActivityFlexCSV(csvText) {
  const lines = csvText.split(/\r?\n/);

  // Sektionen lokalisieren
  const bosIdxs = {};
  lines.forEach((l, i) => {
    const p = splitCSVLine(l);
    if (p[0] === 'BOS') bosIdxs[p[1]] = i;
  });

  // Meta-Daten aus BOF
  const bofLine = lines.find(l => l.startsWith('"BOF"'));
  const bofParts = bofLine ? splitCSVLine(bofLine) : [];
  const accountId = bofParts[1] || '';
  const queryName  = bofParts[2] || '';
  const fromDate   = bofParts[4] || '';
  const toDate     = bofParts[5] || '';

  // Open Positions (BOS POST)
  const postStart = (bosIdxs['POST'] || 0) + 1;
  const postEnd   = bosIdxs['TRNT'] || postStart;
  const positions = parseSection(lines, postStart, postEnd)
    .filter(r => r.Symbol && r.Quantity);

  // Trades (BOS TRNT)
  const trntStart = (bosIdxs['TRNT'] || 0) + 1;
  const trntEnd   = bosIdxs['RATE'] || lines.length;
  const allTrades = parseSection(lines, trntStart, trntEnd);
  const trades = allTrades.filter(r =>
    r['AssetClass'] === 'STK' || r['AssetClass'] === 'OPT'
  );

  // Wechselkurse (BOS RATE)
  const rateStart = (bosIdxs['RATE'] || 0) + 1;
  const rateLines = lines.slice(rateStart);
  const fxRateMap = parseRates(rateLines);

  // Trades klassifizieren und in ko-fifo.js Format konvertieren
  const fifoTrades = trades.map(t => convertToFifoTrade(t));

  // Positionen für FIFO-Lots aufbereiten
  const fifoLots = buildActivityFifoLots(positions, fxRateMap, toDate);

  return {
    format:      'activity_flex_csv',
    accountId,
    queryName,
    fromDate,
    toDate,
    trades:      fifoTrades,
    positions,
    fxRateMap,
    fifoLots,
    summary:     buildActivitySummary(fifoTrades, positions, fxRateMap),
  };
}

function parseRates(lines) {
  const map = {};
  // Header: "Date/Time","FromCurrency","ToCurrency","Rate"
  const reader = lines.slice(1); // Header überspringen
  for (const line of reader) {
    if (!line.trim()) continue;
    const p = splitCSVLine(line);
    if (!p[0] || !p[0].match(/^\d{4}/)) continue;
    const date = p[0].slice(0, 10); // "2026-01-01"
    const from = p[1];
    const rate = parseFloat(p[3]) || 0;
    if (from && rate) map[`${from}:${date}`] = rate;
  }
  return map;
}

function convertToFifoTrade(t) {
  const assetClass = t['AssetClass'] === 'STK'
    ? 'Aktien'
    : 'Aktien- und Indexoptionen';

  const buySell = t['Buy/Sell'] || '';
  const oci     = t['Open/CloseIndicator'] || '';
  const qty     = parseFloat(t['Quantity'] || '0');
  const putCall = t['Put/Call'] || '';
  const notes   = (t['Notes/Codes'] || '').split(/[;,]/).map(c => c.trim()).filter(Boolean);

  // Klassifizierung
  let classification = '';
  if (t['AssetClass'] === 'STK') {
    if (buySell === 'BUY'  && oci === 'O') classification = 'stock_buy';
    else if (buySell === 'SELL' && oci === 'C') classification = 'stock_sell';
    else if (buySell === 'SELL' && oci === 'O') classification = 'short_sell_open';
    else if (buySell === 'BUY'  && oci === 'C') classification = 'short_sell_cover';
    else if (notes.includes('A') && buySell === 'BUY')  classification = 'put_assignment';
    else if (notes.includes('A') && buySell === 'SELL') classification = 'call_assignment';
  } else {
    if (buySell === 'SELL' && oci === 'O') classification = putCall === 'P' ? 'short_put' : 'short_call';
    else if (buySell === 'BUY' && oci === 'O') classification = putCall === 'P' ? 'long_put' : 'long_call';
    else if (oci === 'C' && notes.includes('Ep')) classification = 'option_expired';
    else if (oci === 'C' && notes.includes('A'))  classification = 'option_assigned';
    else if (oci === 'C') classification = buySell === 'BUY' ? 'short_option_close' : 'long_option_close';
  }

  const fxRate   = parseFloat(t['FXRateToBase'] || '1') || 1;
  const proceeds = parseFloat(t['Proceeds'] || '0');
  const costBasis = parseFloat(t['CostBasis'] || '0');
  const fifoPnl  = parseFloat(t['FifoPnlRealized'] || '0');

  return {
    // Standard-Felder (ko-fifo.js kompatibel)
    assetClass,
    currency:    t['CurrencyPrimary'] || 'USD',
    symbol:      t['Symbol'] || '',
    underlying:  t['UnderlyingSymbol'] || t['Symbol'] || '',
    description: t['Description'] || '',
    dateTime:    (t['DateTime'] || '').replace(';', ' '),
    date:        (t['TradeDate'] || '').slice(0, 10),
    qty:         buySell === 'BUY' ? Math.abs(qty) : -Math.abs(qty),
    price:       parseFloat(t['TradePrice'] || '0'),
    proceeds,
    commFee:     parseFloat(t['IBCommission'] || '0'),
    codes:       notes,

    // Flex-spezifisch
    buySell,
    openCloseIndicator: oci,
    classification,
    putCall,
    strike:      parseFloat(t['Strike'] || '0') || null,
    expiry:      t['Expiry'] || '',
    multiplier:  parseFloat(t['Multiplier'] || '1'),
    isin:        t['ISIN'] || '',
    settleDate:  t['SettleDateTarget'] || '',

    // IBKR FIFO-Daten (direkt verwendbar!)
    fxRateToBase:   fxRate,
    costBasisUsd:   costBasis,
    costBasisEur:   round2(Math.abs(costBasis) * fxRate),
    proceedsEur:    round2(proceeds * fxRate),
    fifoPnlUsd:     fifoPnl,
    fifoPnlEur:     round2(fifoPnl * fxRate),
  };
}

function buildActivityFifoLots(positions, fxRateMap, toDate) {
  const lots = {};
  for (const pos of positions) {
    const sym = pos.Symbol;
    const qty = parseFloat(pos.Quantity || '0');
    if (!sym || qty === 0) continue;

    const currency = pos.CurrencyPrimary || 'USD';
    // Open Positions haben CostBasisPrice (pro Aktie) nicht CostBasis
    const costBasisPrice = parseFloat(pos.CostBasisPrice || '0');
    const costBasis = costBasisPrice * Math.abs(qty);  // Gesamt-Einstand
    const fxKey = `${currency}:${toDate}`;
    const fxRate = fxRateMap[fxKey] || 1;

    if (!lots[sym]) lots[sym] = [];
    lots[sym].push({
      symbol:       sym,
      date:         toDate,
      qty:          Math.abs(qty),
      costPerUnit:  qty !== 0 ? Math.abs(costBasis / qty) : 0,
      totalCostUsd: Math.abs(costBasis),
      totalCostEur: round2(Math.abs(costBasis) * fxRate),
      currency,
      fxRate,
      isShort:      qty < 0,
      source:       'activity_flex',
    });
  }
  return lots;
}

function buildActivitySummary(trades, positions, fxRateMap) {
  const stk = trades.filter(t => t.assetClass === 'Aktien');
  const opt = trades.filter(t => t.assetClass !== 'Aktien');
  const shortOpts = opt.filter(t => t.classification?.includes('short'));
  const longOpts  = opt.filter(t => t.classification?.includes('long'));

  // ── Z.21 / Z.24 nach §20 Abs.1 Nr.11 + Abs.2 Satz 1 Nr.3 EStG ──────────
  // Steuerrechtlich: Stillhalterprämie = sofort Z.21-Einkommen im Jahr der Einnahme
  // (Cash-Basis, kein FIFO-P&L-Matching nötig — validiert gegen PWC 2024, Δ=0,01 EUR)
  //
  // Z.21 = alle SELL-netCashEur (positiv = Prämieneinnahmen)
  // Z.24 = alle BUY-netCashEur  (negativ = Rückkauf-/Schließungskosten)
  // Quelle: netCashEur = netCash × fxRateToBase (bereits in _xmlAggregateOrder berechnet)
  const z21SellsEur = opt
    .filter(t => t.buySell?.includes('SELL'))
    .reduce((s,t) => s + (t.netCashEur ?? t.netCashUsd ?? 0), 0);

  const z24BuysEur = opt
    .filter(t => t.buySell === 'BUY')
    .reduce((s,t) => s + (t.netCashEur ?? t.netCashUsd ?? 0), 0);

  // Legacy-Felder (rückwärtskompatibel, basieren jetzt auf netCash)
  const premBrutto = Math.abs(z21SellsEur);
  const rueckkauf  = Math.abs(z24BuysEur);

  return {
    fromDate:             trades[0]?.date || '',
    toDate:               trades[trades.length-1]?.date || '',
    totalTrades:          trades.length,
    stockBuys:            stk.filter(t => t.classification === 'stock_buy').length,
    stockSells:           stk.filter(t => t.classification === 'stock_sell').length,
    shortOptions:         shortOpts.length,
    longOptions:          longOpts.length,
    fxCurrencies:         Object.keys(fxRateMap).map(k => k.split(':')[0])
                           .filter((v,i,a) => a.indexOf(v)===i).length,
    // Z.21 — Stillhalterprämien (§20 Abs.1 Nr.11 EStG, Cash-Basis)
    z21_optGainsEur:      round2(z21SellsEur),
    // Z.24 — Schließungskosten/Rückkäufe (§20 Abs.2 S.1 Nr.3 EStG, Cash-Basis)
    z24_optLossesEur:     round2(z24BuysEur),
    // Netto (informativ)
    optNettoEur:          round2(z21SellsEur + z24BuysEur),
    // Legacy-Felder (rückwärtskompatibel)
    premiumBruttoEur:     round2(premBrutto),
    rueckkaufEur:         round2(rueckkauf),
    premiumNettoEur:      round2(premBrutto - rueckkauf),
  };
}


// ── ANRECHENBARE QUELLENSTEUER (Anlage KAP Zeile 41) ─────────────────────────
// Mit DBA: Spalte „anrechenbar“ der BZSt-Übersicht (Dividenden, Stand 01.01.2024).
// IE, NO, GB: 0, weil Ermäßigungsanspruch besteht bzw. keine Steuer anfällt.
// Muss mit engine/config.py übereinstimmen (geprüft in tests/test_kap.mjs).
export const QST_HOECHSTSATZ = {
  US: .15, DK: .15, NL: .15, CH: .15, SE: .15, FI: .15, AT: .15, BE: .15, ES: .15, IT: .15,
  PL: .15, JP: .15, CA: .15, PT: .15, LU: .15, AU: .15, FR: .128, IE: 0, NO: 0, GB: 0, DE: 0,
};
// Ohne DBA: § 32d Abs. 5 Satz 1 EStG, gezahlte Steuer bis 25 % des einzelnen Ertrags.
export const QST_OHNE_DBA = { BR: .25 };

/**
 * Buchungen mehrerer Dateien zusammenführen. Überlappen sich Dateien, zählt jede
 * Buchung einmal; zwei gleiche Buchungen in EINER Datei bleiben zwei Buchungen.
 * Gleiche Regel wie vereinige() in engine/quellensteuer.py.
 */
export function vereinigeQstBuchungen(listen) {
  const out = new Map(), tag = d => String(d || '').replace(/-/g, '').slice(0, 8);
  for (const liste of listen) {
    const je = new Map();
    for (const b of liste) {
      const k = JSON.stringify([tag(b.datum), tag(b.gebucht), b.symbol, b.aktion || '', b.steuer, b.text || '', b.eur.toFixed(4)]);
      je.has(k) ? je.get(k).push(b) : je.set(k, [b]);
    }
    for (const [k, v] of je) if (v.length > (out.get(k)?.length || 0)) out.set(k, v);
  }
  return [...out.values()].flat();
}

/**
 * Anrechenbare Quellensteuer eines Steuerjahres. Die Grenze gilt je einzelnem
 * Kapitalertrag (§ 32d Abs. 5 EStG). Dividende, Steuer und Erstattung gehören über
 * die actionID zusammen (sonst Symbol + Ausschüttungsdatum); das Steuerjahr richtet
 * sich nach der Dividende, auch wenn die Erstattung im Folgejahr gebucht wird.
 * Nicht zuordenbare Buchungen werden nicht angesetzt, sondern in `unbekannt` gemeldet.
 */
export function berechneAnrechenbareQst(buchungen, jahr) {
  const je = {}, laender = {};
  for (const b of buchungen) {
    if (b.land) laender[b.symbol] = b.land;
    const k = b.aktion || b.symbol + b.datum;
    const e = je[k] = je[k] || { symbol: b.symbol, land: '', div: 0, qst: 0, jahr: '', steuerjahr: b.datum.slice(0, 4) };
    if (b.land) e.land = b.land;
    if (b.steuer) e.qst -= b.eur; else { e.div += b.eur; e.jahr = e.jahr || b.datum.slice(0, 4); }
  }
  let einbehalten = 0, anrechenbar = 0; const unbekannt = new Set();
  for (const e of Object.values(je)) {
    if ((e.jahr || e.steuerjahr) !== String(jahr) || Math.abs(e.qst) < 0.005) continue;
    const land = e.land || laender[e.symbol] || '';
    const satz = QST_HOECHSTSATZ[land] ?? QST_OHNE_DBA[land];
    einbehalten += e.qst;
    if (!e.jahr) unbekannt.add(`${e.symbol} (Steuer ohne zugehörige Dividende)`);
    else if (satz === undefined) unbekannt.add(`${e.symbol} (Land ${land || 'unbekannt'})`);
    else anrechenbar += e.anrechenbar = Math.max(0, Math.min(e.qst, e.div * satz));
  }
  return { einbehalten: round2(einbehalten), anrechenbar: round2(anrechenbar), unbekannt: [...unbekannt], jeErtrag: je };
}

// ── OPTIONSBESTAND PRÜFEN ────────────────────────────────────────────────────
/**
 * Optionen eines Steuerjahres. Verkaufte Optionen: Prämie bei Zufluss, Glattstellung bei
 * Zahlung (§ 20 Abs. 1 Nr. 11 EStG). Gekaufte: Erlös abzüglich Kaufpreis nach FIFO im Jahr
 * des Verkaufs, Verfall = Verlust des Kaufpreises (§ 20 Abs. 2 Satz 1 Nr. 3 EStG).
 * Ausübung wird gemeldet. Gleiche Regeln wie engine/optionen.py (tests/optionen_faelle.json).
 */
export function rechneOptionen(trades, jahr, start = null) {
  jahr = String(jahr); const EPS = 1e-6, pos = {}, lots = {}, name = {};
  const e = { praemien: 0, glattstellung: 0, gewinn: 0, verlust: 0, einzeln: [], fehler: [] };
  let begonnen = false;
  const beginn = () => {
    // Kaufpreise der Vorjahre gelten nur, wenn sie den Bestand laut Broker genau erklären.
    // Sonst bleibt der Altbestand mit unbekanntem Preis vorn in der Reihe (Meldung beim Verkauf).
    for (const k of new Set([...Object.keys(pos), ...Object.keys(start || {}), ...Object.keys(lots)])) {
      const ist = pos[k] || 0, soll = start ? start[k] || 0 : ist, lang = Math.max(0, soll);
      if (Math.abs(ist - soll) > EPS || Math.abs((lots[k] || []).reduce((s, l) => s + l.m, 0) - lang) > EPS)
        lots[k] = lang > EPS ? [{ m: lang, c: NaN }] : [];
      pos[k] = soll;
    }
  };
  for (const t of trades) {
    const j = t.datum.slice(0, 4); if (j > jahr) break;
    const ziel = j === jahr; if (ziel && !begonnen) { beginn(); begonnen = true; }
    const { k, q, eur } = t, notiz = (t.notiz || '').split(/[;,]/);
    name[k] = name[k] || t.name; lots[k] = lots[k] || [];
    const davor = pos[k] || 0; pos[k] = davor + q;
    if (Math.abs(q) < EPS) continue;
    if (q > 0) {
      const zu = Math.min(q, Math.max(0, -davor)), auf = q - zu;
      if (ziel) e.glattstellung += eur * zu / q;
      if (auf > EPS) lots[k].push({ m: auf, c: Math.abs(eur) >= .005 ? -eur * auf / q : NaN });   // Zugang ohne Zahlung: Kaufpreis unbekannt
      continue;
    }
    const n = -q, zu = Math.min(n, Math.max(0, davor)), auf = n - zu;
    if (ziel) e.praemien += eur * auf / n;
    if (zu < EPS) continue;
    let rest = zu, kosten = 0;
    while (rest > EPS && lots[k].length) {
      const l = lots[k][0], nimm = Math.min(l.m, rest), c = l.c * nimm / l.m;
      kosten += c; rest -= nimm; l.c -= c; l.m -= nimm; if (l.m < EPS) lots[k].shift();
    }
    if (!ziel) continue;
    if (rest > EPS || Number.isNaN(kosten)) { e.fehler.push(`${name[k]}: gekaufte Option, Kaufpreis fehlt. Bitte die Datei mit dem Kauf laden.`); continue; }
    if (Math.abs(eur) < .005 && !notiz.includes('Ep')) { e.fehler.push(`${name[k]}: gekaufte Option ausgeübt oder ohne Erlös ausgebucht. Bitte einzeln prüfen.`); continue; }
    const g = eur * zu / n - kosten; if (g >= 0) e.gewinn += g; else e.verlust += g;
    e.einzeln.push({ name: name[k], datum: t.datum, menge: zu, erloes: eur * zu / n, kosten, ergebnis: g, art: Math.abs(eur) < .005 ? 'Verfall' : 'Verkauf' });
  }
  return e;
}

const uhrzeit = d => String(d || '').replace(/\D/g, '').slice(8, 14);
const tidZahl = t => /^\d+$/.test(t.tid || '') ? BigInt(t.tid) : 0n;
// Eine Reihenfolge für Browser und Engine (ordnung() in engine/optionen.py): Tag, Uhrzeit,
// transactionID als Zahl, danach Reihenfolge der Datei.
const vergleiche = (a, b) => {
  const x = a.datum + '|' + uhrzeit(a.zeit), y = b.datum + '|' + uhrzeit(b.zeit), i = tidZahl(a), k = tidZahl(b);
  return x < y ? -1 : x > y ? 1 : i < k ? -1 : i > k ? 1 : 0;
};
function alleTrades(dateien, feld) {
  // Dubletten (überlappende Dateien) nur bei gleicher transactionID und gleichem Inhalt
  const alle = new Map();
  for (const d of dateien) for (const t of d[feld] || []) alle.set(t.tid ? JSON.stringify(t) : Symbol(), t);
  return [...alle.values()].sort(vergleiche);
}

/** Trades ohne transactionID oder mit mehrfach vergebener Nummer sind nicht sicher zuzuordnen. */
function pruefeNummern(trades) {
  const n = new Map(), aus = new Set();
  for (const t of trades) {
    if (!t.tid) aus.add('Trades ohne transactionID. Bitte das Feld „Transaction ID“ in der Flex Query aktivieren.');
    else if (n.has(t.tid)) aus.add(`transactionID ${t.tid} steht bei verschiedenen Trades.`);
    n.set(t.tid, t);
  }
  return [...aus];
}

/** Trades desselben Kontrakts am selben Tag, deren Reihenfolge die Datei nicht hergibt. */
export function unklareReihenfolge(trades, jahr) {
  const gruppen = {}, aus = {}, zahl = t => /^\d+$/.test(t.tid || '');
  for (const t of trades) if (t.datum.slice(0, 4) <= String(jahr) && Math.abs(t.q) > 1e-6) (gruppen[t.k + '|' + t.datum] ||= []).push(t);
  for (const g of Object.values(gruppen)) for (const [i, a] of g.entries()) for (const b of g.slice(i + 1)) {
    const za = uhrzeit(a.zeit), zb = uhrzeit(b.zeit);
    if (!za !== !zb || (za === zb && (!zahl(a) || !zahl(b) || tidZahl(a) === tidZahl(b)))) aus[a.k] = a.name;
  }
  return Object.values(aus);
}

/** Optionsergebnis über alle geladenen Dateien, Anfangsbestand laut Vorjahresdatei. */
export function optionenAusDateien(dateien, jahr) {
  const vorjahr = dateien.filter(d => d.von.startsWith(String(+jahr - 1)) && d.offen);
  const start = vorjahr.length ? Object.fromEntries(vorjahr.flatMap(d => d.offen.map(p => [p.k, p.q]))) : null;
  return rechneOptionen(alleTrades(dateien, 'trades'), jahr, start);
}

/** Verkaufte Aktien: Summe aller Trades muss dem Endbestand laut Broker entsprechen. */
export function pruefeAktienbestand(dateien, jahr) {
  jahr = String(jahr); const pos = {}, name = {}, verkauft = new Set(), ende = {};
  for (const t of alleTrades(dateien, 'aktien')) {
    if (t.datum.slice(0, 4) > jahr) break;
    pos[t.k] = (pos[t.k] || 0) + t.q; name[t.k] = name[t.k] || t.name;
    if (t.datum.startsWith(jahr) && t.q < 0) verkauft.add(t.k);
  }
  const aktuell = dateien.filter(d => d.von.startsWith(jahr) && d.aktienOffen);
  for (const d of aktuell) for (const p of d.aktienOffen) ende[p.k] = p.q;
  const nummern = verkauft.size ? pruefeNummern(alleTrades(dateien, 'aktien')) : [];
  return [...nummern, ...[...verkauft].flatMap(k => !aktuell.length
    ? [`${name[k]}: Aktienverkauf, Endbestand nicht belegbar. In der Datei für ${jahr} fehlt der Abschnitt OpenPositions.`]
    : Math.abs(pos[k] - (ende[k] || 0)) > 1e-4
      ? [`${name[k]}: Der Aktienverkauf ist falsch oder gar nicht im Ergebnis enthalten. Käufe fehlen oder es gab eine Kapitalmaßnahme (Bestand laut Dateien ${pos[k]}, laut Broker ${ende[k] || 0}). Bitte alle Jahresdateien seit Depoteröffnung laden.`]
      : [])];
}

/**
 * Meldet alle Fälle, in denen der Optionsbestand am Jahresanfang nicht belegt ist oder
 * das Ergebnis gekaufter Optionen nicht berechnet werden kann. Gleiche Regeln wie engine/neuberechnung.py.
 * datei: { von, trades:[{k,name,q,bar,datum}], offen:[{k,name,q}]|null, vor:[k], vorAb }
 * Kern: Anfangsbestand + Trades = Endbestand. Ohne Endbestand gibt es immer eine Meldung.
 */
export function pruefeOptionsbestand(dateien, jahr) {
  jahr = String(jahr); const vj = String(+jahr - 1), pos = {}, name = {}, meldung = new Set();
  if (new Set(dateien.map(d => d.depot).filter(Boolean)).size > 1) meldung.add('Die Dateien gehören zu verschiedenen Konten. Bitte jedes Konto einzeln auswerten.');
  for (const d of dateien) if (d.von.startsWith(jahr)) for (const h of d.hinweise || []) meldung.add(`Datei ${jahr}: ${h}`);
  const trades = alleTrades(dateien, 'trades');
  const imJahr = trades.filter(t => t.datum.startsWith(jahr));
  const vorjahr = dateien.filter(d => d.von.startsWith(vj) && d.offen), aktuell = dateien.filter(d => d.von.startsWith(jahr) && d.offen);
  const belegt = vorjahr.length > 0;
  for (const d of vorjahr) for (const p of d.offen) { pos[p.k] = p.q; name[p.k] = p.name; }
  if (!belegt) for (const t of trades) if (t.datum < jahr) { pos[t.k] = (pos[t.k] || 0) + t.q; name[t.k] = t.name; }
  // Altbestand laut PriorPeriodPosition, den der Anfangsbestand nicht kennt
  const unklar = new Set(dateien.filter(d => d.von.startsWith(jahr)).flatMap(d => (d.vor || [])
    .filter(k => !pos[k] && !imJahr.some(t => t.k === k && t.datum <= (d.vorAb || '')))));
  const anfang = Object.keys(pos).filter(k => Math.abs(pos[k]) > 1e-6);
  for (const t of imJahr) {
    name[t.k] = name[t.k] || t.name;
    pos[t.k] = (pos[t.k] || 0) + t.q;
    if (unklar.has(t.k)) meldung.add(`${t.name}: Bestand aus dem Vorjahr. Kauf oder Verkauf ist unklar. Bitte die Datei für ${vj} laden oder prüfen.`);
  }
  if (aktuell.length) {
    const ende = {}; for (const d of aktuell) for (const p of d.offen) ende[p.k] = p.q;
    // auch Optionen, die der Broker am Jahresende meldet, zu denen aber kein Trade in den Dateien steht
    const gemeldet = aktuell.flatMap(d => d.offen.filter(p => p.opt)); for (const p of gemeldet) name[p.k] ||= p.name;
    for (const k of new Set([...imJahr.map(t => t.k), ...anfang, ...gemeldet.map(p => p.k)]))
      if (!unklar.has(k) && Math.abs((pos[k] || 0) - (ende[k] || 0)) > 1e-6) meldung.add(`${name[k]}: Bestand am Jahresende errechnet ${pos[k] || 0}, laut Broker ${ende[k] || 0}.`);
  } else if (imJahr.length || anfang.length) meldung.add(`Optionsbestand nicht belegbar: In der Datei für ${jahr} fehlt der Abschnitt OpenPositions.`);
  for (const f of optionenAusDateien(dateien, jahr).fehler) meldung.add(f);
  for (const m of pruefeNummern(trades)) meldung.add(m);
  // Zahlungen laut Kontoauszug (Statement of Funds) müssen auf den Cent zu den Trades passen
  // Vorjahre zählen mit, weil sie die Kaufpreise liefern
  for (const d of dateien) {
    const y = d.von.slice(0, 4); if (y > jahr || d.konto === undefined || d.konto === null) continue;
    const ist = trades.filter(t => t.cat === 'OPT' && t.datum.startsWith(y)).reduce((s, t) => s + t.eur, 0);
    if (Math.abs(d.konto - ist) > .05) meldung.add(`Optionen ${y}: Zahlungen laut Trades ${ist.toFixed(2)} EUR, laut Kontoauszug ${d.konto.toFixed(2)} EUR. Trades fehlen oder sind doppelt.`);
  }
  for (const n of unklareReihenfolge(trades, jahr)) meldung.add(`${n}: mehrere Trades am selben Tag, Reihenfolge nicht feststellbar. Bitte einzeln prüfen.`);
  return [...meldung];
}

// ── ACTIVITY XML PARSER ──────────────────────────────────────────────────────
//
// Parst den CapTrader Flex Query XML Export (format="XML" in der Query-Konfiguration).
// Implementiert: ROADMAP 2.8 (XML-Migration), 07.08.2026
//
// Datenbasis: Echte CapTrader-Exports 2023–2026 (4 Files, analysiert 07.08.2026).
//
// Sektionen (alle 4 Jahre konsistent):
//   Trades        → Fills mit fifoPnlRealized bei Close-Trades
//   OptionEAE     → Assignment/Expiry/Exercise-Paare (OPT + STK)
//   CashTransactions → Dividenden (DIV) + Quellensteuer (FRTAX)
//   OpenPositions → aktueller Depotstand
//   StmtFunds     → Kapitalflussrechnung (Backup für Dividenden)
//
// Wichtige Erkenntnisse aus der XML-Analyse:
//   - KEINE ClosedLots-Sektion (CapTrader liefert diese nicht)
//   - P&L steckt im Close-Trade (openCloseIndicator='C', fifoPnlRealized)
//   - Einnahmen/Kosten = Cash-Basis (§20 EStG): SELL-netCash=Z.21, BUY-netCash=Z.24
//     (validiert vs. PWC 2024: Δ=0,01 EUR Rundung; kein FIFO-Matching nötig)
//   - Teilfills: mehrere Trade-Einträge pro ibOrderID → über ibOrderID aggregieren
//   - OPT notes-Codes: Ep=Verfall, A=Assignment, P=Combo, MLG=ManualLeg
//   - Doppelzeilen in StmtFunds: nur BaseCurrency-Zeilen verwenden
//
// Output-Schema: identisch zu parseActivityFlexCSV() für nahtlose Integration.

const FLEX_DATUM = ['fromDate', 'toDate', 'tradeDate', 'dateTime', 'reportDate', 'settleDate', 'date', 'expiry'];
const FLEX_MIT_DATUM = ['FlexStatement', 'Trade', 'OptionEAE', 'CashTransaction', 'CorporateAction', 'StatementOfFundsLine', 'OpenPosition', 'PriorPeriodPosition', 'ConversionRate'];

/** Einheitliche Schreibweise oder null, wenn Format, Kalenderdatum oder Uhrzeit nicht stimmen (auch bei Zeitzonen). Gleiche Regeln: engine/eingabe.py */
export function flexDatum(v) {
  const t = /^(\d{4})(-?)(\d\d)\2(\d\d)(?:[;, T]?(\d\d)(:?)(\d\d)\6(\d\d))?$/.exec(v); if (!t) return null;
  const [, j, , m, d, h, , min, s] = t, tag = new Date(Date.UTC(+j, +m - 1, +d));
  if (+j < 1000 || tag.getUTCMonth() !== +m - 1 || tag.getUTCDate() !== +d || h && (h > '23' || min > '59' || s > '59')) return null;
  return `${j}-${m}-${d}` + (h ? `;${h}:${min}:${s}` : '');
}

/**
 * Flex-Query-XML lesen und vereinheitlichen. Alle Auswertungen (Anlage KAP, FIFO-Dokumentation) arbeiten mit dem Ergebnis.
 * - Datum immer yyyy-MM-dd, Datum mit Zeit yyyy-MM-dd;HH:mm:ss
 * - Tagesauszüge („Breakout by Day“) zu einem Auszug zusammengefasst
 * - Cash Transactions ohne Ebene „Summary“: Die Einzelbuchungen (Detail) treten an ihre Stelle, die Summen sind gleich
 * - Kurs 1 bei Fremdwährung: Tageskurs aus ConversionRates, sonst aus den Trades des Tages
 * @returns {{doc, fehler: string, hinweise: string[]}} fehler: Datei nicht verwenden
 */
export function leseFlexXML(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml'), hinweise = [], alle = s => [...doc.querySelectorAll(s)];
  const ende = fehler => ({ doc, fehler, hinweise });
  const kaputt = doc.querySelector('parsererror');
  if (kaputt) return ende('XML konnte nicht geparst werden: ' + kaputt.textContent.slice(0, 200));
  const auszuege = alle('FlexStatement');
  if (!auszuege.length) return ende('Kein FlexStatement gefunden');

  // Datumsangaben
  for (const tag of FLEX_MIT_DATUM) for (const e of alle(tag)) for (const n of FLEX_DATUM) {
    const v = (e.getAttribute(n) || '').trim(); if (!/\d/.test(v)) continue;
    const neu = flexDatum(v);
    if (!neu) return ende(`Das Datumsformat wird nicht erkannt (${tag}, ${n}: „${v}“). Bitte in der Flex Query yyyy-MM-dd und HH:mm:ss einstellen und die Datei neu abrufen.`);
    if (neu !== e.getAttribute(n)) e.setAttribute(n, neu);
  }

  // Konto und Basiswährung
  if (new Set(auszuege.map(s => s.getAttribute('accountId'))).size > 1) return ende('Die Datei enthält mehrere Konten. Bitte für jedes Konto eine eigene Datei abrufen und einzeln auswerten.');
  const waehrungen = [...alle('AccountInformation').map(e => e.getAttribute('currency')), ...alle('StatementOfFundsLine').filter(e => e.getAttribute('levelOfDetail') === 'BaseCurrency').map(e => e.getAttribute('currency'))].filter(Boolean);
  // Ein Kurs ungleich 1 für EUR verrät eine fremde Basiswährung auch ohne diese Angaben
  const euroKurs = ['Trade', 'CashTransaction', 'CorporateAction', 'StatementOfFundsLine'].flatMap(alle).some(e => e.getAttribute('currency') === 'EUR' && ![0, 1].includes(parseFloat(e.getAttribute('fxRateToBase') || '0')) && ['amount', 'netCash', 'proceeds'].some(n => parseFloat(e.getAttribute(n) || '0')));
  const basis = waehrungen.find(c => c !== 'EUR') || (euroKurs ? 'nicht EUR' : '');
  if (!waehrungen.length && !basis) hinweise.push('Die Basiswährung des Kontos ist aus der Datei nicht erkennbar. Die Werte stimmen nur bei Basiswährung EUR. Bitte den Abschnitt „Account Information“ oder im „Statement of Funds“ die Ebene der Basiswährung einschalten.');
  if (basis) return ende(`Die Basiswährung des Kontos ist ${basis}. Refundex rechnet nur mit Konten in EUR, alle Beträge wären falsch.`);

  // Tagesauszüge: Bewegungen aus allen Tagen, Bestände nur vom letzten Tag
  if (auszuege.length > 1) {
    const l = auszuege.sort((a, b) => a.getAttribute('fromDate').localeCompare(b.getAttribute('fromDate'))), letzter = l[l.length - 1], tag = d => Date.parse(d) / 864e5;
    for (let i = 1; i < l.length; i++) {
      const vor = l[i - 1].getAttribute('toDate'), ab = l[i].getAttribute('fromDate');
      if (ab <= vor) return ende(`Die Auszüge in der Datei überschneiden sich (${vor} und ${ab}).`);
      if (tag(ab) - tag(vor) > 5) hinweise.push(`In der Datei fehlen die Tage zwischen ${vor} und ${ab}.`);
    }
    for (const s of l) if (s !== letzter) for (const k of ['OpenPositions', 'CashReport']) for (const e of [...s.querySelectorAll(k)]) e.remove();
    for (const s of l) { s.parentNode.appendChild(s); s.setAttribute('fromDate', l[0].getAttribute('fromDate')); s.setAttribute('toDate', letzter.getAttribute('toDate')); }
  }

  // Fehlende Abschnitte ergäben ohne Meldung 0 EUR. Ein leerer Abschnitt (keine Vorgänge) ist in Ordnung.
  for (const [k, name] of [['Trades', 'Trades'], ['CashTransactions', 'Cash Transactions'], ['CorporateActions', 'Corporate Actions'], ['StmtFunds', 'Statement of Funds']])
    if (!doc.querySelector(k)) hinweise.push(`Der Abschnitt „${name}“ fehlt in der Flex Query. Die Werte sind unvollständig.`);
  if (!doc.querySelector('Trades > Trade') && ['Order', 'SymbolSummary', 'Lot', 'AssetSummary'].some(k => doc.querySelector('Trades > ' + k))) hinweise.push('Im Abschnitt „Trades“ fehlt die Ebene „Execution“. Käufe und Verkäufe sind nicht enthalten.');

  const ohneDatum = alle('Trades > Trade').filter(e => !flexDatum(e.getAttribute('tradeDate') || '')).length;
  if (ohneDatum) hinweise.push(`${ohneDatum} Trades haben kein Handelsdatum und fehlen in der Rechnung.`);

  const bar = alle('CashTransactions > CashTransaction');
  if (bar.length && !bar.some(e => e.getAttribute('levelOfDetail') === 'SUMMARY')) {
    if (bar.some(e => !e.getAttribute('levelOfDetail'))) hinweise.push('Im Abschnitt „Cash Transactions“ fehlt das Feld „Level of Detail“. Dividenden, Zinsen und Quellensteuer können doppelt gezählt sein.');
    for (const e of bar) e.setAttribute('levelOfDetail', 'SUMMARY');
  }

  // Kurs 1 bei Fremdwährung (ältere IBKR-Auszüge im Statement of Funds)
  const kurse = new Map(), ohne = new Set(), zahl = (e, n) => parseFloat((e.getAttribute(n) || '').replace(/,/g, ''));
  const verdacht = ['Trade', 'CashTransaction', 'CorporateAction', 'StatementOfFundsLine'].flatMap(alle)
    .filter(e => !['', 'EUR'].includes(e.getAttribute('currency') || '') && zahl(e, 'fxRateToBase') === 1 && ['amount', 'netCash', 'proceeds'].some(n => zahl(e, n)));
  if (verdacht.length) {
    for (const e of alle('Trade')) if (zahl(e, 'fxRateToBase') !== 1) kurse.set(e.getAttribute('currency') + e.getAttribute('tradeDate'), e.getAttribute('fxRateToBase'));
    for (const e of alle('ConversionRate')) if (e.getAttribute('toCurrency') === 'EUR') kurse.set(e.getAttribute('fromCurrency') + e.getAttribute('reportDate'), e.getAttribute('rate'));
    for (const e of verdacht) {
      const d = (e.getAttribute('tradeDate') || e.getAttribute('reportDate') || e.getAttribute('date') || e.getAttribute('dateTime') || '').slice(0, 10), k = kurse.get(e.getAttribute('currency') + d);
      if (k) e.setAttribute('fxRateToBase', k); else ohne.add(`${e.getAttribute('currency')} am ${d.split('-').reverse().join('.')}`);
    }
    if (ohne.size) hinweise.push(`Umrechnungskurs 1,00 bei Fremdwährung und kein Tageskurs in der Datei: ${[...ohne].join(', ')}. Bitte „Include Currency Rates“ in der Flex Query einschalten.`);
  }
  return ende('');
}

/**
 * @param {string} xmlText — vollständiger XML-String vom Flex Web Service
 * @returns {ActivityXMLResult}
 */
export function parseActivityXML(xmlText) {
  // ── 1. XML parsen ──────────────────────────────────────────────
  let doc, gelesen;
  try { gelesen = leseFlexXML(xmlText); doc = gelesen.doc; } catch (e) { return { format: 'activity_xml', error: 'XML konnte nicht geparst werden: ' + e.message }; }
  if (gelesen.fehler) return { format: 'activity_xml', error: gelesen.fehler };

  // ── 2. FlexStatement Meta-Daten ───────────────────────────────
  const stmt = doc.querySelector('FlexStatement');

  const accountId = stmt.getAttribute('accountId') || '';
  const fromDate  = stmt.getAttribute('fromDate')  || '';
  const toDate    = stmt.getAttribute('toDate')    || '';
  // Kontoinhaber, Kontoart und Broker, falls die Flex Query den Abschnitt „Account Information“ enthält
  const info = [...doc.querySelectorAll('AccountInformation')].find(e => e.getAttribute('name') || e.getAttribute('accountType'));
  const kontoName = (info?.getAttribute('name') || '').replace(/[<>&"]/g, ' ').trim(), art = info?.getAttribute('accountType') || '';
  const inhaber = kontoName.split(/ and /i).map(n => n.trim()).filter(Boolean), isJoint = inhaber.length > 1 || /joint/i.test(info?.getAttribute('customerType') || '');
  const queryName = doc.querySelector('FlexQueryResponse')?.getAttribute('queryName') || '';

  // ── 3. Trades parsen ──────────────────────────────────────────
  // Alle STK/OPT Trades (CASH = FX-Trades, werden ignoriert)
  const tradeEls = [...doc.querySelectorAll('Trades > Trade')].filter(el =>
    el.getAttribute('assetCategory') === 'STK' ||
    el.getAttribute('assetCategory') === 'OPT'
  );

  // Teilfill-Aggregation über ibOrderID
  // Mehrere Trade-Einträge mit gleicher ibOrderID = Teilfills einer Order
  const orderMap = new Map();
  for (const el of tradeEls) {
    const orderId = el.getAttribute('ibOrderID') || el.getAttribute('tradeID') || '';
    if (!orderMap.has(orderId)) orderMap.set(orderId, []);
    orderMap.get(orderId).push(el);
  }

  const trades = [];
  for (const [, fills] of orderMap) {
    const trade = _xmlAggregateOrder(fills);
    if (trade) trades.push(trade);
  }

  // ── 4. OptionEAE parsen (Assignment/Expiry/Exercise) ──────────
  // OptionEAE liefert Paare: OPT-Zeile (die Option) + STK-Zeile (die Aktie)
  // Das ist die primäre Quelle für vollständige Assignment-Dokumentation
  const eaeEls = [...doc.querySelectorAll('OptionEAE > OptionEAE')];
  const eaeTrades = eaeEls
    .filter(el => el.getAttribute('assetCategory') === 'OPT' ||
                  el.getAttribute('assetCategory') === 'STK')
    .map(el => _xmlConvertEAE(el))
    .filter(Boolean);

  // ── 5. CashTransactions parsen (Dividenden + Quellensteuer) ───
  // Nur BaseCurrency-Zeilen (currency = Basiswährung des Kontos, i.d.R. EUR)
  // Doppelzeilen: einmal USD (currency), einmal EUR (BaseCurrency) → nur EUR
  //
  // BUGFIX 09.08.2026: Filter nutzte 'activityCode', das im echten Flex-XML-
  // Schema für CashTransaction NICHT existiert (verifiziert: 0 von 250
  // Elementen in Axels 2023-2025-Daten haben dieses Attribut — echtes Schema
  // nutzt stattdessen 'type' mit Werten wie "Dividends"/"Withholding Tax").
  // Folge: `dividends` war bei echten Daten IMMER leer — betraf die gesamte
  // Säule-2-Grundlage (QSt-Cockpit, Dividenden/WHT-Rückholung), nicht nur 2.14.
  const cashEls = [...doc.querySelectorAll('CashTransactions > CashTransaction')];
  const TYPE_TO_CODE = {
    'Dividends':                     'DIV',
    'Payment In Lieu Of Dividends':  'DIV',   // Ersatzdividende (Wertpapierleihe), steuerlich wie DIV behandelt
    'Withholding Tax':               'FRTAX',
    'Other Fees':                    'OFEE',
  };
  // Alle Dividenden- und Dividenden-Quellensteuerbuchungen mit dem Datum der
  // Ausschüttung (settleDate), auch Korrekturen aus dem Folgejahr. Grundlage
  // für berechneAnrechenbareQst(); wird über alle geladenen Dateien gesammelt.
  const qstBuchungen = cashEls
    .filter(el => ['Dividends','Payment In Lieu Of Dividends','Withholding Tax'].includes(el.getAttribute('type')) &&
                  el.getAttribute('levelOfDetail') === 'SUMMARY' && el.getAttribute('symbol'))
    .map(el => ({
      datum:   (el.getAttribute('settleDate') || el.getAttribute('dateTime') || el.getAttribute('reportDate') || '').replace(/^(\d{4})(\d\d)(\d\d).*$/, '$1-$2-$3').slice(0, 10),
      gebucht: el.getAttribute('reportDate') || '',
      symbol:  el.getAttribute('symbol'),
      aktion:  el.getAttribute('actionID') || '',   // verbindet Dividende, Steuer und Erstattung
      land:    el.getAttribute('issuerCountryCode') || landAusText(el.getAttribute('description')),
      steuer:  el.getAttribute('type') === 'Withholding Tax',
      text:    el.getAttribute('description') || '',
      eur:     parseFloat(el.getAttribute('amount') || '0') * (parseFloat(el.getAttribute('fxRateToBase') || '1') || 1),
    }));
  // Guthabenzinsen und Wertpapierleihe (Sollzinsen sind nicht abziehbar, § 20 Abs. 9 EStG)
  const zinsBuchungen = cashEls
    .filter(el => el.getAttribute('type') === 'Broker Interest Received' && el.getAttribute('levelOfDetail') === 'SUMMARY')
    .map(el => ({
      jahr: (el.getAttribute('settleDate') || el.getAttribute('reportDate') || el.getAttribute('dateTime') || '').slice(0, 4),
      eur:  parseFloat(el.getAttribute('amount') || '0') * (parseFloat(el.getAttribute('fxRateToBase') || '1') || 1),
    }));

  const dividendsRaw = cashEls
    .filter(el => {
      const type = el.getAttribute('type') || '';
      const level = el.getAttribute('levelOfDetail') || '';
      return TYPE_TO_CODE[type] && level === 'SUMMARY';
    })
    .map(el => _xmlConvertCashTransaction(el, TYPE_TO_CODE[el.getAttribute('type') || '']))
    .filter(Boolean);

  // ── 2.14 Buchungs-Datums-Filter (Korrekturbuchungen) ─────────────────────
  // Erkennungsmuster: (a) description enthält REVERSAL/CORRECTION/STORNO/
  // ADJUSTMENT, (b) WHT-Buchung ohne jegliche Dividende desselben Symbols
  // im selben Steuerjahr (Indiz für jahresübergreifende Korrektur).
  // Defensiv gebaut, Stand 09.08.2026: 0 Treffer in Axels 2023-2025-Daten
  // (systematisch geprüft) — greift also aktuell bei keiner Buchung, bleibt
  // aber als Sicherheitsnetz für künftige/andere Konten aktiv.
  const REVERSAL_PATTERN = /REVERSAL|CORRECTION|STORNO|ADJUSTMENT/i;
  const divSymbolYears = new Set(
    dividendsRaw
      .filter(d => d.activityCode === 'DIV' && d.symbol)
      .map(d => `${d.symbol}:${(d.date || '').slice(0, 4)}`)
  );
  const correctionBookings = [];
  const dividends = dividendsRaw.filter(d => {
    const isReversalText = REVERSAL_PATTERN.test(d.description);
    const isOrphanWht = d.activityCode === 'FRTAX' && d.symbol &&
      !divSymbolYears.has(`${d.symbol}:${(d.date || '').slice(0, 4)}`);
    if (isReversalText || isOrphanWht) {
      correctionBookings.push({ ...d, reason: isReversalText ? 'text-pattern' : 'orphan-wht' });
      return false; // aus dem regulären Steuerjahr-Ergebnis ausgeschlossen
    }
    return true;
  });

  // ── 6. OpenPositions parsen ───────────────────────────────────
  const posEls = [...doc.querySelectorAll('OpenPositions > OpenPosition')];
  const positions = posEls
    .filter(el => el.getAttribute('assetCategory') === 'STK' ||
                  el.getAttribute('assetCategory') === 'OPT')
    .map(el => ({
      symbol:        el.getAttribute('symbol')        || '',
      description:   el.getAttribute('description')   || '',
      assetCategory: el.getAttribute('assetCategory') || '',
      currency:      el.getAttribute('currency')      || '',
      quantity:      parseFloat(el.getAttribute('position') || '0'),
      costBasisPrice: parseFloat(el.getAttribute('costBasisPrice') || '0'),
      costBasisMoney: parseFloat(el.getAttribute('costBasisMoney') || '0'),
      marketValue:   parseFloat(el.getAttribute('positionValue')  || '0'),
      unrealizedPnl: parseFloat(el.getAttribute('unrealizedPnl')  || '0'),
      fxRateToBase:  parseFloat(el.getAttribute('fxRateToBase')   || '1'),
      // Optionen-spezifisch
      strike:        parseFloat(el.getAttribute('strike')     || '0') || null,
      expiry:        el.getAttribute('expiry')    || '',
      putCall:       el.getAttribute('putCall')   || '',
      multiplier:    parseFloat(el.getAttribute('multiplier') || '1'),
    }));

  // Rohdaten für pruefeOptionsbestand(). Schlüssel conid bleibt bei Umbenennung gleich.
  const TERMIN = ['OPT', 'FOP', 'WAR'], z = (e, a) => parseFloat((e.getAttribute(a) || '0').replace(/,/g, '')) || 0;
  const istT = e => TERMIN.includes(e.getAttribute('assetCategory')), k = e => e.getAttribute('conid') || e.getAttribute('symbol');
  const alleT = [...doc.querySelectorAll('Trades > Trade')].filter(e => istT(e) && ['EXECUTION', ''].includes(e.getAttribute('levelOfDetail') || ''));
  const conids = Object.fromEntries([...alleT, ...posEls].map(e => [e.getAttribute('symbol'), k(e)]));
  const vorEls = [...doc.querySelectorAll('PriorPeriodPosition')], vorAb = vorEls.map(e => e.getAttribute('date')).sort()[0];
  const roh = e => ({
    tid: e.getAttribute('transactionID') || '', cat: e.getAttribute('assetCategory'), k: k(e), name: e.getAttribute('symbol'),
    q: Math.abs(z(e, 'quantity')) * ((e.getAttribute('buySell') || '').startsWith('BUY') ? 1 : -1),
    eur: z(e, 'netCash') * z(e, 'fxRateToBase'), notiz: e.getAttribute('notes') || '',
    datum: (e.getAttribute('tradeDate') || '').replace(/-/g, ''), zeit: e.getAttribute('dateTime') || '' });
  const bestand = f => doc.querySelector('OpenPositions') ? posEls.filter(e => f(e) && e.getAttribute('levelOfDetail') !== 'LOT')
    .map(e => ({ k: k(e), name: e.getAttribute('symbol'), q: z(e, 'position'), opt: ['OPT', 'FOP'].includes(e.getAttribute('assetCategory')) })) : null;
  const istAktie = e => e.getAttribute('assetCategory') === 'STK';
  const zeilen = [...doc.querySelectorAll('StmtFunds > StatementOfFundsLine')], stufen = new Set(zeilen.map(e => e.getAttribute('levelOfDetail')));
  const optBestand = {
    depot: accountId, hinweise: gelesen.hinweise,
    konto: !zeilen.length ? null : zeilen.filter(e => (!stufen.has('BaseCurrency') || e.getAttribute('levelOfDetail') === 'BaseCurrency') && e.getAttribute('currency') === 'EUR' &&
      (e.getAttribute('date') || '').startsWith(fromDate.slice(0, 4)) && e.getAttribute('assetCategory') === 'OPT' && ['BUY', 'SELL'].includes(e.getAttribute('activityCode'))).reduce((s, e) => s + z(e, 'amount'), 0),
    von: fromDate.replace(/-/g, ''),
    trades: alleT.map(roh), offen: bestand(istT),
    aktien: [...doc.querySelectorAll('Trades > Trade')].filter(e => istAktie(e) && ['EXECUTION', ''].includes(e.getAttribute('levelOfDetail') || '')).map(roh),
    aktienOffen: bestand(istAktie),
    vorAb: (vorAb || '').replace(/-/g, ''),
    vor: vorEls.filter(e => e.getAttribute('date') === vorAb).map(e => e.getAttribute('conid') || conids[e.getAttribute('symbol')] || e.getAttribute('symbol')),
  };

  // ── 7. Summary berechnen ──────────────────────────────────────
  const allTrades = [...trades, ...eaeTrades];
  const summary = buildActivitySummary(allTrades, positions, {});

  // ── yearlyResults: kap.html-kompatibles Format ──────────────────────────
  // Schlüssel = Steuerjahr (YYYY), Werte = optGainEur/optLossEur/stkGainEur/stkLossEur
  // Basis: summary.z21_optGainsEur / z24_optLossesEur (Cash-Basis §20 EStG, Δ=0,01 EUR vs. PWC)
  const optTrades = allTrades.filter(t => t.assetClass !== 'Aktien');
  const stkTrades = allTrades.filter(t => t.assetClass === 'Aktien');

  // Jahre aus Trades ableiten
  const yearSet = new Set([
    fromDate.slice(0, 4),
    ...allTrades.map(t => (t.date || '').slice(0, 4)).filter(Boolean),
  ].filter(Boolean));

  const yearlyResults = {};
  for (const yr of yearSet) {
    const optY = optTrades.filter(t => (t.date || '').startsWith(yr));
    const stkY = stkTrades.filter(t => (t.date || '').startsWith(yr));

    // Z.21: SELL-netCashEur (Stillhalterprämien §20 Abs.1 Nr.11 EStG)
    const optGainEur = optY
      .filter(t => t.buySell?.includes('SELL'))
      .reduce((s, t) => s + (t.netCashEur ?? t.netCashUsd ?? 0), 0);
    // Z.24: BUY-netCashEur (Schließungskosten §20 Abs.2 S.1 Nr.3 EStG, negativ)
    const optLossEur = optY
      .filter(t => t.buySell === 'BUY')
      .reduce((s, t) => s + (t.netCashEur ?? t.netCashUsd ?? 0), 0);
    // Aktiengewinne/-verluste (FIFO via STK-Trades)
    const stkGainEur = stkY
      .filter(t => (t.netCashEur ?? 0) > 0)
      .reduce((s, t) => s + (t.netCashEur ?? 0), 0);
    const stkLossEur = stkY
      .filter(t => (t.netCashEur ?? 0) < 0)
      .reduce((s, t) => s + (t.netCashEur ?? 0), 0);

    // Punkt A (09.08.2026): Dividenden- und Zins-Quellensteuer getrennt.
    // Nur divWhtEur ist für Z.41 (anrechenbare ausländische QSt) relevant —
    // interestWhtEur ist inländische Zins-Abzugssteuer, gehört nicht dorthin.
    // 28.12.2026: Vorzeichen bleibt erhalten. Vorher zählte Math.abs() jede
    // Erstattung und jeden Storno als zusätzliche Steuer.
    const divWhtEur = berechneAnrechenbareQst(qstBuchungen, yr).anrechenbar;
    const interestWhtEur = Math.max(0, -dividends
      .filter(d => d.isInterestWht && (d.date || '').startsWith(yr))
      .reduce((s, d) => s + d.amountEur, 0));
    const divEur = qstBuchungen
      .filter(b => !b.steuer && b.datum.startsWith(yr)).reduce((s, b) => s + b.eur, 0);
    const zinsEur = zinsBuchungen.filter(b => b.jahr === yr).reduce((s, b) => s + b.eur, 0);

    yearlyResults[yr] = {
      optGainEur:  round2(optGainEur),
      optLossEur:  round2(optLossEur),
      stkGainEur:  round2(stkGainEur),
      stkLossEur:  round2(stkLossEur),
      // Feldnamen historisch (von kap.html gelesen), nicht die Formularzeilen
      z7_dividenden:     round2(divEur),
      z14_zinsen:        round2(zinsEur),
      z41_quellensteuer: round2(divWhtEur),
      // Dividenden aus summary (bereits korrekt berechnet)
      divCount:    dividends.filter(d => d.activityCode === 'DIV').length,
      whtCount:    dividends.filter(d => d.activityCode === 'FRTAX').length,
      divWhtEur:      round2(divWhtEur),       // NEU: Z.41-relevant (Punkt A)
      interestWhtEur: round2(interestWhtEur),  // NEU: NICHT Z.41-relevant (Punkt A)
    };
  }

  return {
    format:       'activity_xml',
    accountId,
    kontoName, isJoint, inhaber,
    broker: !art ? '' : art === 'Broker Client' ? 'Vermittler' : 'IBKR',   // Vermittler: CapTrader, Lynx …
    queryName,
    fromDate,
    toDate,
    yearlyResults,
    trades:       allTrades,
    eaeTrades,          // Separat für Journal/Options-Dokumentation
    optBestand,
    qstBuchungen,       // Dividenden + Dividenden-Quellensteuer nach Ausschüttungsdatum
    dividends,          // Dividenden + QSt für Säule 2 (bereits um Korrekturbuchungen bereinigt)
    correctionBookings, // 2.14: ausgeschlossene Korrekturbuchungen (Transparenz/Audit-Trail)
    positions,
    fxRateMap:    {},   // XML hat keine separate RATE-Sektion (Wechselkurse je Trade)
    fifoLots:     {},   // ClosedLots nicht in CapTrader-XML → FIFO via Trade-Paare
    summary,
    // Metadaten für Validierung (SWOT W3-Analogie: Transparenz)
    meta: {
      tradesTotal:   tradeEls.length,
      ordersAgg:     orderMap.size,
      eaeTotal:      eaeEls.length,
      cashTotal:     cashEls.length,
      dividendCount: dividends.filter(d => d.activityCode === 'DIV').length,
      frtaxCount:    dividends.filter(d => d.activityCode === 'FRTAX').length,
      parser:        'parseActivityXML_v1.4',
      parsedAt:      new Date().toISOString(),
    },
  };
}

// ── XML Hilfsfunktionen ───────────────────────────────────────────────────────

/**
 * Aggregiert mehrere Fills (gleiche ibOrderID) zu einem Trade.
 * Summen: qty, proceeds, commission, fifoPnl, netCash.
 * Gewichteter Durchschnitt: price.
 * Hinweis: Bei levelOfDetail=EXECUTION ist fifoPnlRealized immer 0.
 * Der realisierte P&L ergibt sich aus netCash-Paaren (SELL+BUY pro Symbol).
 */
function _xmlAggregateOrder(fills) {
  if (!fills || fills.length === 0) return null;
  const first = fills[0];

  // Basis-Felder vom ersten Fill
  const assetCat  = first.getAttribute('assetCategory') || '';
  const buySell   = first.getAttribute('buySell') || '';
  const oci       = first.getAttribute('openCloseIndicator') || '';
  const notes     = (first.getAttribute('notes') || '').split(';').map(n => n.trim()).filter(Boolean);
  const putCall   = first.getAttribute('putCall') || '';

  // Aggregierte Felder
  let totalQty     = 0;
  let totalProceeds = 0;
  let totalComm    = 0;
  let totalFifoPnl = 0;
  let totalNetCash = 0;   // netCash = tatsächlicher Cashflow inkl. Kommission
  let weightedPrice = 0;
  let totalQtyAbs  = 0;
  let fxRate       = parseFloat(first.getAttribute('fxRateToBase') || '1') || 1;

  for (const fill of fills) {
    const qty      = parseFloat(fill.getAttribute('quantity')     || '0');
    const price    = parseFloat(fill.getAttribute('tradePrice')   || '0');
    const proceeds = parseFloat(fill.getAttribute('proceeds')     || '0');
    const comm     = parseFloat(fill.getAttribute('ibCommission') || '0');
    const fifoPnl  = parseFloat(fill.getAttribute('fifoPnlRealized') || '0');
    const netCash  = parseFloat(fill.getAttribute('netCash')          || '0');

    totalQty      += qty;
    totalProceeds += proceeds;
    totalComm     += comm;
    totalFifoPnl  += fifoPnl;
    totalNetCash  += netCash;
    weightedPrice += Math.abs(qty) * price;
    totalQtyAbs   += Math.abs(qty);

    // fxRate vom letzten Fill (aktuellster)
    fxRate = parseFloat(fill.getAttribute('fxRateToBase') || '1') || 1;
  }

  const avgPrice = totalQtyAbs > 0 ? weightedPrice / totalQtyAbs : 0;

  // Klassifizierung (analog convertToFifoTrade)
  let classification = '';
  if (assetCat === 'STK') {
    if (buySell === 'BUY'  && oci === 'O') classification = 'stock_buy';
    else if (buySell === 'SELL' && oci === 'C') classification = 'stock_sell';
    else if (buySell === 'SELL' && oci === 'O') classification = 'short_sell_open';
    else if (buySell === 'BUY'  && oci === 'C') classification = 'short_sell_cover';
    else if (notes.includes('A') && buySell === 'BUY')  classification = 'put_assignment';
    else if (notes.includes('A') && buySell === 'SELL') classification = 'call_assignment';
  } else {
    // OPT
    if (buySell === 'SELL' && oci === 'O') classification = putCall === 'P' ? 'short_put' : 'short_call';
    else if (buySell === 'BUY' && oci === 'O') classification = putCall === 'P' ? 'long_put' : 'long_call';
    else if (oci === 'C' && notes.includes('Ep')) classification = 'option_expired';   // Ep = Verfall wertlos
    else if (oci === 'C' && notes.includes('A'))  classification = 'option_assigned';  // A = Assignment
    else if (oci === 'C' && notes.includes('P'))  classification = notes.includes('MLG')
      ? 'manual_leg_close' : 'combo_close';                                             // P/MLG = Combo/ManualLeg
    else if (oci === 'C') classification = buySell === 'BUY' ? 'short_option_close' : 'long_option_close';
  }

  const assetClass = assetCat === 'STK' ? 'Aktien' : 'Aktien- und Indexoptionen';

  return {
    // Standard-Felder (ko-fifo.js kompatibel — identisch zu convertToFifoTrade)
    assetClass,
    currency:    first.getAttribute('currency')          || 'USD',
    symbol:      first.getAttribute('symbol')            || '',
    underlying:  first.getAttribute('underlyingSymbol')  || first.getAttribute('symbol') || '',
    description: first.getAttribute('description')       || '',
    dateTime:    (first.getAttribute('dateTime') || '').replace(';', ' '),
    date:        (first.getAttribute('tradeDate') || '').slice(0, 10),
    qty:         buySell === 'BUY' ? Math.abs(totalQty) : -Math.abs(totalQty),
    price:       round2(avgPrice),
    proceeds:    round2(totalProceeds),
    commFee:     round2(totalComm),
    codes:       notes,
    // Flex-spezifisch
    buySell,
    openCloseIndicator: oci,
    classification,
    putCall,
    strike:      parseFloat(first.getAttribute('strike') || '0') || null,
    expiry:      first.getAttribute('expiry')      || '',
    multiplier:  parseFloat(first.getAttribute('multiplier') || '1'),
    isin:        first.getAttribute('isin')        || '',
    settleDate:  first.getAttribute('settleDate')  || '',
    // IBKR FIFO-Daten
    fxRateToBase:  fxRate,
    costBasisUsd:  0,  // nicht in XML-Trades vorhanden (nur in OpenPositions)
    costBasisEur:  0,
    proceedsEur:   round2(totalProceeds * fxRate),
    fifoPnlUsd:    round2(totalFifoPnl),
    fifoPnlEur:    round2(totalFifoPnl * fxRate),
    // netCash = zuverlässigerer P&L-Indikator bei levelOfDetail=EXECUTION
    // (fifoPnlRealized ist bei EXECUTION immer 0; P&L steckt im netCash-Paar SELL+BUY)
    netCashUsd:    round2(totalNetCash),
    netCashEur:    round2(totalNetCash * fxRate),
    // XML-spezifisch (kein CSV-Äquivalent)
    ibOrderID:   first.getAttribute('ibOrderID')   || '',
    tradeID:     first.getAttribute('tradeID')     || '',
    fillCount:   fills.length,   // Anzahl Teilfills
  };
}

/**
 * Konvertiert ein OptionEAE-Element zu einem Trade-Objekt.
 * OptionEAE = Exercise, Assignment, Expiry — primäre Quelle für diese Events.
 * Liefert Paare: OPT-Zeile + STK-Zeile (bei Assignment).
 */
function _xmlConvertEAE(el) {
  const assetCat   = el.getAttribute('assetCategory') || '';
  const txType     = el.getAttribute('transactionType') || '';
  const qty        = parseFloat(el.getAttribute('quantity') || '0');
  const fxRate     = parseFloat(el.getAttribute('fxRateToBase') || '1') || 1;
  const realizedPnl = parseFloat(el.getAttribute('realizedPnl') || '0');
  const costBasis  = parseFloat(el.getAttribute('costBasis') || '0');

  // Klassifizierung aus transactionType
  let classification = '';
  if (txType === 'Assignment' && assetCat === 'OPT') classification = 'option_assigned';
  else if (txType === 'Assignment' && assetCat === 'STK') {
    const putCall = el.getAttribute('putCall') || '';
    classification = putCall === 'P' ? 'put_assignment' : 'call_assignment';
  }
  else if (txType === 'Expiration') classification = 'option_expired';
  else if (txType === 'Exercise')   classification = 'option_exercised';
  else if (txType === 'Buy')        classification = 'stock_buy';
  else if (txType === 'Sell')       classification = 'stock_sell';

  const assetClass = assetCat === 'OPT' ? 'Aktien- und Indexoptionen' : 'Aktien';

  // BUGFIX 10.08.2026 (gefunden via Trade-Detail-Report, ROADMAP 2.16):
  // War zuvor fest "Assignment → immer positiv/BUY" — korrekt für Put-Assignment
  // (Aktien fließen ZU), aber FALSCH für Call-Assignment (Aktien fließen AB,
  // werden zum Strike "weggerufen" = Verkauf). Betrifft NICHT die offiziellen
  // Z.8/Z.9-Werte (die laufen über netCashEur, das bei EAE-Records gar nicht
  // gesetzt ist — s. buildActivitySummary), sondern nur die FIFO-Bestandsführung
  // im Trade-Detail-Report (ko-tradedetail.js), wo Call-Assignments dadurch als
  // zusätzlicher Kauf statt als Bestandsabgang verbucht wurden.
  const isCallAssignmentStk = classification === 'call_assignment';
  const isStkOutflow = txType === 'Sell' || isCallAssignmentStk;

  return {
    assetClass,
    currency:    el.getAttribute('currency')         || 'USD',
    symbol:      el.getAttribute('symbol')           || '',
    underlying:  el.getAttribute('underlyingSymbol') || el.getAttribute('symbol') || '',
    description: el.getAttribute('description')      || '',
    dateTime:    el.getAttribute('date') ? el.getAttribute('date') + ' 00:00:00' : '',
    date:        el.getAttribute('date') || '',
    qty:         isStkOutflow ? -Math.abs(qty) : Math.abs(qty),
    price:       parseFloat(el.getAttribute('tradePrice') || '0'),
    proceeds:    parseFloat(el.getAttribute('proceeds') || '0'),
    commFee:     parseFloat(el.getAttribute('commisionsAndTax') || '0'),
    codes:       [txType],
    buySell:     isStkOutflow ? 'SELL' : 'BUY',
    openCloseIndicator: 'C',  // EAE = immer Close-Event
    classification,
    putCall:     el.getAttribute('putCall')    || '',
    strike:      parseFloat(el.getAttribute('strike') || '0') || null,
    expiry:      el.getAttribute('expiry')     || '',
    multiplier:  parseFloat(el.getAttribute('multiplier') || '1'),
    isin:        el.getAttribute('isin')       || '',
    settleDate:  '',
    fxRateToBase:  fxRate,
    costBasisUsd:  costBasis,
    costBasisEur:  round2(Math.abs(costBasis) * fxRate),
    proceedsEur:   round2(parseFloat(el.getAttribute('proceeds') || '0') * fxRate),
    fifoPnlUsd:    round2(realizedPnl),
    fifoPnlEur:    round2(realizedPnl * fxRate),
    // EAE-spezifisch
    tradeID:     el.getAttribute('tradeID') || '',
    fillCount:   1,
    eaeSource:   true,   // Marker: aus OptionEAE-Sektion (nicht aus Trades)
  };
}

/**
 * Konvertiert eine CashTransaction zu einem Dividenden/QSt-Objekt.
 */
function _xmlConvertCashTransaction(el, mappedCode) {
  const amount   = parseFloat(el.getAttribute('amount') || '0');
  const fxRate   = parseFloat(el.getAttribute('fxRateToBase') || '1') || 1;
  // BUGFIX-NACHTRAG 09.08.2026: `mappedCode` kommt jetzt vom Aufrufer (aus
  // TYPE_TO_CODE via 'type'-Attribut) statt hier erneut das nicht-existente
  // `activityCode`-Attribut zu lesen — sonst wäre trotz korrigiertem äußeren
  // Filter jedes zurückgegebene Objekt weiterhin mit code='' unbrauchbar
  // gewesen (activityCode/isDividend/isWithholding immer falsch/leer).
  const code     = mappedCode || '';
  const symbol   = el.getAttribute('symbol') || '';
  const currency = el.getAttribute('currency') || '';
  const type     = el.getAttribute('type') || '';

  // Betrag: DIV positiv (Zufluss), FRTAX negativ (Abzug)
  const amountEur = round2(amount * fxRate);

  // Punkt A (09.08.2026): Zins-Quellensteuer ("WITHHOLDING @ ... CREDIT INT")
  // vs. Dividenden-Quellensteuer trennen — nur Letztere ist für Z.41
  // (anrechenbare ausländische Quellensteuer, Säule 2/QSt-Cockpit) relevant.
  // Unterscheidungsmerkmal: Dividenden-WHT hat immer ein Symbol, Zins-WHT nie
  // (verifiziert gegen Axels 2023-2025-Daten: 100% trennscharf).
  const isInterestWht = code === 'FRTAX' && !symbol;

  return {
    activityCode:  code,      // 'DIV' | 'FRTAX' | 'OFEE'
    type,                     // Original-Typ-String, für Debug/Audit
    symbol,
    currency,
    amount:        round2(amount),
    amountEur,
    fxRateToBase:  fxRate,
    date:          el.getAttribute('date') || el.getAttribute('reportDate') || el.getAttribute('dateTime') || '',
    description:   el.getAttribute('activityDescription') || el.getAttribute('description') || '',
    isin:          el.getAttribute('isin') || '',
    // Für QSt-Cockpit (Säule 2): Quellenland aus FRTAX-Beschreibung
    // issuerCountryCode ist in CashTransactions gefüllt; Ersatz in berechneAnrechenbareQst()
    issuerCountry: el.getAttribute('issuerCountryCode') || null,
    isDividend:    code === 'DIV',
    isWithholding: code === 'FRTAX',
    isAdrFee:      code === 'OFEE',
    isInterestWht,                              // NEU (Punkt A)
    isDividendWht: code === 'FRTAX' && !isInterestWht,  // NEU (Punkt A) — das ist die Z.41-relevante Teilmenge
  };
}

function round2(n) { return Math.round((n||0)*100)/100; }

// ── KI-FLEX QUERY CSV PARSER ─────────────────────────────────

/**
 * Parst das KI-generierte CapTrader Flex Query CSV Format.
 * (Kontoumsatz-Flex-Query, KI-assistiert)
 *
 * Unterschiede zum Activity Flex CSV:
 * - Kein BOF/BOS Header — direkte CSV-Zeilen
 * - Datum: yyyyMMdd (z.B. "20240122")
 * - DateTime: "yyyyMMdd;HHmmss" (z.B. "20240122;135347")
 * - Kein separater Wechselkurs-Abschnitt
 * - FXRateToBase direkt je Trade-Zeile
 *
 * Vorteile:
 *   ✅ FifoPnlRealized × FXRateToBase = exakter EUR-Betrag
 *   ✅ CostBasis = IBKR FIFO-Einstand
 *   ✅ Buy/Sell + Open/CloseIndicator eindeutig
 *   ✅ UnderlyingSymbol, Multiplier, Strike, Expiry, Put/Call
 *   ✅ Notes/Codes für Expired, Assignment
 *   ✅ Mehriahres-Export möglich
 *
 * @param {string} csvText
 * @returns {KiFlexResult}
 */
export function parseKiFlexCSV(csvText) {
  const lines = csvText.split(/\r?\n/);
  const header = lines[0];
  if (!header || !header.includes('TradeDate') || !header.includes('FXRateToBase')) {
    throw new Error('Kein KI-Flex CSV Format erkannt');
  }

  // CSV parsen
  const allRows = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const vals = splitCSVLine(lines[i]);
    const cols  = splitCSVLine(header);
    const row   = {};
    cols.forEach((c, idx) => row[c.trim()] = (vals[idx] || '').trim());
    if (row['TradeDate']) allRows.push(row);
  }

  // Nach Jahren gruppieren
  const byYear = {};
  for (const row of allRows) {
    const year = row['TradeDate'].slice(0, 4);
    if (!byYear[year]) byYear[year] = [];
    byYear[year].push(row);
  }

  // Trades konvertieren
  const trades = allRows
    .filter(r => ['STK','OPT'].includes(r['AssetClass']))
    .map(r => convertKiFlexTrade(r));

  // FX-Map aus Trade-Daten aufbauen
  const fxRateMap = {};
  for (const r of allRows) {
    const fx = parseFloat(r['FXRateToBase'] || '0');
    const cur = r['CurrencyPrimary'] || '';
    const date = formatDate(r['TradeDate']);
    if (fx > 0 && cur && date) fxRateMap[`${cur}:${date}`] = fx;
  }

  // Jahresweise Auswertung
  const years = Object.keys(byYear).sort();
  const yearlyResults = {};
  for (const year of years) {
    const ytrades = byYear[year].filter(r => ['STK','OPT'].includes(r['AssetClass']));
    yearlyResults[year] = calcYearlyTax(ytrades, year);
  }

  return {
    format:         'ki_flex_csv',
    accountId:      allRows[0]?.['ClientAccountID'] || '',
    dateRange:      { from: formatDate(allRows[0]?.['TradeDate'] || ''),
                      to:   formatDate(allRows[allRows.length-1]?.['TradeDate'] || '') },
    trades,
    fxRateMap,
    yearlyResults,
    summary:        buildKiFlexSummary(trades, yearlyResults),
  };
}

function convertKiFlexTrade(r) {
  const buySell = r['Buy/Sell'] || '';
  const oci     = r['Open/CloseIndicator'] || '';
  const ac      = r['AssetClass'] || '';
  const notes   = (r['Notes/Codes'] || '').split(/[;,]/).map(c => c.trim()).filter(Boolean);
  const qty     = parseFloat(r['Quantity'] || '0');
  const putCall = r['Put/Call'] || '';
  const fx      = parseFloat(r['FXRateToBase'] || '1') || 1;
  const proceeds = parseFloat(r['Proceeds'] || '0');
  const costBasis = parseFloat(r['CostBasis'] || '0');
  const fifoPnl  = parseFloat(r['FifoPnlRealized'] || '0');
  const date     = formatDate(r['TradeDate']);
  const dateTime = formatDateTime(r['DateTime']);

  // Klassifizierung
  let classification = '';
  let topf = '';
  if (ac === 'STK') {
    if      (buySell==='BUY'  && oci==='O' && !notes.includes('A')) { classification='stock_buy';         topf='2_aktien'; }
    else if (buySell==='SELL' && oci==='C' && !notes.includes('A')) { classification='stock_sell';        topf='2_aktien'; }
    else if (buySell==='SELL' && oci==='O')                          { classification='short_sell_open';   topf='2_aktien'; }
    else if (buySell==='BUY'  && oci==='C' && !notes.includes('A')) { classification='short_sell_cover';  topf='2_aktien'; }
    else if (notes.includes('A') && buySell==='BUY')                 { classification='put_assignment';    topf='2_aktien'; }
    else if (notes.includes('A') && buySell==='SELL')                { classification='call_assignment';   topf='2_aktien'; }
  } else if (ac === 'OPT') {
    if      (buySell==='SELL' && oci==='O')        { classification='short_option_open';  topf='1_allgemein'; }
    else if (buySell==='BUY'  && oci==='C' && !notes.includes('Ep') && !notes.includes('A'))
                                                    { classification='short_option_close'; topf='1_allgemein'; }
    else if (buySell==='BUY'  && oci==='O')        { classification='long_option_open';   topf='3_termin'; }
    else if (buySell==='SELL' && oci==='C')        { classification='long_option_close';  topf='3_termin'; }
    else if (notes.includes('Ep'))                  { classification='option_expired';     topf=putCall==='P'?'1_allgemein':'3_termin'; }
    else if (notes.includes('A'))                   { classification='option_assigned';    topf='1_allgemein'; }
  }

  return {
    // Standard
    assetClass:   ac === 'STK' ? 'Aktien' : 'Aktien- und Indexoptionen',
    assetCategory: ac,
    currency:     r['CurrencyPrimary'] || 'USD',
    symbol:       r['Symbol'] || '',
    underlying:   r['UnderlyingSymbol'] || r['Symbol'] || '',
    description:  r['Description'] || '',
    date,
    dateTime,
    qty:          buySell === 'BUY' ? Math.abs(qty) : -Math.abs(qty),
    price:        parseFloat(r['TradePrice'] || '0'),
    proceeds,
    commFee:      parseFloat(r['IBCommission'] || '0'),
    codes:        notes,
    // Flex-spezifisch
    buySell,
    openCloseIndicator: oci,
    classification,
    topf,
    putCall,
    strike:       parseFloat(r['Strike'] || '0') || null,
    expiry:       r['Expiry'] || '',
    multiplier:   parseFloat(r['Multiplier'] || '1'),
    // IBKR FIFO-Daten (direkt verwenden!)
    fxRateToBase:  fx,
    costBasisUsd:  costBasis,
    costBasisEur:  round2(Math.abs(costBasis) * fx),
    proceedsEur:   round2(proceeds * fx),
    fifoPnlUsd:    fifoPnl,
    fifoPnlEur:    round2(fifoPnl * fx),
  };
}

function calcYearlyTax(trades, year) {
  const stk = trades.filter(t => t['AssetClass']==='STK');
  const opt  = trades.filter(t => t['AssetClass']==='OPT');

  // Aktien: FifoPnlRealized × FXRateToBase
  const stkGainEur = stk
    .filter(r => parseFloat(r['FifoPnlRealized']||0) > 0)
    .reduce((s,r) => s + parseFloat(r['FifoPnlRealized']||0) * parseFloat(r['FXRateToBase']||1), 0);
  const stkLossEur = stk
    .filter(r => parseFloat(r['FifoPnlRealized']||0) < 0)
    .reduce((s,r) => s + parseFloat(r['FifoPnlRealized']||0) * parseFloat(r['FXRateToBase']||1), 0);

  // Optionen: Gewinne und Verluste getrennt
  const optGainEur = opt
    .filter(r => parseFloat(r['FifoPnlRealized']||0) > 0)
    .reduce((s,r) => s + parseFloat(r['FifoPnlRealized']||0) * parseFloat(r['FXRateToBase']||1), 0);
  const optLossEur = opt
    .filter(r => parseFloat(r['FifoPnlRealized']||0) < 0)
    .reduce((s,r) => s + parseFloat(r['FifoPnlRealized']||0) * parseFloat(r['FXRateToBase']||1), 0);

  return {
    year,
    // Anlage KAP Zeilen (direkt von IBKR)
    z8_aktienGewinn:   round2(stkGainEur),
    z9_aktienVerlust:  round2(Math.abs(stkLossEur)),
    z20_optGewinn:     round2(optGainEur),
    z21_optVerlust:    round2(Math.abs(optLossEur)),
    z20_saldo:         round2(optGainEur + optLossEur),
    // Rohdaten
    stkGainEur:  round2(stkGainEur),
    stkLossEur:  round2(stkLossEur),
    optGainEur:  round2(optGainEur),
    optLossEur:  round2(optLossEur),
  };
}

function buildKiFlexSummary(trades, yearlyResults) {
  return {
    totalTrades:  trades.length,
    years:        Object.keys(yearlyResults).sort(),
    byYear:       yearlyResults,
  };
}

function formatDate(raw) {
  // "20240122" → "2024-01-22"
  if (!raw || raw.length < 8) return raw || '';
  return `${raw.slice(0,4)}-${raw.slice(4,6)}-${raw.slice(6,8)}`;
}

function formatDateTime(raw) {
  // "20240122;135347" → "2024-01-22 13:53:47"
  if (!raw) return '';
  const parts = raw.split(';');
  const date = formatDate(parts[0]);
  const time = parts[1]
    ? `${parts[1].slice(0,2)}:${parts[1].slice(2,4)}:${parts[1].slice(4,6)}`
    : '00:00:00';
  return `${date} ${time}`;
}

// ── KI-FLEX CASH CSV PARSER (Trades + Cash Transactions) ─────

/**
 * Parst das kombinierte Flex Query CSV mit Trades UND Cash Transactions.
 * Die Datei enthält zwei Sektionen mit unterschiedlichen Headern.
 *
 * Sektion 1: Trades (FifoPnlRealized × FXRateToBase = exakter EUR-G/V)
 * Sektion 2: Cash Transactions (Dividenden, WHT, Zinsen mit FXRateToBase)
 *
 * → Eine einzige Datei ersetzt: Jahresauszug + Dividenden HTML + FX-CSV
 *
 * @param {string} csvText
 * @returns {KiFlexCashResult}
 */
export function parseKiFlexCashCSV(csvText) {
  const lines = csvText.split(/\r?\n/);

  // Zwei Header-Zeilen finden
  const headerIdxs = lines
    .map((l, i) => l.startsWith('"ClientAccountID"') ? i : -1)
    .filter(i => i >= 0);

  if (headerIdxs.length < 2) {
    // Nur Trades, keine Cash Transactions → Fallback
    return parseKiFlexCSV(csvText);
  }

  const tradeHeaderIdx = headerIdxs[0];
  const cashHeaderIdx  = headerIdxs[1];

  // Sektion 1: Trades parsen
  const tradeLines = lines.slice(tradeHeaderIdx, cashHeaderIdx);
  const tradeCols  = splitCSVLine(tradeLines[0]);
  const tradeRows  = tradeLines.slice(1)
    .filter(l => l.trim())
    .map(l => {
      const vals = splitCSVLine(l);
      const row  = {};
      tradeCols.forEach((c, i) => row[c] = (vals[i] || '').trim());
      return row;
    })
    .filter(r => ['STK','OPT'].includes(r['AssetClass']));

  // Sektion 2: Cash Transactions parsen
  const cashLines = lines.slice(cashHeaderIdx);
  const cashCols  = splitCSVLine(cashLines[0]);
  const cashRows  = cashLines.slice(1)
    .filter(l => l.trim())
    .map(l => {
      const vals = splitCSVLine(l);
      const row  = {};
      cashCols.forEach((c, i) => row[c] = (vals[i] || '').trim());
      return row;
    })
    .filter(r => r['Type']?.trim());

  // Trades konvertieren (gleich wie parseKiFlexCSV)
  const trades = tradeRows.map(r => convertKiFlexTrade(r));

  // Cash Transactions klassifizieren
  const cashResult = parseCashTransactions(cashRows);

  // AccountId + Zeitraum
  const accountId = tradeRows[0]?.['ClientAccountID'] || cashRows[0]?.['ClientAccountID'] || '';
  const allDates  = tradeRows.map(r => formatDate(r['TradeDate']))
    .concat(cashRows.map(r => formatDate((r['Date/Time'] || '').slice(0, 8))))
    .filter(Boolean).sort();

  // Jahre aus Trades und Cash
  const years = [...new Set([
    ...tradeRows.map(r => r['TradeDate']?.slice(0, 4)),
    ...cashRows.map(r => (r['Date/Time'] || '').slice(0, 4)),
  ].filter(Boolean))].sort();

  // Jahresweise Auswertung
  const yearlyResults = {};
  for (const year of years) {
    const ytrades = tradeRows.filter(r => r['TradeDate']?.slice(0, 4) === year);
    const ycash   = cashRows.filter(r => (r['Date/Time'] || '').slice(0, 4) === year);
    yearlyResults[year] = calcYearlyTaxFull(ytrades, ycash, year);
  }

  return {
    format:        'ki_flex_cash_csv',
    accountId,
    dateRange:     { from: allDates[0] || '', to: allDates[allDates.length-1] || '' },
    trades,
    cashTransactions: cashResult, qstBuchungen: csvQstBuchungen(cashRows),
    yearlyResults,
    summary:       buildKiFlexCashSummary(trades, cashResult, yearlyResults),
  };
}

function parseCashTransactions(rows) {
  const dividenden    = [];
  const quellensteuer = [];
  const zinsen        = [];

  for (const r of rows) {
    const type   = r['Type'] || '';
    const amt    = parseFloat(r['Amount'] || '0');
    const fx     = parseFloat(r['FXRateToBase'] || '1') || 1;
    const amtEur = round2(amt * fx);
    const date   = formatDate((r['Date/Time'] || '').slice(0, 8));
    const sym    = r['Symbol'] || '';
    const desc   = r['Description'] || '';
    const cur    = r['CurrencyPrimary'] || 'EUR';

    if (type === 'Dividends' || type === 'Payment In Lieu Of Dividends') {
      dividenden.push({ date, symbol: sym, description: desc,
        amount: amt, currency: cur, fxRate: fx, amountEur: amtEur,
        type: type === 'Dividends' ? 'dividende' : 'ersatzdividende' });

    } else if (type === 'Withholding Tax' && amt < 0) {
      quellensteuer.push({ date, symbol: sym, description: desc,
        amount: Math.abs(amt), currency: cur, fxRate: fx,
        amountEur: Math.abs(amtEur) });

    } else if (type.includes('Interest')) {
      zinsen.push({ date, description: desc,
        amount: amt, currency: cur, fxRate: fx, amountEur: amtEur,
        type: amt >= 0 ? 'haben' : 'soll' });
    }
  }

  return { dividenden, quellensteuer, zinsen };
}

// CSV-Zeilen in dieselbe Form wie die XML-Buchungen bringen (berechneAnrechenbareQst)
function csvQstBuchungen(rows) {
  return rows
    .filter(r => ['Dividends','Payment In Lieu Of Dividends','Withholding Tax'].includes(r['Type']) && r['Symbol'])
    .map(r => ({
      datum:   formatDate((r['SettleDate'] || r['Date/Time'] || '').replace(/-/g, '').slice(0, 8)),
      gebucht: r['ReportDate'] || '', symbol: r['Symbol'], aktion: r['ActionID'] || '',
      land:    r['IssuerCountryCode'] || landAusText(r['Description']),
      steuer:  r['Type'] === 'Withholding Tax', text: r['Description'] || '',
      eur:     parseFloat(r['Amount'] || '0') * (parseFloat(r['FXRateToBase'] || '1') || 1),
    }));
}
// IBKR beschreibt Steuerbuchungen als „… PER SHARE - US TAX“
function landAusText(t) { return (/- ([A-Z]{2}) TAX\b/.exec(t || '') || [])[1] || ''; }

function calcYearlyTaxFull(trades, cash, year) {
  // G/V aus Trades (exakt: FifoPnlRealized × FXRateToBase)
  const base = calcYearlyTax(trades, year);

  // Dividenden aus Cash
  const divs = cash.filter(r =>
    r['Type'] === 'Dividends' || r['Type'] === 'Payment In Lieu Of Dividends');
  const whts = cash.filter(r =>
    r['Type'] === 'Withholding Tax' && parseFloat(r['Amount'] || '0') < 0);
  const ints = cash.filter(r =>
    r['Type']?.includes('Interest') && parseFloat(r['Amount'] || '0') > 0);

  const divEur = round2(divs.reduce((s, r) =>
    s + parseFloat(r['Amount'] || '0') * (parseFloat(r['FXRateToBase'] || '1') || 1), 0));
  const qst    = berechneAnrechenbareQst(csvQstBuchungen(cash), year);
  const whtEur = qst.anrechenbar;
  const intEur = round2(ints.reduce((s, r) =>
    s + parseFloat(r['Amount'] || '0') * (parseFloat(r['FXRateToBase'] || '1') || 1), 0));

  return {
    ...base,
    // Anlage KAP Zeilen komplett
    z7_dividenden:  divEur,
    z41_quellensteuer: whtEur, qstUnbekannt: qst.unbekannt,
    z14_zinsen:     intEur,
    // Rohdaten
    divEur, whtEur, intEur,
    divCount: divs.length,
    whtCount: whts.length,
  };
}

function buildKiFlexCashSummary(trades, cash, yearlyResults) {
  return {
    totalTrades:      trades.length,
    totalDividenden:  cash.dividenden.length,
    totalQuellensteuer: cash.quellensteuer.length,
    totalZinsen:      cash.zinsen.length,
    years:            Object.keys(yearlyResults).sort(),
    byYear:           yearlyResults,
  };
}

// ── KI-FLEX FULL CSV PARSER (Account Info + Trades + Cash) ───

/**
 * Parst das neue Flex Query Format mit 3 Sektionen:
 * 1. Account Information (Name, AccountType)
 * 2. Trades (FifoPnlRealized, FXRateToBase, CostBasis, etc.)
 * 3. Cash Transactions (Dividenden, WHT, Zinsen)
 *
 * Ermöglicht automatische Erkennung von:
 * - Einzel- vs. Gemeinschaftskonto (AND im Namen)
 * - Kontoinhaber-Namen für DOCX-Header
 *
 * @param {string} csvText
 * @returns {KiFlexFullResult}
 */
export function parseKiFlexFullCSV(csvText) {
  const lines = csvText.split(/\r?\n/);

  // Alle Header-Zeilen finden
  const headerIdxs = lines
    .map((l, i) => l.startsWith('"ClientAccountID"') ? i : -1)
    .filter(i => i >= 0);

  if (headerIdxs.length < 2) throw new Error('Ungültiges ki_flex_full Format');

  // Sektion 1: Account Information
  const accLine   = lines[1] || '';
  const accParts  = splitCSVLine(accLine);
  const kontoName = accParts[1] || '';
  const accType   = accParts[2] || '';
  const accountId = accParts[0] || '';
  const isJoint   = / and /i.test(kontoName);
  const inhaber   = isJoint
    ? kontoName.split(/ and /i).map(n => n.trim())
    : [kontoName];

  // Sektion 2: Trades (headerIdxs[1] bis headerIdxs[2])
  const tradeStart = headerIdxs[1];
  const tradeEnd   = headerIdxs.length > 2 ? headerIdxs[2] : lines.length;
  const tradeCols  = splitCSVLine(lines[tradeStart]);
  const tradeRows  = [];
  for (let i = tradeStart + 1; i < tradeEnd; i++) {
    if (!lines[i]?.trim()) continue;
    const vals = splitCSVLine(lines[i]);
    const row  = {};
    tradeCols.forEach((c, idx) => row[c] = (vals[idx] || '').trim());
    if (['STK','OPT'].includes(row['AssetClass'])) tradeRows.push(row);
  }

  // Sektion 3: Cash Transactions
  const cashStart = headerIdxs.length > 2 ? headerIdxs[2] : tradeEnd;
  const cashCols  = splitCSVLine(lines[cashStart]);
  const cashRows  = [];
  for (let i = cashStart + 1; i < lines.length; i++) {
    if (!lines[i]?.trim()) continue;
    const vals = splitCSVLine(lines[i]);
    const row  = {};
    cashCols.forEach((c, idx) => row[c] = (vals[idx] || '').trim());
    if (row['Type']) cashRows.push(row);
  }

  // Trades konvertieren
  const trades = tradeRows.map(r => convertKiFlexTrade(r));

  // Cash klassifizieren
  const cashResult = parseCashTransactions(cashRows);

  // Jahres-Ergebnisse berechnen
  // Primäres Jahr aus Cash Transactions (Mehrheitsjahr)
  const cashYearCounts = {};
  cashRows.forEach(r => {
    const y = (r['Date/Time']||'').slice(0,4);
    if (y) cashYearCounts[y] = (cashYearCounts[y]||0) + 1;
  });
  const tradeYears = [...new Set(tradeRows.map(r => r['TradeDate']?.slice(0,4)).filter(Boolean))];
  const cashYears  = Object.keys(cashYearCounts);
  // Primärjahr = Jahr mit den meisten Cash-Transaktionen
  const primaryYear = Object.entries(cashYearCounts).sort((a,b)=>b[1]-a[1])[0]?.[0] || '';
  const years = [...new Set([...cashYears, ...tradeYears])].sort();

  const yearlyResults = {};
  for (const year of years) {
    // Trades haben kein TradeDate → alle Trades diesem Jahr zuordnen
    // (jede Datei enthält nur ein Steuerjahr)
    const hasTradeDate = tradeRows.some(r => r['TradeDate']);
    const yt = hasTradeDate
      ? tradeRows.filter(r => r['TradeDate']?.slice(0,4) === year)
      : (year === primaryYear ? tradeRows : []);  // Trades → nur Primärjahr
    const yc = cashRows.filter(r => (r['Date/Time']||'').slice(0,4) === year);
    yearlyResults[year] = calcYearlyTaxFull(yt, yc, year);
  }

  // Datumsbereich
  const allDates = [
    ...tradeRows.map(r => formatDate(r['TradeDate']||'')),
    ...cashRows.map(r => formatDate((r['Date/Time']||'').slice(0,8))),
  ].filter(Boolean).sort();

  return {
    format:       'ki_flex_full_csv',
    accountId,
    kontoName,
    accType,
    isJoint,
    inhaber,
    dateRange:    { from: allDates[0]||'', to: allDates[allDates.length-1]||'' },
    trades,
    cashTransactions: cashResult, qstBuchungen: csvQstBuchungen(cashRows),
    yearlyResults,
    summary:      buildKiFlexCashSummary(trades, cashResult, yearlyResults),
  };
}

export const FLEX_MODULE_META = {
  version:   '1.1.0',
  created:   '2026-06-26',
  formats:   ['lots_csv', 'kontoauszug', 'transaction_history', 'ki_flex_full_csv', 'ki_flex_cash_csv', 'ki_flex_csv', 'activity_flex_csv', 'activity_xml (planned)'],
  nextStep:  'Activity Flex Query mit TradeDate, BuySell, OpenCloseIndicator',
};
