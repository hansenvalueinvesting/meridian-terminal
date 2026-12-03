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

// ---------- ownership: insiders (Form 4), 5% holders (Schedule 13D/13G), fund portfolios (13F) ----------
const FOREVER = 3650 * 86400000; // a filed document never changes, so its parsed form is kept
const unx = t => String(t == null ? '' : t).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").trim();
const num = t => (t === '' || t == null || !Number.isFinite(+t) ? null : +t);
const xTag = (xml, tag) => { const m = new RegExp(`<(?:\\w+:)?${tag}>([^<]*)<`, 'i').exec(xml); return m ? unx(m[1]) : ''; };
const xVal = (xml, tag) => { const m = new RegExp(`<${tag}>\\s*<value>([^<]*)<`, 'i').exec(xml); return m ? unx(m[1]) : ''; };
const xBlocks = (xml, tag) => [...xml.matchAll(new RegExp(`<(?:\\w+:)?${tag}>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'gi'))].map(m => m[1]);
const archive = (cik, acc, doc) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${acc.replace(/-/g, '')}/${doc.replace(/^xsl[^/]+\//, '')}`;
const secText = (url, timeout = 30000) => secLimit(() => http(url, { ua: secUa(), timeout }));
async function subsByCik(cik) {
  return cached('sub:' + (+cik), 10 * 60000, () => secLimit(() => http(`https://data.sec.gov/submissions/CIK${pad(+cik)}.json`, { ua: secUa(), type: 'json' })));
}
const recentOf = (sub, test, max) => { const r = sub.filings.recent; const out = []; for (let i = 0; i < r.form.length && out.length < max; i++) if (test(r.form[i])) out.push({ form: r.form[i], acc: r.accessionNumber[i], doc: r.primaryDocument[i], filed: r.filingDate[i], period: r.reportDate[i] }); return out; };

const F4_CODES = { P: 'Buy', S: 'Sell', A: 'Award', M: 'Option exercise', F: 'Tax withholding', G: 'Gift', D: 'Returned to company', C: 'Conversion', X: 'Option exercise', J: 'Other', I: 'Discretionary', W: 'Inheritance', U: 'Tender', L: 'Small acquisition', E: 'Expired', H: 'Expired', Z: 'Trust' };
async function insiders(symbol) {
  const cik = +(await cikFor(symbol)); const sub = await submissions(symbol);
  const list = recentOf(sub, f => f === '4', 40);
  const parsed = await Promise.all(list.map(f => diskCached(`f4-${f.acc}.json`, FOREVER, async () => {
    const xml = await secText(archive(cik, f.acc, f.doc));
    if (+xTag(xml, 'issuerCik') !== cik) return { skip: true }; // the company's own Form 4s about other issuers
    const rel = xBlocks(xml, 'reportingOwnerRelationship')[0] || '';
    const flag = t => /^(1|true)$/i.test(xTag(rel, t));
    const names = xBlocks(xml, 'reportingOwner').map(b => xTag(b, 'rptOwnerName')).filter(Boolean);
    const role = [flag('isOfficer') ? xTag(rel, 'officerTitle') || 'Officer' : '', flag('isDirector') ? 'Director' : '', flag('isTenPercentOwner') ? '10% owner' : ''].filter(Boolean).join(', ');
    const tx = xBlocks(xml, 'nonDerivativeTransaction').map(b => ({
      date: xVal(b, 'transactionDate'), code: xTag(xBlocks(b, 'transactionCoding')[0] || '', 'transactionCode'), security: xVal(b, 'securityTitle'),
      shares: +xVal(b, 'transactionShares') || 0, price: +xVal(b, 'transactionPricePerShare') || 0, ad: xVal(b, 'transactionAcquiredDisposedCode'), after: +xVal(b, 'sharesOwnedFollowingTransaction') || null,
    }));
    return { owner: names[0] || '', others: names.length - 1, role, planned: /^(1|true)$/i.test(xTag(xml, 'aff10b5One')), derivative: xBlocks(xml, 'derivativeTransaction').length, tx };
  }).then(p => Object.assign({ filed: f.filed, url: archive(cik, f.acc, f.doc.replace(/^(xsl[^/]+\/)?/, '')) , page: `https://www.sec.gov/Archives/edgar/data/${cik}/${f.acc.replace(/-/g, '')}/${f.doc}` }, p)).catch(e => ({ error: e.message, filed: f.filed }))));
  const rows = [];
  for (const p of parsed) { if (p.skip || p.error) continue; for (const t of p.tx) rows.push({ date: t.date || p.filed, filed: p.filed, owner: p.owner + (p.others > 0 ? ` +${p.others}` : ''), role: p.role, code: t.code, what: F4_CODES[t.code] || t.code, shares: t.shares, price: t.price, value: t.shares * t.price, ad: t.ad, after: t.after, planned: p.planned, url: p.page }); }
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const sum = code => { const v = rows.filter(r => r.code === code); return { count: v.length, shares: v.reduce((a, r) => a + r.shares, 0), value: v.reduce((a, r) => a + r.value, 0), people: new Set(v.map(r => r.owner)).size }; };
  const failed = parsed.filter(p => p.error).length;
  if (failed && failed === parsed.length) throw new Error(parsed[0].error);
  return { name: sub.name, filings: list.length, from: rows.length ? rows[rows.length - 1].date : null, to: rows.length ? rows[0].date : null, buys: sum('P'), sells: sum('S'), rows, failed };
}

async function holders(symbol) {
  const cik = +(await cikFor(symbol)); const sub = await submissions(symbol);
  const list = recentOf(sub, f => /^SCHEDULE 13[DG]/.test(f), 60);
  const older = recentOf(sub, f => /^SC 13[DG]/.test(f), 200).length;
  const parsed = await Promise.all(list.map(f => diskCached(`s13-${f.acc}.json`, FOREVER, async () => {
    const xml = await secText(archive(cik, f.acc, f.doc));
    if (+xTag(xml, 'issuerCik') !== cik) return { skip: true }; // filings the company made as a holder of something else
    const people = [...xBlocks(xml, 'coverPageHeaderReportingPersonDetails'), ...xBlocks(xml, 'reportingPersonInfo')].map(b => ({
      name: xTag(b, 'reportingPersonName'), shares: num(xTag(b, 'reportingPersonBeneficiallyOwnedAggregateNumberOfShares') || xTag(b, 'aggregateAmountOwned')),
      pct: num(xTag(b, 'classPercent') || xTag(b, 'percentOfClass')), type: xTag(b, 'typeOfReportingPerson'),
    })).filter(x => x.name);
    return { people, cls: xTag(xml, 'securitiesClassTitle'), event: xTag(xml, 'eventDateRequiresFilingThisStatement') || xTag(xml, 'dateOfEvent') };
  }).then(p => Object.assign({ form: f.form, filed: f.filed, url: `https://www.sec.gov/Archives/edgar/data/${cik}/${f.acc.replace(/-/g, '')}/${f.doc}` }, p)).catch(e => ({ error: e.message }))));
  const seen = new Set(); const rows = [];
  for (const p of parsed) { // newest first: keep each holder's latest statement
    if (p.skip || p.error || !p.people || !p.people.length) continue;
    const top = p.people.slice().sort((a, b) => (b.pct || 0) - (a.pct || 0))[0]; const key = top.name.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (seen.has(key)) continue; seen.add(key);
    rows.push({ holder: top.name, group: p.people.length - 1, shares: top.shares, pct: top.pct, form: p.form, activist: /13D/.test(p.form), filed: p.filed, event: p.event, cls: p.cls, url: p.url, gone: top.pct != null && top.pct < 5 });
  }
  rows.sort((a, b) => (b.pct || 0) - (a.pct || 0));
  return { name: sub.name, rows, looked: list.length, older };
}

// A 13F filer by ticker, CIK number or name
async function findManager(query) {
  const q = String(query || '').trim(); if (!q) throw new Error('Name a fund manager. Examples: FUND BERKSHIRE HATHAWAY · FUND SCION ASSET · FUND 1067983');
  if (/^\d{4,10}$/.test(q)) return { cik: +q };
  const xml = await secText(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&company=${encodeURIComponent(q)}&type=13F-HR&dateb=&owner=include&count=40&output=atom`);
  const single = /<conformed-name>([^<]*)</.exec(xml);
  if (single) return { cik: +xTag(xml, 'cik'), name: unx(single[1]) };
  const choices = xBlocks(xml, 'company-info').map(b => ({ cik: +xTag(b, 'cik'), name: xTag(b, 'name') })).filter(c => c.cik && c.name);
  if (!choices.length) { const t = cikMap[normTicker(q)]; if (t && !/\s/.test(q)) return { cik: +t.cik, name: t.name }; throw new Error(`No 13F filer has a name starting with "${q}". Try the start of its legal name, e.g. FUND BERKSHIRE HATHAWAY.`); }
  const exact = choices.filter(c => c.name.toUpperCase().replace(/[^A-Z0-9 ]/g, '').startsWith(q.toUpperCase()));
  return choices.length === 1 ? choices[0] : { choices: (exact.length ? exact : choices).slice(0, 40) };
}
async function load13F(cik, f) {
  return diskCached(`13f-${f.acc}.json`, FOREVER, async () => {
    const dir = `https://www.sec.gov/Archives/edgar/data/${cik}/${f.acc.replace(/-/g, '')}`;
    const idx = JSON.parse(await secText(dir + '/index.json'));
    const files = idx.directory.item.filter(x => /\.xml$/i.test(x.name) && !/primary_doc/i.test(x.name)).sort((a, b) => (+b.size || 0) - (+a.size || 0));
    if (!files.length) throw new Error('This 13F filing has no holdings table');
    if (+files[0].size > 60e6) throw new Error('This manager\'s holdings table is too large to load here (over 60 MB)');
    const xml = await secText(dir + '/' + files[0].name, 120000);
    const by = new Map();
    for (const b of xBlocks(xml, 'infoTable')) {
      const cusip = xTag(b, 'cusip').toUpperCase(), pc = xTag(b, 'putCall'); const key = cusip + '|' + pc;
      const cur = by.get(key) || { name: xTag(b, 'nameOfIssuer'), cls: xTag(b, 'titleOfClass'), cusip, pc, value: 0, shares: 0 };
      cur.value += +xTag(b, 'value') || 0; cur.shares += +xTag(b, 'sshPrnamt') || 0; by.set(key, cur);
    }
    return { period: f.period, filed: f.filed, holdings: [...by.values()] };
  });
}
async function fund(query) {
  const m = await findManager(query); if (m.choices) return { choices: m.choices };
  const sub = await subsByCik(m.cik);
  const list = recentOf(sub, f => f === '13F-HR', 2);
  if (!list.length) throw new Error(`${sub.name} has not filed a 13F holdings report`);
  const [now, prev] = await Promise.all([load13F(m.cik, list[0]), list[1] ? load13F(m.cik, list[1]).catch(() => null) : null]);
  const old = new Map((prev ? prev.holdings : []).map(h => [h.cusip + '|' + h.pc, h]));
  const total = now.holdings.reduce((a, h) => a + h.value, 0);
  const rows = now.holdings.map(h => { const o = old.get(h.cusip + '|' + h.pc); return Object.assign({}, h, { pct: total ? (h.value / total) * 100 : null, prevShares: o ? o.shares : null, chg: !prev ? null : !o ? 'NEW' : o.shares ? (h.shares / o.shares - 1) * 100 : null }); }).sort((a, b) => b.value - a.value);
  const held = new Set(now.holdings.map(h => h.cusip + '|' + h.pc));
  const exits = prev ? prev.holdings.filter(h => !held.has(h.cusip + '|' + h.pc)).sort((a, b) => b.value - a.value).slice(0, 30) : [];
  return { cik: m.cik, name: sub.name, period: now.period, filed: now.filed, prevPeriod: prev ? prev.period : null, total, count: rows.length, rows: rows.slice(0, 150), exits, top10: rows.slice(0, 10).reduce((a, r) => a + (r.pct || 0), 0) };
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

// ---------- annual report: what changed since last year's 10-K ----------
const K_ITEMS = [['1', 'Business'], ['1A', 'Risk Factors'], ['3', 'Legal Proceedings'], ['7', "Management's Discussion"], ['7A', 'Market Risk']];
function reportParas(html) {
  let t = html.replace(/<ix:header[\s\S]*?<\/ix:header>/gi, ' ').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|tr|li|h\d|table)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ').replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"').replace(/&mdash;|&ndash;/g, '-');
  t = unx(t).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-');
  return t.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l && !/^(\d+|table of contents|.{0,40}\|\s*\d{4} form 10-k\s*\|\s*\d+)$/i.test(l));
}
function reportSections(paras) {
  const heads = []; // every line that opens an item; the contents page lists them too, so the longest run wins
  paras.forEach((l, i) => { const m = /^item\s*(\d{1,2}[abc]?)\s*[.:\-]?\s*(.{0,170})$/i.exec(l); if (m) heads.push({ key: m[1].toUpperCase(), i }); });
  const out = {};
  heads.forEach((h, k) => { const end = k + 1 < heads.length ? heads[k + 1].i : paras.length; const body = paras.slice(h.i + 1, end); const len = body.reduce((n, l) => n + l.length, 0); if (!out[h.key] || len > out[h.key].len) out[h.key] = { len, body }; });
  return out;
}
const words = s => s.toLowerCase().match(/[a-z0-9$%.]+/g) || [];
function wordDiff(a, b) {
  const A = a.split(' '), B = b.split(' '); if (A.length * B.length > 250000) return null;
  const n = A.length, m = B.length, W = m + 1, L = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * W + j] = A[i] === B[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
  const segs = []; const push = (t, w) => { const l = segs[segs.length - 1]; if (l && l[0] === t) l[1] += ' ' + w; else segs.push([t, w]); };
  let i = 0, j = 0;
  while (i < n && j < m) { if (A[i] === B[j]) { push('=', A[i]); i++; j++; } else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) push('-', A[i++]); else push('+', B[j++]); }
  while (i < n) push('-', A[i++]); while (j < m) push('+', B[j++]);
  return segs;
}
function sectionDiff(oldP, newP) {
  const long = l => l.length >= 60; const norm = l => words(l).join(' ');
  const oldSet = new Set(oldP.map(norm)), newSet = new Set(newP.map(norm));
  let added = newP.filter(l => long(l) && !oldSet.has(norm(l))), removed = oldP.filter(l => long(l) && !newSet.has(norm(l)));
  const rs = removed.map(l => new Set(words(l))); const used = new Set(); const changed = []; const fresh = [];
  for (const l of added) {
    const w = new Set(words(l)); let best = -1, score = 0;
    rs.forEach((r, k) => { if (used.has(k) || r.size > w.size * 2.5 || w.size > r.size * 2.5) return; let c = 0; for (const x of w) if (r.has(x)) c++; const j = c / (w.size + r.size - c); if (j > score) { score = j; best = k; } });
    if (best >= 0 && score >= 0.5) { used.add(best); changed.push({ segs: wordDiff(removed[best], l), old: removed[best], text: l }); } else fresh.push(l);
  }
  const count = p => p.reduce((n, l) => n + l.split(' ').length, 0);
  return { added: fresh, removed: removed.filter((l, k) => !used.has(k)), changed, oldWords: count(oldP), newWords: count(newP) };
}
async function reportDiff(symbol) {
  const cik = +(await cikFor(symbol)); const sub = await submissions(symbol);
  const list = recentOf(sub, f => f === '10-K', 2);
  if (list.length < 2) throw new Error(sub.name + ' has fewer than two annual reports on Form 10-K among the recent filings the SEC lists (very frequent filers such as banks push the older one off the list; foreign filers use Form 20-F, which this screen does not read)');
  const [b, a] = list; // b = newest
  return diskCached('kdiff-' + a.acc + '-' + b.acc + '.json', FOREVER, async () => {
    const [ta, tb] = await Promise.all([a, b].map(f => secText(archive(cik, f.acc, f.doc), 90000)));
    const sa = reportSections(reportParas(ta)), sb = reportSections(reportParas(tb));
    const sections = K_ITEMS.filter(([k]) => sa[k] && sb[k] && sa[k].len > 500 && sb[k].len > 500).map(([k, title]) => Object.assign({ key: k, title }, sectionDiff(sa[k].body, sb[k].body)));
    if (!sections.length) throw new Error('Could not find the numbered items in these two reports (some companies put them in an exhibit or use an unusual layout)');
    const info = f => ({ filed: f.filed, period: f.period, url: archive(cik, f.acc, f.doc) });
    return { name: sub.name, old: info(a), cur: info(b), sections };
  });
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
  chart, quote, quotes, spark, performance, dividends, fred, yieldCurve, eco, news, profile, filings, financials, keyStats, search, screen, peers, insiders, holders, fund, reportDiff, setKey, keysInfo, econCalendar, worldEco,
  _internal: { buildStatements, parseRss, transform, cikMap, splitFactor, ttmOf },
};
