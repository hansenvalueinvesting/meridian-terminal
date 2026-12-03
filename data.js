// Data layer. Runs in the main process (or plain Node for tests).
// Free sources only:
//   prices  - Yahoo Finance chart feed (delayed)
//   filings - SEC EDGAR (data.sec.gov)
//   macro   - FRED public CSV download
//   news    - Google News RSS
const fs = require('fs');
const path = require('path');

const APP_UA = 'meridian-terminal/0.1 (personal desktop app)';
let dataDir = null;
let settings = { watchlist: ['AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA', 'BRK-B', 'JPM', 'XOM'], contactEmail: '' };

function init(dir) {
  dataDir = dir;
  fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
  try { settings = Object.assign(settings, JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'))); } catch (e) { /* first run */ }
  try { Object.assign(cikMap, JSON.parse(fs.readFileSync(path.join(dir, 'cache', 'cik.json'), 'utf8'))); } catch (e) { /* none yet */ }
}
function saveSettings() {
  if (dataDir) fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify(settings, null, 2));
}
// API keys never leave this process: screens only learn which ones are set
function getSettings() { const k = settings.keys || {}; return Object.assign({}, settings, { keys: { finnhub: !!k.finnhub, fred: !!k.fred } }); }
function setSetting(key, value) {
  if (!['watchlist', 'contactEmail', 'statsOff'].includes(key)) throw new Error('Unknown setting ' + key);
  settings[key] = value; saveSettings(); return getSettings();
}
const KEY_NAMES = { FINNHUB: 'finnhub', FRED: 'fred' };
function setKey(name, value) {
  const k = KEY_NAMES[String(name || '').toUpperCase()]; if (!k) throw new Error('Unknown key name. Use FINNHUB or FRED.');
  value = String(value || '').trim();
  if (value && !/^[A-Za-z0-9_-]{8,80}$/.test(value)) throw new Error('That does not look like an API key');
  settings.keys = Object.assign({}, settings.keys); if (value) settings.keys[k] = value; else delete settings.keys[k];
  saveSettings(); return getSettings();
}
const keyOf = name => (settings.keys || {})[name] || '';

// ---------- http + cache ----------
const mem = new Map();
async function cached(key, ttlMs, fn) {
  const hit = mem.get(key);
  if (hit && hit.has && Date.now() - hit.t < ttlMs) return hit.v;
  if (hit && hit.p) return hit.p;
  const p = fn().then(
    v => { mem.set(key, { t: Date.now(), v, has: true }); return v; },
    e => { if (hit && hit.has) mem.set(key, { t: hit.t, v: hit.v, has: true }); else mem.delete(key); throw e; });
  mem.set(key, Object.assign({}, hit || {}, { p }));
  return p;
}

async function http(url, { ua = APP_UA, timeout = 20000, type = 'text' } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': ua, 'Accept-Encoding': 'gzip, deflate' }, signal: ctl.signal });
    if (!r.ok) {
      const host = new URL(url).hostname;
      const e = new Error(r.status === 403 && /(^|\.)sec\.gov$/.test(host) ? 'The SEC is refusing requests from this app at the moment. It does that to automated tools that do not name a contact: run SET EMAIL <address> once, or try again in ten minutes.' : `HTTP ${r.status} from ${host}`);
      e.status = r.status; throw e;
    }
    return type === 'json' ? await r.json() : await r.text();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`Timed out reading ${new URL(url).hostname}`);
    throw e;
  } finally { clearTimeout(timer); }
}

// simple concurrency limiter
function limiter(n) {
  let active = 0; const q = [];
  const next = () => { if (active >= n || !q.length) return; active++; const { fn, res, rej } = q.shift(); fn().then(res, rej).finally(() => { active--; next(); }); };
  return fn => new Promise((res, rej) => { q.push({ fn, res, rej }); next(); });
}
const yLimit = limiter(6), fredLimit = limiter(4);
// The SEC allows ten requests a second and blocks clients that go over, so its requests are also spaced out in time.
const secSlots = limiter(4); let secNext = 0;
const secLimit = fn => secSlots(async () => {
  const now = Date.now(); const at = Math.max(now, secNext); secNext = at + 140;
  if (at > now) await new Promise(r => setTimeout(r, at - now));
  return fn();
});

// ---------- prices (Yahoo chart feed) ----------
const RANGES = {
  '1D': ['1d', '5m'], '5D': ['5d', '15m'], '1M': ['1mo', '1d'], '3M': ['3mo', '1d'], '6M': ['6mo', '1d'],
  'YTD': ['ytd', '1d'], '1Y': ['1y', '1d'], '2Y': ['2y', '1d'], '5Y': ['5y', '1wk'], '10Y': ['10y', '1wk'], 'MAX': ['max', '1mo'],
};

async function rawChart(symbol, range, interval, events) {
  // range=max comes back cut short for some long-listed stocks, so ask for the whole span by date instead
  const span = range === 'max' ? `period1=0&period2=${(Math.floor(Date.now() / 86400000) + 2) * 86400}` : `range=${range}`;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${span}&interval=${interval}&includePrePost=false${events ? '&events=div,splits' : ''}`;
  const ttl = /m$/.test(interval) && interval !== '1mo' ? 30000 : 60000;
  return cached('yc:' + url, ttl, () => yLimit(async () => {
    let j;
    try { j = await http(url, { type: 'json' }); }
    catch (e) { if (e.status === 404) throw new Error(`Unknown security ${symbol}`); throw e; }
    const res = j && j.chart && j.chart.result && j.chart.result[0];
    if (!res) throw new Error(`No price data for ${symbol}`);
    return res;
  }));
}

function bars(res) {
  const t = res.timestamp || [];
  const q = (res.indicators.quote && res.indicators.quote[0]) || {};
  const out = [];
  for (let i = 0; i < t.length; i++) {
    if (q.close == null || q.close[i] == null) continue;
    out.push({ t: t[i] * 1000, o: q.open[i] ?? q.close[i], h: q.high[i] ?? q.close[i], l: q.low[i] ?? q.close[i], c: q.close[i], v: q.volume ? q.volume[i] || 0 : 0 });
  }
  return out;
}

async function chart(symbol, rangeKey = '1Y') {
  const [range, interval] = RANGES[rangeKey] || RANGES['1Y'];
  const res = await rawChart(symbol, range, interval, true);
  const m = res.meta;
  const divs = res.events && res.events.dividends ? Object.values(res.events.dividends).map(d => ({ t: d.date * 1000, amount: d.amount })) : [];
  return {
    symbol: m.symbol, name: m.longName || m.shortName || m.symbol, currency: m.currency, exchange: m.fullExchangeName || m.exchangeName,
    type: m.instrumentType, range: rangeKey, interval, intraday: /m$|h$/.test(interval) && interval !== '1mo',
    prevClose: m.previousClose ?? m.chartPreviousClose, tz: m.exchangeTimezoneName, gmtoffset: m.gmtoffset,
    bars: bars(res), dividends: divs,
  };
}

async function quote(symbol) {
  const res = await rawChart(symbol, '5d', '1d', false);
  const m = res.meta; const b = bars(res);
  const last = m.regularMarketPrice ?? (b.length ? b[b.length - 1].c : null);
  // previous close: the bar before the latest session
  let prev = null;
  if (b.length >= 2) {
    const lastBarDay = new Date(b[b.length - 1].t + m.gmtoffset * 1000).toISOString().slice(0, 10);
    const mktDay = new Date(m.regularMarketTime * 1000 + m.gmtoffset * 1000).toISOString().slice(0, 10);
    prev = lastBarDay === mktDay ? b[b.length - 2].c : b[b.length - 1].c;
  } else prev = m.chartPreviousClose;
  const chg = last != null && prev != null ? last - prev : null;
  const live = await livePrice(m.symbol, m.instrumentType).catch(() => null);
  if (live && live.price > 0) {
    const p0 = live.prevClose || prev; const c = p0 != null ? live.price - p0 : null;
    return {
      symbol: m.symbol, name: m.longName || m.shortName || m.symbol, currency: m.currency, exchange: m.fullExchangeName || m.exchangeName,
      type: m.instrumentType, price: live.price, prevClose: p0, change: c, changePct: c != null && p0 ? (c / p0) * 100 : null,
      open: live.open ?? (b.length ? b[b.length - 1].o : null), high: Math.max(live.high ?? live.price, live.price), low: Math.min(live.low ?? live.price, live.price), volume: m.regularMarketVolume,
      high52: Math.max(m.fiftyTwoWeekHigh ?? live.price, live.price), low52: Math.min(m.fiftyTwoWeekLow ?? live.price, live.price), time: live.time || Date.now(), tz: m.exchangeTimezoneName, gmtoffset: m.gmtoffset,
      hint: m.priceHint, realtime: true, source: live.source,
    };
  }
  return {
    symbol: m.symbol, name: m.longName || m.shortName || m.symbol, currency: m.currency, exchange: m.fullExchangeName || m.exchangeName,
    type: m.instrumentType, price: last, prevClose: prev, change: chg, changePct: chg != null && prev ? (chg / prev) * 100 : null,
    open: b.length ? b[b.length - 1].o : null, high: m.regularMarketDayHigh, low: m.regularMarketDayLow, volume: m.regularMarketVolume,
    high52: m.fiftyTwoWeekHigh, low52: m.fiftyTwoWeekLow, time: m.regularMarketTime * 1000, tz: m.exchangeTimezoneName, gmtoffset: m.gmtoffset,
    hint: m.priceHint,
  };
}

// Real-time prices where a free source exists: crypto from Coinbase's public feed (no key), US stocks from Finnhub if the user has set a key.
let finnPausedUntil = 0; const finnLimit = limiter(3);
async function livePrice(symbol, type) {
  if (type === 'CRYPTOCURRENCY' && /^[A-Z0-9]+-USD$/.test(symbol)) {
    return cached('cb:' + symbol, 5000, async () => {
      const j = await http(`https://api.exchange.coinbase.com/products/${symbol}/ticker`, { type: 'json', timeout: 6000 });
      const price = +j.price; return price > 0 ? { price, time: Date.parse(j.time) || Date.now(), source: 'Coinbase' } : null;
    });
  }
  const key = keyOf('finnhub');
  if (key && type === 'EQUITY' && /^[A-Z]{1,5}(-[A-Z])?$/.test(symbol) && Date.now() > finnPausedUntil) {
    return cached('fh:' + symbol, 10000, () => finnLimit(async () => {
      try {
        const j = await http(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol.replace('-', '.'))}&token=${encodeURIComponent(key)}`, { type: 'json', timeout: 6000 });
        return j && j.c > 0 ? { price: j.c, prevClose: j.pc || null, open: j.o || null, high: j.h || null, low: j.l || null, time: j.t ? j.t * 1000 : Date.now(), source: 'Finnhub' } : null;
      } catch (e) { if (e.status === 429 || e.status === 401 || e.status === 403) finnPausedUntil = Date.now() + (e.status === 429 ? 60000 : 600000); return null; } // over the free limit or a bad key: use delayed prices for a while
    }));
  }
  return null;
}
// what the optional sources are doing, for the settings screen
async function keysInfo() {
  const out = { finnhub: { set: !!keyOf('finnhub') }, fred: { set: !!keyOf('fred') } };
  if (out.finnhub.set) { try { const j = await http(`https://finnhub.io/api/v1/quote?symbol=AAPL&token=${encodeURIComponent(keyOf('finnhub'))}`, { type: 'json', timeout: 8000 }); out.finnhub.ok = j && j.c > 0; if (out.finnhub.ok) finnPausedUntil = 0; } catch (e) { out.finnhub.ok = false; out.finnhub.error = e.status === 401 ? 'Finnhub does not accept this key' : e.message; } }
  if (out.fred.set) { try { await econCalendar(1); out.fred.ok = true; } catch (e) { out.fred.ok = false; out.fred.error = e.message; } }
  return out;
}

async function quotes(symbols) {
  return Promise.all(symbols.map(s => quote(s).catch(e => ({ symbol: s, error: e.message }))));
}

// small intraday series for sparklines / boards
async function spark(symbol) {
  const res = await rawChart(symbol, '1d', '5m', false);
  return { symbol, prevClose: res.meta.previousClose ?? res.meta.chartPreviousClose, points: bars(res).map(b => b.c) };
}

// trailing returns from a 1y daily series
async function performance(symbol) {
  const res = await rawChart(symbol, '5y', '1wk', false);
  const day = await rawChart(symbol, '1y', '1d', true);
  const d = bars(day), w = bars(res);
  if (!d.length) return {};
  const last = d[d.length - 1];
  const at = (arr, ms) => { const target = last.t - ms; let best = arr[0]; for (const b of arr) { if (b.t <= target) best = b; else break; } return best; };
  const D = 86400000;
  const ret = b => (b && b.c ? (last.c / b.c - 1) * 100 : null);
  const ytdStart = d.find(b => new Date(b.t).getUTCFullYear() === new Date(last.t).getUTCFullYear());
  const ytdIdx = d.indexOf(ytdStart);
  const closes = d.map(b => b.c);
  const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length || 1)) * Math.sqrt(252) * 100;
  const sma = n => (closes.length >= n ? closes.slice(-n).reduce((a, b) => a + b, 0) / n : null);
  const divs = day.events && day.events.dividends ? Object.values(day.events.dividends) : [];
  const divTTM = divs.filter(x => x.date * 1000 > last.t - 365 * D).reduce((a, x) => a + x.amount, 0);
  return {
    r5d: ret(at(d, 7 * D)), r1m: ret(at(d, 30 * D)), r3m: ret(at(d, 91 * D)), r6m: ret(at(d, 182 * D)),
    rytd: ytdIdx > 0 ? ret(d[ytdIdx - 1]) : ret(d[0]), r1y: ret(d[0]), r3y: w.length ? ret(at(w, 3 * 365 * D)) : null, r5y: w.length ? ret(w[0]) : null,
    vol1y: vol, sma50: sma(50), sma200: sma(200), avgVol3m: d.slice(-63).reduce((a, b) => a + b.v, 0) / Math.min(63, d.length), divTTM,
  };
}

// splits and dividends over the whole price history
async function corporateActions(symbol) {
  const res = await rawChart(symbol, 'max', '1mo', true);
  const ev = res.events || {};
  const splits = Object.values(ev.splits || {}).filter(x => x.numerator > 0 && x.denominator > 0)
    .map(x => ({ t: x.date * 1000, date: new Date(x.date * 1000).toISOString().slice(0, 10), ratio: x.numerator / x.denominator, text: x.splitRatio || `${x.numerator}:${x.denominator}` })).sort((a, b) => a.t - b.t);
  const dividends = Object.values(ev.dividends || {}).map(x => ({ t: x.date * 1000, amount: x.amount })).sort((a, b) => a.t - b.t);
  return { meta: res.meta, splits, dividends };
}

// dividend history: every payment, yearly totals, growth
async function dividends(symbol) {
  const [ca, q] = await Promise.all([corporateActions(symbol), quote(symbol)]);
  const off = (ca.meta.gmtoffset || 0) * 1000;
  const pays = ca.dividends.map(x => ({ t: x.t, date: new Date(x.t + off).toISOString().slice(0, 10), amount: x.amount }));
  const byYear = new Map();
  for (const p of pays) { const y = +p.date.slice(0, 4); const cur = byYear.get(y) || { year: y, total: 0, count: 0 }; cur.total += p.amount; cur.count++; byYear.set(y, cur); }
  const years = [...byYear.values()].sort((a, b) => a.year - b.year);
  const thisYear = new Date().getUTCFullYear();
  years.forEach((y, i) => { y.partial = y.year === thisYear; y.growth = i > 0 && years[i - 1].total > 0 && years[i - 1].year === y.year - 1 && !y.partial ? (y.total / years[i - 1].total - 1) * 100 : null; });
  const full = years.filter(y => !y.partial);
  const cagr = n => { if (full.length <= n) return null; const a = full[full.length - 1], b = full[full.length - 1 - n]; return b.total > 0 && a.total > 0 && a.year - b.year === n ? (Math.pow(a.total / b.total, 1 / n) - 1) * 100 : null; };
  let streak = 0; for (let i = full.length - 1; i > 0 && full[i].year - full[i - 1].year === 1 && full[i].total > full[i - 1].total * 1.0001; i--) streak++;
  const now = Date.now();
  const ttm = pays.filter(p => p.t > now - 365 * 86400000).reduce((a, p) => a + p.amount, 0);
  return {
    symbol: q.symbol, name: q.name, currency: q.currency, price: q.price, ttm, yield: q.price ? (ttm / q.price) * 100 : null,
    perYear: full.length ? full[full.length - 1].count : 0, last: pays.length ? pays[pays.length - 1] : null,
    cagr1: cagr(1), cagr3: cagr(3), cagr5: cagr(5), cagr10: cagr(10), streak, years, payments: pays.slice().reverse(), splits: ca.splits.slice().reverse(),
  };
}

// ---------- FRED ----------
async function fred(series, years = 5) {
  const id = String(series).toUpperCase().replace(/[^A-Z0-9_]/g, '');
  const start = new Date(Date.now() - years * 365.25 * 86400000).toISOString().slice(0, 10);
  const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${start}`;
  return cached('fred:' + url, 15 * 60000, () => fredLimit(async () => {
    let txt;
    try { txt = await http(url, { timeout: 25000 }); }
    catch (e) { if (e.status === 404 || e.status === 400) throw new Error(`Unknown FRED series ${id}`); throw e; }
    const lines = txt.trim().split('\n');
    if (!/observation_date/i.test(lines[0] || '')) throw new Error(`Unknown FRED series ${id}`);
    const pts = [];
    for (const ln of lines.slice(1)) {
      const [d, v] = ln.split(',');
      const n = parseFloat(v);
      if (d && Number.isFinite(n)) pts.push({ t: Date.parse(d + 'T00:00:00Z'), v: n });
    }
    return { id, points: pts };
  }));
}

const CURVE = [['1M', 'DGS1MO', 1 / 12], ['3M', 'DGS3MO', 0.25], ['6M', 'DGS6MO', 0.5], ['1Y', 'DGS1', 1], ['2Y', 'DGS2', 2], ['3Y', 'DGS3', 3], ['5Y', 'DGS5', 5], ['7Y', 'DGS7', 7], ['10Y', 'DGS10', 10], ['20Y', 'DGS20', 20], ['30Y', 'DGS30', 30]];
async function yieldCurve() {
  const all = await Promise.all(CURVE.map(([, id]) => fred(id, 1.2).catch(() => ({ id, points: [] }))));
  const pick = (pts, ms) => { let best = null; for (const p of pts) { if (p.t <= ms) best = p; else break; } return best; };
  const lastT = Math.max(...all.map(s => (s.points.length ? s.points[s.points.length - 1].t : 0)));
  const D = 86400000;
  const snap = ms => all.map(s => { const p = pick(s.points, ms); return p ? p.v : null; });
  return {
    tenors: CURVE.map(c => c[0]), years: CURVE.map(c => c[2]), asOf: lastT,
    now: snap(lastT), d1: snap(lastT - D), w1: snap(lastT - 7 * D), m1: snap(lastT - 30 * D), m3: snap(lastT - 91 * D), y1: snap(lastT - 365 * D),
    history10y: all[8].points, history2y: all[4].points,
  };
}

// macro dashboard: [label, series, transform, unit, decimals]
const ECO = [
  ['GROWTH', [
    ['Real GDP (QoQ ann.)', 'A191RL1Q225SBEA', 'level', '%', 1],
    ['Industrial Production (YoY)', 'INDPRO', 'yoy', '%', 1],
    ['Retail Sales (MoM)', 'RSAFS', 'mom', '%', 1],
    ['Housing Starts (k, ann.)', 'HOUST', 'level', '', 0],
    ['Consumer Sentiment (UMich)', 'UMCSENT', 'level', '', 1],
  ]],
  ['LABOR', [
    ['Unemployment Rate', 'UNRATE', 'level', '%', 1],
    ['Nonfarm Payrolls (chg, k)', 'PAYEMS', 'diff', '', 0],
    ['Initial Jobless Claims (k)', 'ICSA', 'levelk', '', 0],
    ['Avg Hourly Earnings (YoY)', 'CES0500000003', 'yoy', '%', 1],
  ]],
  ['INFLATION', [
    ['CPI (YoY)', 'CPIAUCSL', 'yoy', '%', 1],
    ['Core CPI (YoY)', 'CPILFESL', 'yoy', '%', 1],
    ['Core PCE (YoY)', 'PCEPILFE', 'yoy', '%', 1],
    ['PPI Final Demand (YoY)', 'PPIFIS', 'yoy', '%', 1],
    ['5Y Breakeven Inflation', 'T5YIE', 'level', '%', 2],
  ]],
  ['RATES & MONEY', [
    ['Fed Funds Effective', 'FEDFUNDS', 'level', '%', 2],
    ['Fed Funds Target (upper)', 'DFEDTARU', 'level', '%', 2],
    ['10Y Treasury', 'DGS10', 'level', '%', 2],
    ['10Y - 2Y Spread', 'T10Y2Y', 'level', '%', 2],
    ['30Y Mortgage Rate', 'MORTGAGE30US', 'level', '%', 2],
    ['M2 Money Supply (YoY)', 'M2SL', 'yoy', '%', 1],
    ['HY Credit Spread (OAS)', 'BAMLH0A0HYM2', 'level', '%', 2],
  ]],
];
function transform(points, kind) {
  if (kind === 'level') return points;
  if (kind === 'levelk') return points.map(p => ({ t: p.t, v: p.v / 1000 }));
  if (kind === 'diff') return points.slice(1).map((p, i) => ({ t: p.t, v: p.v - points[i].v }));
  if (kind === 'mom') return points.slice(1).map((p, i) => ({ t: p.t, v: (p.v / points[i].v - 1) * 100 }));
  if (kind === 'yoy') {
    const out = [];
    for (let i = 0; i < points.length; i++) {
      const target = points[i].t - 365.25 * 86400000;
      let j = -1;
      for (let k = i - 1; k >= 0; k--) { if (Math.abs(points[k].t - target) < 20 * 86400000) { j = k; break; } if (points[k].t < target - 20 * 86400000) break; }
      if (j >= 0) out.push({ t: points[i].t, v: (points[i].v / points[j].v - 1) * 100 });
    }
    return out;
  }
  return points;
}
async function eco() {
  const groups = [];
  for (const [name, rows] of ECO) {
    const items = await Promise.all(rows.map(async ([label, id, kind, unit, dec]) => {
      try {
        const s = await fred(id, 3);
        const pts = transform(s.points, kind);
        const n = pts.length;
        return { label, id, unit, dec, last: n ? pts[n - 1].v : null, prev: n > 1 ? pts[n - 2].v : null, date: n ? pts[n - 1].t : null, hist: pts.slice(-24).map(p => p.v) };
      } catch (e) { return { label, id, unit, dec, error: e.message }; }
    }));
    groups.push({ name, items });
  }
  return groups;
}

// ---------- news (Google News RSS) ----------
function decodeXml(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&');
}
function parseRss(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g; let m;
  while ((m = re.exec(xml))) {
    const it = m[1];
    const tag = t => { const x = new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`).exec(it); return x ? decodeXml(x[1]).trim() : ''; };
    let title = tag('title'); const source = tag('source');
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));
    const link = tag('link');
    if (!/^https:\/\//.test(link)) continue;
    items.push({ title, source, link, time: Date.parse(tag('pubDate')) || null });
  }
  return items.sort((a, b) => (b.time || 0) - (a.time || 0));
}
const TOPICS = { TOP: 'BUSINESS', BUSINESS: 'BUSINESS', WORLD: 'WORLD', TECH: 'TECHNOLOGY', US: 'NATION', SCIENCE: 'SCIENCE' };
async function news({ query, topic } = {}) {
  // ALL: every topic merged into one feed, newest first, the same story listed once
  if (!query && String(topic || '').toUpperCase() === 'ALL') {
    const names = [['Business', 'TOP'], ['World', 'WORLD'], ['Tech', 'TECH'], ['US', 'US'], ['Science', 'SCIENCE']];
    const lists = await Promise.all(names.map(([label, t]) => news({ topic: t }).then(items => items.map(i => Object.assign({}, i, { topic: label }))).catch(() => [])));
    const seen = new Set(); const out = [];
    for (const it of lists.flat().sort((x, y) => (y.time || 0) - (x.time || 0))) { const k = it.title.toLowerCase(); if (seen.has(k)) continue; seen.add(k); out.push(it); }
    if (!out.length) throw new Error('No news could be loaded');
    return out.slice(0, 200);
  }
  let url;
  if (query) url = `https://news.google.com/rss/search?q=${encodeURIComponent(query + ' when:14d')}&hl=en-US&gl=US&ceid=US:en`;
  else url = `https://news.google.com/rss/headlines/section/topic/${TOPICS[(topic || 'TOP').toUpperCase()] || 'BUSINESS'}?hl=en-US&gl=US&ceid=US:en`;
  return cached('news:' + url, 120000, async () => parseRss(await http(url)).slice(0, 80));
}

// ---------- SEC EDGAR ----------
function secUa() { return settings.contactEmail ? `${APP_UA} ${settings.contactEmail}` : APP_UA; }
// Seed of large US filers so lookups work before the full SEC ticker list is available.
const cikMap = require('./cik-seed.json');
let fullListTried = 0, fullListLoading = null;
// callers that arrive while the list is still downloading wait for the same download
function loadFullTickerList() {
  if (fullListLoading) return fullListLoading;
  if (Date.now() - fullListTried < 6 * 3600000) return Promise.resolve();
  fullListTried = Date.now();
  fullListLoading = fetchFullTickerList().finally(() => { fullListLoading = null; });
  return fullListLoading;
}
async function fetchFullTickerList() {
  try {
    const j = await http('https://www.sec.gov/files/company_tickers.json', { ua: secUa(), type: 'json' });
    // the SEC lists companies largest first, so the position doubles as a rough size rank
    for (const k of Object.keys(j)) cikMap[String(j[k].ticker).toUpperCase()] = { cik: j[k].cik_str, name: j[k].title, rank: +k };
    if (dataDir) fs.writeFileSync(path.join(dataDir, 'cache', 'cik.json'), JSON.stringify(cikMap));
  } catch (e) { /* SEC refuses this file to clients without a contact address; the seed list still works */ }
}
function normTicker(sym) { return String(sym).toUpperCase().replace(/\./g, '-'); }
async function cikFor(symbol) {
  const t = normTicker(symbol);
  if (!cikMap[t]) await loadFullTickerList();
  const hit = cikMap[t] || cikMap[t.replace(/-/g, '')];
  if (!hit) {
    const e = new Error(settings.contactEmail
      ? `${t} is not in the SEC filer list (non-US listings, funds and indices have no SEC fundamentals)`
      : `No SEC filer number known for ${t}. The SEC only serves its full ticker list to clients that give a contact address: run SET EMAIL <address> once to unlock every US filer.`);
    e.code = 'NOCIK'; throw e;
  }
  return hit.cik;
}
const pad = cik => String(cik).padStart(10, '0');

async function diskCached(name, ttlMs, fn) {
  const f = dataDir && path.join(dataDir, 'cache', name);
  if (f) { try { const st = fs.statSync(f); if (Date.now() - st.mtimeMs < ttlMs) return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* miss */ } }
  const v = await fn();
  if (f) { try { fs.writeFileSync(f, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  return v;
}
async function submissions(symbol) {
  const cik = await cikFor(symbol);
  return cached('sub:' + cik, 10 * 60000, () => secLimit(() => http(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`, { ua: secUa(), type: 'json' })));
}
async function facts(symbol) {
  const cik = await cikFor(symbol);
  return cached('facts:' + cik, 6 * 3600000, () => diskCached(`facts-${cik}.json`, 12 * 3600000, () => secLimit(() => http(`https://data.sec.gov/api/xbrl/companyfacts/CIK${pad(cik)}.json`, { ua: secUa(), type: 'json', timeout: 40000 }))));
}

async function profile(symbol) {
  const s = await submissions(symbol);
  const a = (s.addresses && s.addresses.business) || {};
  return {
    cik: s.cik, name: s.name, sic: s.sic, industry: s.sicDescription, sector: s.ownerOrg ? s.ownerOrg.replace(/^\d+\s*/, '') : '', category: s.category,
    tickers: s.tickers || [], exchanges: s.exchanges || [], ein: s.ein, stateInc: s.stateOfIncorporationDescription || s.stateOfIncorporation,
    fiscalYearEnd: s.fiscalYearEnd, website: s.website || '', phone: s.phone || '',
    address: [a.street1, a.street2, [a.city, a.stateOrCountry, a.zipCode].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    formerNames: (s.formerNames || []).map(f => f.name),
  };
}

async function filings(symbol, formFilter) {
  const s = await submissions(symbol);
  const r = s.filings.recent; const out = [];
  const cik = String(parseInt(s.cik, 10));
  for (let i = 0; i < r.accessionNumber.length && out.length < 200; i++) {
    const form = r.form[i];
    if (formFilter && !formFilter.some(f => form.toUpperCase().startsWith(f))) continue;
    const acc = r.accessionNumber[i].replace(/-/g, '');
    out.push({
      form, date: r.filingDate[i], period: r.reportDate[i], desc: r.primaryDocDescription[i] || '', items: r.items ? r.items[i] : '',
      url: r.primaryDocument[i] ? `https://www.sec.gov/Archives/edgar/data/${cik}/${acc}/${r.primaryDocument[i]}` : `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}`,
    });
  }
  return { name: s.name, filings: out };
}

// --- financial statements from XBRL company facts ---
const DAY = 86400000;
const ROWS = {
  IS: [
    ['Revenue', 'flow', ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'RevenuesNetOfInterestExpense']],
    ['Cost of Revenue', 'flow', ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold']],
    ['Gross Profit', 'flow', ['GrossProfit']],
    ['R&D Expense', 'flow', ['ResearchAndDevelopmentExpense']],
    ['SG&A Expense', 'flow', ['SellingGeneralAndAdministrativeExpense']],
    ['Operating Income', 'flow', ['OperatingIncomeLoss']],
    ['Interest Expense', 'flow', ['InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt']],
    ['Pretax Income', 'flow', ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments']],
    ['Income Tax', 'flow', ['IncomeTaxExpenseBenefit']],
    ['Net Income', 'flow', ['NetIncomeLoss', 'ProfitLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic']],
    ['EPS Basic', 'flow', ['EarningsPerShareBasic'], 'USD/shares'],
    ['EPS Diluted', 'flow', ['EarningsPerShareDiluted'], 'USD/shares'],
    ['Diluted Shares', 'flow', ['WeightedAverageNumberOfDilutedSharesOutstanding'], 'shares'],
    ['Dividends / Share', 'flow', ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid'], 'USD/shares'],
  ],
  BS: [
    ['Cash & Equivalents', 'inst', ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents']],
    ['Short-Term Investments', 'inst', ['MarketableSecuritiesCurrent', 'ShortTermInvestments', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent']],
    ['Accounts Receivable', 'inst', ['AccountsReceivableNetCurrent']],
    ['Inventory', 'inst', ['InventoryNet']],
    ['Total Current Assets', 'inst', ['AssetsCurrent']],
    ['PP&E, Net', 'inst', ['PropertyPlantAndEquipmentNet']],
    ['Goodwill', 'inst', ['Goodwill']],
    ['Total Assets', 'inst', ['Assets']],
    ['Accounts Payable', 'inst', ['AccountsPayableCurrent']],
    ['Total Current Liabilities', 'inst', ['LiabilitiesCurrent']],
    ['Long-Term Debt', 'inst', ['LongTermDebtNoncurrent', 'LongTermDebt']],
    ['Total Liabilities', 'inst', ['Liabilities']],
    ['Shareholders Equity', 'inst', ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest']],
  ],
  CF: [
    ['Cash from Operations', 'flow', ['NetCashProvidedByUsedInOperatingActivities']],
    ['Capital Expenditure', 'flow', ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets']],
    ['Free Cash Flow', 'derived', []],
    ['Depreciation & Amort.', 'flow', ['DepreciationDepletionAndAmortization', 'DepreciationAndAmortization', 'DepreciationAmortizationAndAccretionNet']],
    ['Stock-Based Comp.', 'flow', ['ShareBasedCompensation', 'AllocatedShareBasedCompensationExpense']],
    ['Cash from Investing', 'flow', ['NetCashProvidedByUsedInInvestingActivities']],
    ['Cash from Financing', 'flow', ['NetCashProvidedByUsedInFinancingActivities']],
    ['Dividends Paid', 'flow', ['PaymentsOfDividends', 'PaymentsOfDividendsCommonStock']],
    ['Share Repurchases', 'flow', ['PaymentsForRepurchaseOfCommonStock']],
  ],
};

// the same rows for foreign filers that report under IFRS (taxonomy ifrs-full)
const IFRS = {
  'Revenue': ['Revenue', 'RevenueFromContractsWithCustomers'],
  'Cost of Revenue': ['CostOfSales'],
  'Gross Profit': ['GrossProfit'],
  'R&D Expense': ['ResearchAndDevelopmentExpense'],
  'SG&A Expense': ['SellingGeneralAndAdministrativeExpense'],
  'Operating Income': ['ProfitLossFromOperatingActivities'],
  'Interest Expense': ['FinanceCosts', 'InterestExpense'],
  'Pretax Income': ['ProfitLossBeforeTax'],
  'Income Tax': ['IncomeTaxExpenseContinuingOperations'],
  'Net Income': ['ProfitLossAttributableToOwnersOfParent', 'ProfitLoss'],
  'EPS Basic': ['BasicEarningsLossPerShare'],
  'EPS Diluted': ['DilutedEarningsLossPerShare'],
  'Diluted Shares': ['AdjustedWeightedAverageShares', 'WeightedAverageShares'],
  'Dividends / Share': ['DividendsRecognisedAsDistributionsToOwnersPerShare', 'DividendsPaidOrdinarySharesPerShare'],
  'Cash & Equivalents': ['CashAndCashEquivalents'],
  'Short-Term Investments': ['OtherCurrentFinancialAssets', 'CurrentFinancialAssets'],
  'Accounts Receivable': ['TradeAndOtherCurrentReceivables', 'CurrentTradeReceivables'],
  'Inventory': ['Inventories'],
  'Total Current Assets': ['CurrentAssets'],
  'PP&E, Net': ['PropertyPlantAndEquipment'],
  'Goodwill': ['Goodwill'],
  'Total Assets': ['Assets'],
  'Accounts Payable': ['TradeAndOtherCurrentPayables', 'TradeAndOtherCurrentPayablesToTradeSuppliers'],
  'Total Current Liabilities': ['CurrentLiabilities'],
  'Long-Term Debt': ['LongtermBorrowings', 'NoncurrentPortionOfNoncurrentBondsIssued', 'NoncurrentFinancialLiabilities'],
  'Total Liabilities': ['Liabilities'],
  'Shareholders Equity': ['EquityAttributableToOwnersOfParent', 'Equity'],
  'Cash from Operations': ['CashFlowsFromUsedInOperatingActivities'],
  'Capital Expenditure': ['PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities', 'PurchaseOfPropertyPlantAndEquipmentIntangibleAssetsOtherThanGoodwillInvestmentPropertyAndOtherNoncurrentAssets'],
  'Depreciation & Amort.': ['DepreciationAndAmortisationExpense', 'AdjustmentsForDepreciationAndAmortisationExpense', 'DepreciationAmortisationAndImpairmentLossReversalOfImpairmentLossRecognisedInProfitOrLoss'],
  'Stock-Based Comp.': ['AdjustmentsForSharebasedPayments', 'ExpenseFromSharebasedPaymentTransactionsWithEmployees'],
  'Cash from Investing': ['CashFlowsFromUsedInInvestingActivities'],
  'Cash from Financing': ['CashFlowsFromUsedInFinancingActivities'],
  'Dividends Paid': ['DividendsPaidClassifiedAsFinancingActivities', 'DividendsPaid', 'DividendsPaidToEquityHoldersOfParentClassifiedAsFinancingActivities'],
  'Share Repurchases': ['PaymentsToAcquireOrRedeemEntitysShares'],
};

// A figure filed before a stock split is in pre-split shares. factor = product of the splits that came after the filing.
function splitFactor(splits, filed) {
  let f = 1; if (!splits || !filed) return f;
  for (const s of splits) if (s.date > filed) f *= s.ratio;
  return f;
}

// collect {end -> {val, start, filed}} for one tag list; earlier tags take priority per period
function collect(gaap, tags, unit, kind, periodic, splits) {
  const byEnd = new Map();
  const perShare = /\/shares$/.test(unit), isShares = unit === 'shares';
  for (const tag of tags) {
    const f = gaap[tag]; if (!f || !f.units) continue;
    let arr = f.units[unit] || f.units[Object.keys(f.units)[0]]; if (!arr) continue;
    if (splits && splits.length && (perShare || isShares)) arr = arr.map(e => { const k = splitFactor(splits, e.filed); return k === 1 ? e : Object.assign({}, e, { val: perShare ? e.val / k : e.val * k, adjusted: true }); });
    const mine = new Map();
    const keep = e => { const cur = mine.get(e.end); if (!cur || e.filed > cur.filed) mine.set(e.end, { val: e.val, start: e.start, end: e.end, filed: e.filed, form: e.form, adjusted: e.adjusted }); };
    const longer = new Map(); // year-to-date and full-year facts, keyed start|end
    for (const e of arr) {
      if (kind === 'flow') {
        if (!e.start) continue;
        const days = (Date.parse(e.end) - Date.parse(e.start)) / DAY;
        if (periodic === 'A') { if (days > 340 && days < 380) keep(e); continue; }
        if (days > 75 && days < 105) keep(e);
        if (days > 75 && days < 380) { const k = e.start + '|' + e.end; const cur = longer.get(k); if (!cur || e.filed > cur.filed) longer.set(k, e); }
      } else if (!e.start) keep(e);
    }
    // Cash-flow (and some income) facts are reported year to date: a quarter is this period minus the one ending a quarter earlier.
    if (kind === 'flow' && periodic === 'Q' && unit !== 'shares') {
      for (const e of longer.values()) {
        if (mine.has(e.end)) continue;
        let prev = null;
        for (const o of longer.values()) { if (o.start !== e.start || o.end >= e.end) continue; const gap = (Date.parse(e.end) - Date.parse(o.end)) / DAY; if (gap > 75 && gap < 105) prev = o; }
        if (prev) mine.set(e.end, { val: e.val - prev.val, start: prev.end, end: e.end, filed: e.filed, derived: true, adjusted: e.adjusted || prev.adjusted });
      }
    }
    for (const [end, v] of mine) if (!byEnd.has(end)) byEnd.set(end, v);
  }
  return byEnd;
}

// which taxonomy and currency a filer reports in
function basisOf(factsJson) {
  const all = factsJson.facts || {};
  const usg = all['us-gaap'] || {}, ifr = all['ifrs-full'] || {};
  const has = (g, tags) => tags.some(t => g[t] && g[t].units);
  const ifrs = !has(usg, ['NetIncomeLoss', 'ProfitLoss', 'Assets']) && has(ifr, ['ProfitLoss', 'ProfitLossAttributableToOwnersOfParent', 'Assets']);
  const gaap = ifrs ? ifr : usg;
  if (!Object.keys(gaap).length) throw new Error('This filer has no financial data in SEC XBRL (it reports neither US-GAAP nor IFRS figures there)');
  // reporting currency: the money unit with the most facts on the headline tags (a USD "convenience" column loses to the real one)
  const count = {};
  for (const t of ifrs ? ['Revenue', 'ProfitLoss', 'Assets', 'Equity'] : ['Revenues', 'NetIncomeLoss', 'Assets', 'StockholdersEquity', 'ProfitLoss']) {
    const f = gaap[t]; if (!f || !f.units) continue;
    for (const [u, arr] of Object.entries(f.units)) if (/^[A-Z]{3}$/.test(u)) count[u] = (count[u] || 0) + arr.length;
  }
  const currency = Object.keys(count).sort((a, b) => count[b] - count[a] || (a === 'USD' ? -1 : 1))[0] || 'USD';
  return { gaap, ifrs, currency };
}

function buildStatements(factsJson, periodic, splits) {
  const { gaap, ifrs, currency } = basisOf(factsJson);
  if (ifrs) splits = null; // IFRS per-share figures are per ordinary share; the US listing is usually an ADR with its own splits
  const A = {}, Q = {};
  const allRows = [...ROWS.IS, ...ROWS.BS, ...ROWS.CF];
  let adjusted = false;
  for (const [label, kind, usTags, unit0] of allRows) {
    if (kind === 'derived') continue;
    const tags = ifrs ? IFRS[label] || [] : usTags;
    const unit = !unit0 ? currency : unit0 === 'USD/shares' ? currency + '/shares' : unit0;
    A[label] = collect(gaap, tags, unit, kind, 'A', splits);
    Q[label] = collect(gaap, tags, unit, kind, 'Q', splits);
    if (unit !== currency) for (const m of [A[label], Q[label]]) for (const v of m.values()) if (v.adjusted) adjusted = true;
  }
  // period ends: driven by net income / revenue annual facts
  const annualEnds = [...new Set([...A['Net Income'].keys(), ...A['Revenue'].keys()])].sort();
  // drop near-duplicate ends (restated 52/53 week calendars)
  const ends = [];
  for (const e of annualEnds) { if (ends.length && Date.parse(e) - Date.parse(ends[ends.length - 1]) < 200 * DAY) ends[ends.length - 1] = e; else ends.push(e); }
  let periods;
  const get = {};
  if (periodic === 'A') {
    periods = ends.slice(-20);
    for (const [label, kind] of allRows) { if (kind !== 'derived') get[label] = end => { const v = A[label].get(end); return v ? v.val : null; }; }
  } else {
    // derive Q4 = FY - (Q1+Q2+Q3) for flow rows
    for (const [label, kind, , unit] of allRows) {
      if (kind !== 'flow') continue;
      for (const [end, fy] of A[label]) {
        if (Q[label].has(end) || !fy.start) continue;
        const inside = [...Q[label].values()].filter(q => q.end < end && q.end > fy.start);
        if (inside.length === 3 && unit !== 'shares') Q[label].set(end, { val: fy.val - inside.reduce((a, q) => a + q.val, 0), start: null, end, derived: true });
        else if (inside.length === 3 && unit === 'shares') Q[label].set(end, { val: fy.val, start: null, end, derived: true });
      }
    }
    const qEnds = [...new Set([...Q['Net Income'].keys(), ...Q['Revenue'].keys()])].sort();
    const qe = [];
    for (const e of qEnds) { if (qe.length && Date.parse(e) - Date.parse(qe[qe.length - 1]) < 45 * DAY) qe[qe.length - 1] = e; else qe.push(e); }
    periods = qe.slice(-20);
    for (const [label, kind] of allRows) { if (kind !== 'derived') get[label] = end => { const v = Q[label].get(end); return v ? v.val : null; }; }
  }
  const table = key => ROWS[key].map(([label, kind]) => ({ label, values: periods.map(end => (kind === 'derived' ? null : get[label](end))) }));
  const IS = table('IS'), BS = table('BS'), CF = table('CF');
  const row = (t, l) => t.find(r => r.label === l).values;
  // derived rows
  const rev = row(IS, 'Revenue'), cogs = row(IS, 'Cost of Revenue'), gp = row(IS, 'Gross Profit');
  gp.forEach((v, i) => { if (v == null && rev[i] != null && cogs[i] != null) gp[i] = rev[i] - cogs[i]; });
  const cfo = row(CF, 'Cash from Operations'), capex = row(CF, 'Capital Expenditure'), fcf = row(CF, 'Free Cash Flow');
  fcf.forEach((_, i) => { if (cfo[i] != null) fcf[i] = cfo[i] - (capex[i] || 0); });
  const RATIOS = ratioRows(IS, BS, CF, periodic === 'A' ? 1 : 4, periodic === 'A' ? 1 : 4);
  return { entity: factsJson.entityName, periodic, periods, IS, BS, CF, RATIOS, currency, basis: ifrs ? 'IFRS' : 'US GAAP', splitAdjusted: adjusted };
}

function ratioRows(IS, BS, CF, ann, lag) {
  const row = (t, l) => t.find(r => r.label === l).values;
  const rev = row(IS, 'Revenue'), gp = row(IS, 'Gross Profit'), fcf = row(CF, 'Free Cash Flow');
  const ni = row(IS, 'Net Income'), op = row(IS, 'Operating Income'), eq = row(BS, 'Shareholders Equity'), ta = row(BS, 'Total Assets');
  const ca = row(BS, 'Total Current Assets'), cl = row(BS, 'Total Current Liabilities'), ltd = row(BS, 'Long-Term Debt'), eps = row(IS, 'EPS Diluted');
  const pct = (a, b) => (a != null && b ? (a / b) * 100 : null);
  const growth = arr => arr.map((v, i) => (i >= lag && v != null && arr[i - lag] ? (v / Math.abs(arr[i - lag]) - Math.sign(arr[i - lag])) * 100 : null));
  return [
    { label: 'Revenue Growth YoY %', values: growth(rev) },
    { label: 'EPS Growth YoY %', values: growth(eps) },
    { label: 'Gross Margin %', values: gp.map((v, i) => pct(v, rev[i])) },
    { label: 'Operating Margin %', values: op.map((v, i) => pct(v, rev[i])) },
    { label: 'Net Margin %', values: ni.map((v, i) => pct(v, rev[i])) },
    { label: 'FCF Margin %', values: fcf.map((v, i) => pct(v, rev[i])) },
    { label: 'Return on Equity %', values: ni.map((v, i) => pct(v != null ? v * ann : null, eq[i])) },
    { label: 'Return on Assets %', values: ni.map((v, i) => pct(v != null ? v * ann : null, ta[i])) },
    { label: 'Current Ratio', values: ca.map((v, i) => (v != null && cl[i] ? v / cl[i] : null)) },
    { label: 'LT Debt / Equity', values: ltd.map((v, i) => (v != null && eq[i] ? v / eq[i] : null)) },
  ];
}

// Trailing twelve months from the quarterly statements: flows are the last four quarters added up, balance-sheet rows are the latest quarter.
function ttmOf(q, back = 0) {
  const n = q.periods.length - back; if (n < 4) return null;
  const out = {};
  for (const key of ['IS', 'BS', 'CF']) for (const r of q[key]) {
    const kind = [...ROWS.IS, ...ROWS.BS, ...ROWS.CF].find(x => x[0] === r.label);
    const v = r.values;
    if (key === 'BS' || (kind && kind[3] === 'shares')) out[r.label] = v[n - 1];
    else { const four = v.slice(n - 4, n); out[r.label] = four.every(x => x != null) ? four.reduce((a, b) => a + b, 0) : null; }
  }
  return { end: q.periods[n - 1], values: out };
}

async function splitsFor(symbol) {
  try { return (await corporateActions(normTicker(symbol))).splits; } catch (e) { return []; }
}

async function financials(symbol, periodic = 'A') {
  const [f, splits] = await Promise.all([facts(symbol), splitsFor(symbol)]);
  const st = buildStatements(f, periodic === 'Q' ? 'Q' : 'A', splits);
  st.splits = st.splitAdjusted ? splits : [];
  if (periodic === 'Q') { if (!st.periods.length) throw new Error(`${st.entity} files annual reports only with the SEC, so there are no quarterly figures. Use FA A.`); return st; }
  // add a TTM column when quarters newer than the last fiscal year exist
  let q = null; try { q = buildStatements(f, 'Q', splits); } catch (e) { /* annual only */ }
  const t = q && ttmOf(q), prior = q && ttmOf(q, 4);
  if (t && st.periods.length && t.end > st.periods[st.periods.length - 1]) {
    st.periods.push(t.end); st.ttm = true;
    for (const key of ['IS', 'BS', 'CF']) for (const r of st[key]) r.values.push(t.values[r.label] ?? null);
    const one = v => ({ IS: st.IS.map(r => ({ label: r.label, values: [v[r.label] ?? null] })), BS: st.BS.map(r => ({ label: r.label, values: [v[r.label] ?? null] })), CF: st.CF.map(r => ({ label: r.label, values: [v[r.label] ?? null] })) });
    const now = one(t.values); const rr = ratioRows(now.IS, now.BS, now.CF, 1, 1);
    const g = (label) => { const a = t.values[label], b = prior && prior.values[label]; return a != null && b ? (a / Math.abs(b) - Math.sign(b)) * 100 : null; };
    st.RATIOS.forEach((r, i) => r.values.push(r.label === 'Revenue Growth YoY %' ? g('Revenue') : r.label === 'EPS Growth YoY %' ? g('EPS Diluted') : rr[i].values[0]));
  }
  return st;
}

// headline numbers for the description page
async function keyStats(symbol) {
  const [f, splits] = await Promise.all([facts(symbol), splitsFor(symbol)]);
  const a = buildStatements(f, 'A', splits);
  let q = buildStatements(f, 'Q', splits);
  if (!q.periods.length) q = a; // annual-only filers (most foreign ones): fall back to the last fiscal year
  const annualOnly = q === a;
  const lastN = (t, label, n) => { const v = t.find(r => r.label === label).values.filter(x => x != null); return v.slice(-n); };
  const sum4 = label => { if (annualOnly) return null; const v = q.IS.concat(q.CF).find(r => r.label === label).values; const tail = v.slice(-4); return tail.length === 4 && tail.every(x => x != null) ? tail.reduce((x, y) => x + y, 0) : null; };
  const lastA = (t, label) => { const v = lastN(t, label, 1); return v.length ? v[0] : null; };
  const dei = (f.facts && f.facts.dei) || {};
  let shares = null;
  const so = dei.EntityCommonStockSharesOutstanding && dei.EntityCommonStockSharesOutstanding.units && dei.EntityCommonStockSharesOutstanding.units.shares;
  const dil = lastA(q.IS, 'Diluted Shares') ?? lastA(a.IS, 'Diluted Shares');
  if (so && so.length) {
    // some filers report one fact per share class with the same end date: add them up
    const lastEnd = so.reduce((m, e) => (e.end > m ? e.end : m), '');
    const lastFiled = so.filter(e => e.end === lastEnd).reduce((m, e) => (e.filed > m ? e.filed : m), '');
    shares = so.filter(e => e.end === lastEnd && e.filed === lastFiled).reduce((s, e) => s + e.val, 0) * (a.basis === 'IFRS' ? 1 : splitFactor(splits, lastFiled));
  }
  // weighted diluted count is the safer figure when the cover-page number looks off (multi-class filers)
  if (dil && (!shares || shares < dil * 0.6 || shares > dil * 1.6)) shares = dil;
  return {
    currency: a.currency, basis: a.basis, annualOnly, splitAdjusted: a.splitAdjusted || q.splitAdjusted,
    fiscalPeriod: a.periods[a.periods.length - 1], lastQuarter: q.periods[q.periods.length - 1], shares,
    revenueTTM: sum4('Revenue') ?? lastA(a.IS, 'Revenue'), netIncomeTTM: sum4('Net Income') ?? lastA(a.IS, 'Net Income'),
    epsTTM: sum4('EPS Diluted') ?? lastA(a.IS, 'EPS Diluted'), fcfTTM: sum4('Free Cash Flow') ?? lastA(a.CF, 'Free Cash Flow'),
    opIncomeTTM: sum4('Operating Income') ?? lastA(a.IS, 'Operating Income'),
    equity: lastA(q.BS, 'Shareholders Equity') ?? lastA(a.BS, 'Shareholders Equity'), cash: lastA(q.BS, 'Cash & Equivalents'), stInv: lastA(q.BS, 'Short-Term Investments'),
    debt: lastA(q.BS, 'Long-Term Debt') ?? lastA(a.BS, 'Long-Term Debt'), assets: lastA(q.BS, 'Total Assets'),
    grossMargin: lastA(a.RATIOS, 'Gross Margin %'), opMargin: lastA(a.RATIOS, 'Operating Margin %'), netMargin: lastA(a.RATIOS, 'Net Margin %'), roe: lastA(a.RATIOS, 'Return on Equity %'),
    revGrowth: lastA(a.RATIOS, 'Revenue Growth YoY %'), epsGrowth: lastA(a.RATIOS, 'EPS Growth YoY %'),
    annual: { periods: a.periods.slice(-6), revenue: a.IS[0].values.slice(-6), netIncome: a.IS.find(r => r.label === 'Net Income').values.slice(-6), eps: a.IS.find(r => r.label === 'EPS Diluted').values.slice(-6) },
  };
}

// ---------- release calendar (FRED API, needs the user's free key) ----------
const MAJOR = [[/employment situation/i, 'Jobs report (payrolls, unemployment)'], [/consumer price index/i, 'CPI inflation'], [/producer price index/i, 'PPI inflation'], [/gross domestic product/i, 'GDP'], [/personal income and outlays/i, 'PCE inflation, income, spending'],
  [/advance monthly sales for retail/i, 'Retail sales'], [/job openings and labor turnover/i, 'JOLTS job openings'], [/g\.17|industrial production and capacity/i, 'Industrial production'], [/new residential construction/i, 'Housing starts'], [/new residential sales/i, 'New home sales'],
  [/surveys of consumers/i, 'Consumer sentiment'], [/unemployment insurance weekly claims/i, 'Jobless claims'], [/employment cost index/i, 'Employment cost index'], [/international trade in goods and services/i, 'Trade balance'], [/durable goods|manufacturers.{0,3} shipments, inventories/i, 'Durable goods / factory orders'],
  [/h\.15|selected interest rates/i, 'Interest rates (H.15)'], [/existing home sales/i, 'Existing home sales'], [/construction spending/i, 'Construction spending'], [/productivity and costs/i, 'Productivity'], [/summary of economic projections/i, 'Fed projections']];
async function econCalendar(days = 14) {
  const key = keyOf('fred');
  if (!key) { const e = new Error('The release calendar needs a free FRED API key. Get one at fred.stlouisfed.org (My Account, API Keys), then run SET KEY FRED <key>.'); e.code = 'NOKEY'; throw e; }
  const iso = t => new Date(t).toISOString().slice(0, 10); const from = iso(Date.now()), to = iso(Date.now() + Math.max(1, Math.min(60, days)) * DAY);
  const j = await cached(`fredcal:${from}:${to}`, 30 * 60000, () => fredLimit(async () => {
    try { return await http(`https://api.stlouisfed.org/fred/releases/dates?api_key=${encodeURIComponent(key)}&file_type=json&realtime_start=${from}&realtime_end=${to}&include_release_dates_with_no_data=true&sort_order=asc&limit=1000`, { type: 'json' }); }
    catch (e) { if (e.status === 400 || e.status === 403) throw new Error('FRED does not accept this API key. Check it and run SET KEY FRED <key> again.'); throw e; }
  }));
  const seen = new Set(); const items = [];
  for (const r of j.release_dates || []) {
    if (r.date < from || r.date > to) continue; const k = r.release_id + '|' + r.date; if (seen.has(k)) continue; seen.add(k);
    const m = MAJOR.find(x => x[0].test(r.release_name));
    items.push({ date: r.date, id: r.release_id, name: r.release_name, major: !!m, what: m ? m[1] : '' });
  }
  return { from, to, items };
}

// ---------- world economies (World Bank open data, no key; yearly figures) ----------
const WB_COUNTRIES = ['USA', 'CHN', 'JPN', 'DEU', 'IND', 'GBR', 'FRA', 'ITA', 'BRA', 'CAN', 'KOR', 'AUS', 'MEX', 'ESP', 'IDN', 'NLD', 'SAU', 'TUR', 'CHE', 'POL', 'ARG', 'ZAF', 'EMU', 'WLD'];
const WB_IND = [['gdp', 'NY.GDP.MKTP.CD', 'GDP, USD'], ['growth', 'NY.GDP.MKTP.KD.ZG', 'Real GDP growth %'], ['cpi', 'FP.CPI.TOTL.ZG', 'Inflation %'], ['unemp', 'SL.UEM.TOTL.ZS', 'Unemployment %'], ['ca', 'BN.CAB.XOKA.GD.ZS', 'Current account % GDP'], ['pop', 'SP.POP.TOTL', 'Population']];
const wbLimit = limiter(1);
async function wb(countries, ind, extra) {
  // the World Bank stalls when asked several things at once, so one request at a time, and one more try if it hangs
  const url = `https://api.worldbank.org/v2/country/${countries}/indicator/${ind}?format=json&per_page=2000&${extra}`;
  const j = await wbLimit(() => http(url, { type: 'json', timeout: 15000 }).catch(() => http(url, { type: 'json', timeout: 30000 })));
  if (!Array.isArray(j) || !Array.isArray(j[1])) throw new Error('The World Bank returned no data for ' + ind);
  return j[1].filter(x => x.value != null).map(x => ({ iso: x.countryiso3code, country: x.country.value, year: +x.date, value: x.value }));
}
async function worldEco(iso) {
  if (iso) {
    iso = String(iso).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
    return diskCached(`wb-${iso}.json`, 12 * 3600000, async () => {
      const yr = new Date().getUTCFullYear();
      const series = await Promise.all(WB_IND.map(async ([k, id, label]) => ({ key: k, label, points: (await wb(iso, id, `date=${yr - 30}:${yr}`).catch(() => [])).sort((a, b) => a.year - b.year) })));
      const name = (series.find(x => x.points.length) || { points: [{}] }).points[0].country;
      if (!name) throw new Error(`The World Bank has no country or region with the code ${iso}. Use three-letter codes such as USA, DEU, JPN, CHN.`);
      return { iso, name, series: series.map(x => ({ key: x.key, label: x.label, points: x.points.map(p => [p.year, p.value]) })) };
    });
  }
  return diskCached('wb-board.json', 12 * 3600000, async () => {
    const by = {};
    await Promise.all(WB_IND.map(async ([k, id]) => { for (const x of await wb(WB_COUNTRIES.join(';'), id, 'mrnev=2')) { const c = (by[x.iso] = by[x.iso] || { iso: x.iso, name: x.country }); if (!c[k] || x.year > c[k].year) { if (c[k]) c[k + 'Prev'] = c[k].value; c[k] = { year: x.year, value: x.value }; } else if (c[k + 'Prev'] == null) c[k + 'Prev'] = x.value; } }));
    return { rows: WB_COUNTRIES.map(i => by[i]).filter(Boolean), indicators: WB_IND.map(([k, , label]) => [k, label]) };
  });
}

// ---------- portfolio ----------
// settings.portfolio = [{ symbol, qty, cost }]  (cost = average price paid per share, in the security's currency)
async function fxToUsd(currencies) {
  const need = [...new Set(currencies.filter(c => c && c !== 'USD'))]; const out = { USD: 1 };
  const qs = await quotes(need.map(c => (c === 'GBp' ? 'GBPUSD=X' : c + 'USD=X')));
  need.forEach((c, i) => { const q = qs[i]; out[c] = q && !q.error && q.price ? (c === 'GBp' ? q.price / 100 : q.price) : null; });
  return out;
}
function portfolioEdit(action, symbol, qty, cost) {
  const list = (settings.portfolio || []).map(p => Object.assign({}, p));
  symbol = String(symbol || '').toUpperCase(); if (!symbol) throw new Error('Name a security. Example: PORT + AAPL 100 185.50');
  const i = list.findIndex(p => p.symbol === symbol);
  if (action === 'remove') { if (i < 0) throw new Error(symbol + ' is not in the portfolio'); list.splice(i, 1); }
  else {
    if (!Number.isFinite(qty) || qty === 0) throw new Error('Give a number of shares. Example: PORT + AAPL 100 185.50');
    if (qty > 0 && !(cost > 0)) throw new Error('Give the price paid per share. Example: PORT + AAPL 100 185.50');
    if (i < 0) { if (qty < 0) throw new Error(symbol + ' is not in the portfolio, so there is nothing to sell'); list.push({ symbol, qty, cost }); }
    else {
      const p = list[i]; const total = p.qty + qty;
      if (total < -1e-9) throw new Error(`The portfolio holds only ${p.qty} ${symbol}`);
      if (Math.abs(total) < 1e-9) list.splice(i, 1);
      else { if (qty > 0) p.cost = (p.qty * p.cost + qty * cost) / total; p.qty = total; } // a sale leaves the average cost as it was
    }
  }
  settings.portfolio = list; saveSettings(); return list;
}
async function portfolio() {
  const list = settings.portfolio || [];
  const qs = await quotes(list.map(p => p.symbol));
  const fx = await fxToUsd(qs.map(q => q && q.currency));
  const rows = list.map((p, i) => {
    const q = qs[i] || {}; const rate = q.currency ? fx[q.currency] : null; const ok = !q.error && q.price != null;
    const value = ok ? p.qty * q.price : null, basis = p.qty * p.cost;
    return { symbol: p.symbol, name: q.name || '', currency: q.currency || '', qty: p.qty, cost: p.cost, price: ok ? q.price : null, changePct: ok ? q.changePct : null, error: q.error || null,
      value, basis, dayPnl: ok && q.change != null ? p.qty * q.change : null, pnl: ok ? value - basis : null, pnlPct: ok && basis ? (value / basis - 1) * 100 : null,
      valueUsd: ok && rate ? value * rate : null, basisUsd: rate ? basis * rate : null, dayPnlUsd: ok && rate && q.change != null ? p.qty * q.change * rate : null };
  });
  const sum = k => rows.reduce((a, r) => a + (r[k] || 0), 0);
  const value = sum('valueUsd'), basis = rows.filter(r => r.valueUsd != null).reduce((a, r) => a + (r.basisUsd || 0), 0), day = sum('dayPnlUsd');
  rows.forEach(r => { r.weight = r.valueUsd != null && value ? (r.valueUsd / value) * 100 : null; });
  return { rows, total: { value, basis, pnl: value - basis, pnlPct: basis ? (value / basis - 1) * 100 : null, dayPnl: day, dayPct: value - day ? (day / (value - day)) * 100 : null }, mixed: rows.some(r => r.currency && r.currency !== 'USD') };
}

// ---------- alerts ----------
// settings.alerts = [{ id, symbol, kind: 'above'|'below'|'move'|'filing', level, created, hit: {t, price, text} | null, seen }]
function alertAdd(symbol, kind, level) {
  symbol = String(symbol || '').toUpperCase();
  if (!symbol || !['above', 'below', 'move', 'filing'].includes(kind)) throw new Error('Examples: ALRT AAPL > 400 · ALRT AAPL < 300 · ALRT AAPL MOVE 5 · ALRT AAPL FILING');
  if (kind !== 'filing' && !(level > 0)) throw new Error('Give a positive number. Example: ALRT AAPL > 400');
  const list = settings.alerts || []; const id = list.reduce((m, a) => Math.max(m, a.id), 0) + 1;
  list.push({ id, symbol, kind, level: kind === 'filing' ? null : level, created: Date.now(), hit: null, seen: null });
  settings.alerts = list; saveSettings(); return list;
}
function alertRemove(id) {
  const list = settings.alerts || [];
  settings.alerts = id === 'ALL' ? [] : id === 'HIT' ? list.filter(a => !a.hit || a.kind === 'filing') : list.filter(a => a.id !== +id);
  if (settings.alerts.length === list.length && id !== 'ALL' && id !== 'HIT') throw new Error('No alert number ' + id);
  saveSettings(); return settings.alerts;
}
// Looks at every live alert once. Returns the list with current prices, plus the alerts that fired on this pass.
async function alertsCheck() {
  const list = settings.alerts || []; const fired = []; let dirty = false;
  const priceSyms = [...new Set(list.filter(a => a.kind !== 'filing').map(a => a.symbol))];
  const qs = await quotes(priceSyms); const by = Object.fromEntries(priceSyms.map((s, i) => [s, qs[i]]));
  const view = [];
  for (const a of list) {
    const row = Object.assign({}, a);
    if (a.kind === 'filing') {
      try {
        const f = (await filings(a.symbol)).filings[0];
        if (f) {
          row.latest = `${f.form} filed ${f.date}`;
          const key = f.url;
          if (a.seen == null) { a.seen = key; dirty = true; }
          else if (a.seen !== key) { a.seen = key; a.hit = { t: Date.now(), text: `${a.symbol} filed a ${f.form} on ${f.date}`, url: f.url }; dirty = true; fired.push(Object.assign({}, a)); row.hit = a.hit; }
        }
      } catch (e) { row.error = e.message; }
    } else {
      const q = by[a.symbol];
      if (!q || q.error || q.price == null) row.error = (q && q.error) || 'no price';
      else {
        row.price = q.price; row.changePct = q.changePct;
        row.gapPct = a.kind === 'move' ? null : (a.level / q.price - 1) * 100;
        const on = a.kind === 'above' ? q.price >= a.level : a.kind === 'below' ? q.price <= a.level : Math.abs(q.changePct || 0) >= a.level;
        // a move alert fires once per trading day; price levels fire once and then wait to be cleared
        const day = new Date(q.time || Date.now()).toISOString().slice(0, 10);
        if (on && (!a.hit || (a.kind === 'move' && a.hit.day !== day))) {
          a.hit = { t: Date.now(), day, price: q.price, text: a.kind === 'move' ? `${a.symbol} moved ${q.changePct.toFixed(1)}% today (alert at ${a.level}%)` : `${a.symbol} is ${a.kind} ${a.level} at ${q.price}` };
          dirty = true; fired.push(Object.assign({}, a)); row.hit = a.hit;
        }
      }
    }
    view.push(row);
  }
  if (dirty) saveSettings();
  return { alerts: view, fired };
}

// ---------- screener and peers (SEC XBRL frames: one figure for every filer in one request) ----------
async function frame(tag, unit, period) {
  return diskCached(`frame-${tag}-${period}.json`, 24 * 3600000, () => secLimit(async () => {
    try {
      const j = await http(`https://data.sec.gov/api/xbrl/frames/us-gaap/${tag}/${unit}/${period}.json`, { ua: secUa(), type: 'json', timeout: 40000 });
      return (j.data || []).map(x => [x.cik, x.val, x.end]);
    } catch (e) { if (e.status === 404) return []; throw e; }
  }));
}
const FLOWS = { rev1: 'RevenueFromContractWithCustomerExcludingAssessedTax', rev2: 'Revenues', ni: 'NetIncomeLoss', ni2: 'ProfitLoss', op: 'OperatingIncomeLoss', gp: 'GrossProfit', cfo: 'NetCashProvidedByUsedInOperatingActivities', capex: 'PaymentsToAcquirePropertyPlantAndEquipment', eps: 'EarningsPerShareDiluted' };
const INSTANTS = { assets: 'Assets', eq: 'StockholdersEquity', debt: 'LongTermDebtNoncurrent' };

async function buildUniverse() {
  await loadFullTickerList();
  const byCik = new Map(); // cik -> best ticker
  for (const [t, v] of Object.entries(cikMap)) { const cur = byCik.get(v.cik); const rank = v.rank ?? 1e9; if (!cur || rank < cur.rank || (rank === cur.rank && t.length < cur.t.length)) byCik.set(v.cik, { t, n: v.name, rank }); }
  const now = new Date(); const y = now.getUTCFullYear(); const years = [y, y - 1, y - 2];
  const quarters = []; { let qy = y, q = Math.floor(now.getUTCMonth() / 3); for (let i = 0; i < 5; i++) { if (q === 0) { q = 4; qy--; } quarters.push(`CY${qy}Q${q}I`); q--; } } // the five latest finished quarters, newest first
  const flow = {}, inst = {};
  await Promise.all([
    ...Object.entries(FLOWS).flatMap(([k, tag]) => years.map(async yr => { (flow[k] = flow[k] || {})[yr] = new Map((await frame(tag, k === 'eps' ? 'USD-per-shares' : 'USD', 'CY' + yr)).map(x => [x[0], x])); })),
    ...Object.entries(INSTANTS).flatMap(([k, tag]) => quarters.map(async (p, i) => { (inst[k] = inst[k] || [])[i] = new Map((await frame(tag, 'USD', p)).map(x => [x[0], x])); })),
  ]);
  const rows = [];
  for (const [cik, id] of byCik) {
    const has = yr => flow.ni[yr].has(cik) || flow.ni2[yr].has(cik) || flow.rev1[yr].has(cik) || flow.rev2[yr].has(cik);
    const Y = has(years[0]) ? years[0] : has(years[1]) ? years[1] : null; if (!Y) continue;
    const f = (k, yr) => { const x = flow[k][yr] && flow[k][yr].get(cik); return x ? x[1] : null; };
    const rev = yr => { const a = f('rev1', yr), b = f('rev2', yr); return a == null ? b : b == null ? a : Math.max(a, b); };
    const latest = k => { for (const m of inst[k]) { const x = m && m.get(cik); if (x) return x[1]; } return null; };
    const end = (flow.ni[Y].get(cik) || flow.ni2[Y].get(cik) || flow.rev1[Y].get(cik) || flow.rev2[Y].get(cik))[2];
    rows.push({ cik, t: id.t, n: id.n, rank: id.rank, fy: end, rev: rev(Y), revP: rev(Y - 1), ni: f('ni', Y) ?? f('ni2', Y), niP: f('ni', Y - 1) ?? f('ni2', Y - 1), op: f('op', Y), gp: f('gp', Y), cfo: f('cfo', Y), capex: f('capex', Y), eps: f('eps', Y), assets: latest('assets'), eq: latest('eq'), debt: latest('debt') });
  }
  if (rows.length < 50) throw new Error('The SEC screening data could not be loaded. If company lookups also fail, run SET EMAIL <address> once.');
  return { built: Date.now(), rows };
}
let uniMem = null;
async function universe() {
  if (uniMem && Date.now() - uniMem.t < 6 * 3600000) return uniMem.v;
  const v = await diskCached('universe.json', 24 * 3600000, buildUniverse);
  uniMem = { t: Date.now(), v }; return v;
}
const pctOf = (a, b) => (a != null && b ? (a / b) * 100 : null);
const grow = (a, b) => (a != null && b ? (a / Math.abs(b) - Math.sign(b)) * 100 : null);
function metrics(r) {
  const fcf = r.cfo != null ? r.cfo - (r.capex || 0) : null;
  return {
    cik: r.cik, symbol: r.t, name: r.n, rank: r.rank, fy: r.fy, REV: r.rev, NI: r.ni, EPS: r.eps, FCF: fcf, EQ: r.eq,
    REVG: grow(r.rev, r.revP), NIG: grow(r.ni, r.niP), GM: pctOf(r.gp, r.rev), OPM: pctOf(r.op, r.rev), NM: pctOf(r.ni, r.rev), FCFM: pctOf(fcf, r.rev),
    ROE: r.eq > 0 ? pctOf(r.ni, r.eq) : null, ROA: pctOf(r.ni, r.assets), DE: r.debt != null && r.eq > 0 ? r.debt / r.eq : null,
  };
}
// price-based figures need a quote per company, so they are only worked out for a short list
async function addPrices(list) {
  // one request per company: two years of weekly bars carry the last price and any recent split
  const qs = await Promise.all(list.map(m => rawChart(m.symbol, '2y', '1wk', true).catch(() => null)));
  list.forEach((m, i) => {
    const res = qs[i]; const price = res && res.meta && res.meta.regularMarketPrice; if (price == null) return;
    const q = { price };
    m.price = price; m.currency = res.meta.currency;
    // EPS in the filing is per pre-split share if a split came after the fiscal year was reported (about two months after its end)
    const cut = Date.parse(m.fy) + 60 * DAY; let k = 1;
    for (const sp of Object.values((res.events && res.events.splits) || {})) if (sp.date * 1000 > cut && sp.numerator > 0 && sp.denominator > 0) k *= sp.numerator / sp.denominator;
    if (k !== 1 && m.EPS != null) { m.EPS = m.EPS / k; m.splitAdj = true; }
    const shares = m.NI && m.EPS && m.NI / m.EPS > 0 ? m.NI / m.EPS : null; // diluted share count implied by the filing
    m.MCAP = shares ? shares * q.price : null;
    m.PE = m.EPS > 0 ? q.price / m.EPS : null; m.PS = m.MCAP && m.REV > 0 ? m.MCAP / m.REV : null; m.PB = m.MCAP && m.EQ > 0 ? m.MCAP / m.EQ : null;
    m.FCFY = m.MCAP && m.FCF != null ? (m.FCF / m.MCAP) * 100 : null;
  });
  return list;
}
const SCREEN_FIELDS = ['REV', 'NI', 'EPS', 'FCF', 'REVG', 'NIG', 'GM', 'OPM', 'NM', 'FCFM', 'ROE', 'ROA', 'DE'];
const PRICE_FIELDS = ['MCAP', 'PE', 'PS', 'PB', 'FCFY'];
const SHOW = 60, PRICE_POOL = 200;
async function screen(spec = {}) {
  const filters = (spec.filters || []).filter(f => Array.isArray(f) && [...SCREEN_FIELDS, ...PRICE_FIELDS].includes(f[0]) && ['>', '<', '>=', '<='].includes(f[1]) && Number.isFinite(f[2]));
  const u = await universe();
  let list = u.rows.map(metrics);
  if (spec.sic) { const members = new Set(await sicMembers(spec.sic)); list = list.filter(m => members.has(m.cik)); }
  const test = (m, [f, op, v]) => { const x = m[f]; if (x == null) return false; return op === '>' ? x > v : op === '<' ? x < v : op === '>=' ? x >= v : x <= v; };
  const fund = filters.filter(f => SCREEN_FIELDS.includes(f[0])), priced = filters.filter(f => PRICE_FIELDS.includes(f[0]));
  list = list.filter(m => fund.every(f => test(m, f)));
  const sortKey = [...SCREEN_FIELDS, ...PRICE_FIELDS].includes(spec.sort) ? spec.sort : null; const dir = spec.asc ? 1 : -1;
  const order = arr => (sortKey ? arr.sort((a, b) => (a[sortKey] == null) - (b[sortKey] == null) || dir * (a[sortKey] - b[sortKey])) : arr.sort((a, b) => a.rank - b.rank));
  const fundMatches = list.length; let checked = null;
  const needPrices = priced.length || PRICE_FIELDS.includes(sortKey);
  if (needPrices) {
    // price filters: take the largest matches, quote them, then filter
    list = list.sort((a, b) => a.rank - b.rank).slice(0, PRICE_POOL); checked = list.length;
    await addPrices(list); list = order(list.filter(m => priced.every(f => test(m, f))));
  } else list = order(list);
  const total = list.length; list = list.slice(0, SHOW);
  if (!needPrices) await addPrices(list);
  return { rows: list, total, fundMatches, checked, universe: u.rows.length, built: u.built, filters, sort: sortKey, asc: !!spec.asc, sic: spec.sic || null };
}

// every filer the SEC lists under one industry (SIC) code
async function sicMembers(sic) {
  sic = String(sic).replace(/\D/g, ''); if (!sic) throw new Error('An industry (SIC) code is a number, for example 3674 for semiconductors');
  return diskCached(`sic-${sic}.json`, 7 * 24 * 3600000, async () => {
    const out = [];
    for (let start = 0; start < 3000; start += 100) {
      const xml = await secLimit(() => http(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&SIC=${sic}&type=10-K&dateb=&owner=include&count=100&start=${start}&output=atom`, { ua: secUa(), timeout: 30000 }));
      const found = [...xml.matchAll(/<cik>(\d+)<\/cik>/g)].map(m => +m[1]);
      out.push(...found); if (found.length < 100) break;
    }
    return out;
  });
}
async function peers(symbol) {
  const cik = +(await cikFor(symbol));
  const prof = await profile(symbol);
  if (!prof.sic) throw new Error(`${prof.name} has no industry code at the SEC, so peers cannot be found`);
  const [u, members] = await Promise.all([universe(), sicMembers(prof.sic)]);
  const set = new Set(members);
  const all = u.rows.filter(r => set.has(r.cik) || r.cik === cik).map(metrics).sort((a, b) => a.rank - b.rank);
  const me = all.find(m => m.cik === cik);
  let list = all.slice(0, 15); if (me && !list.includes(me)) list = [...list.slice(0, 14), me];
  await addPrices(list);
  const median = k => { const v = list.map(m => m[k]).filter(x => x != null && Number.isFinite(x)).sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };
  const med = {}; for (const k of ['MCAP', 'PE', 'PS', 'PB', 'FCFY', 'REVG', 'NIG', 'GM', 'OPM', 'NM', 'ROE', 'DE']) med[k] = median(k);
  return { symbol: me ? me.symbol : normTicker(symbol), cik, name: prof.name, sic: prof.sic, industry: prof.industry, inIndustry: all.length, rows: list, median: med, covered: !!me };
}

// name search over whatever filer list we have
async function search(text) {
  const q = String(text).toUpperCase().trim(); if (!q) return [];
  if (Object.keys(cikMap).length < 1000) await loadFullTickerList();
  const out = [];
  for (const [t, v] of Object.entries(cikMap)) {
    const name = (v.name || '').toUpperCase();
    const score = t === q ? 0 : t.startsWith(q) ? 1 : name.startsWith(q) ? 2 : name.includes(q) ? 3 : -1;
    if (score >= 0) out.push({ symbol: t, name: v.name, score });
  }
  return out.sort((a, b) => a.score - b.score || a.symbol.length - b.symbol.length).slice(0, 40);
}

module.exports = {
  init, getSettings, setSetting, RANGES: Object.keys(RANGES),
  chart, quote, quotes, spark, performance, dividends, fred, yieldCurve, eco, news, profile, filings, financials, keyStats, search, screen, peers, portfolio, portfolioEdit, alertAdd, alertRemove, alertsCheck, setKey, keysInfo, econCalendar, worldEco,
  _internal: { buildStatements, parseRss, transform, cikMap, splitFactor, ttmOf },
};
