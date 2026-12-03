// Screens (functions). Each registers a code the command line understands.
(function () {
  const { T, el, F, span, chg, register, fromSymbol } = window.M;
  const C = Charts.COLORS;
  const put = (node, ...kids) => node.replaceChildren(...kids.flat(9).filter(k => k != null && k !== false));
  const RANGES = ['1D', '5D', '1M', '3M', '6M', 'YTD', '1Y', '5Y', 'MAX'];
  const box = (title, right, ...kids) => el('div', { class: 'box' }, el('h4', null, span('', title), right ? span('g', right) : null), el('div', { class: 'in' }, ...kids));
  const kv = rows => el('table', { class: 'kv' }, rows.filter(Boolean).map(([k, v]) => el('tr', null, el('td', { text: k }), el('td', null, v))));
  const sma = (vals, n) => vals.map((_, i) => (i + 1 >= n ? vals.slice(i + 1 - n, i + 1).reduce((a, b) => a + b, 0) / n : null));
  const openSec = (p, sym, fn = 'DES') => { p.setSec(fromSymbol(sym)); p.exec(fn); };
  const sparkCell = (values, base) => { const c = el('canvas', { class: 'sparkc' }); requestAnimationFrame(() => Charts.sparkline(c, values, base)); return el('td', null, c); };

  // ================= security: DES =================
  register({
    code: 'DES', title: 'Security Description', group: 'Security', sec: true, example: 'AAPL DES',
    async run(p, ctx) {
      const s = ctx.sec.symbol;
      const [q, perf, ch] = await Promise.all([T.call('quote', s), T.call('performance', s).catch(() => ({})), T.call('chart', s, '1Y').catch(() => null)]);
      let prof = null, ks = null, note = null, note2 = null;
      if (ctx.sec.kind === 'equity') {
        [prof, ks] = await Promise.all([
          T.call('profile', s).catch(e => { note = e.message; return null; }),
          T.call('keyStats', s).catch(e => { note = note || e.message; return null; }),
        ]);
      }
      if (!ctx.ok()) return;
      p.setOptions([
        { label: 'GP Chart', run: () => p.exec('GP') }, { label: 'GIP Intraday', run: () => p.exec('GIP') }, { label: 'HP Prices', run: () => p.exec('HP') },
        ...(ctx.sec.kind === 'equity' ? [{ label: 'FA Financials', run: () => p.exec('FA') }, { label: 'DVD Dividends', run: () => p.exec('DVD') }, { label: 'RV Peers', run: () => p.exec('RV') }, { label: 'DCF Value', run: () => p.exec('DCF') }, { label: 'INS Insiders', run: () => p.exec('INS') }, { label: 'HDS Holders', run: () => p.exec('HDS') }, { label: 'CF Filings', run: () => p.exec('CF') }] : []),
        { label: 'CN News', run: () => p.exec('CN') },
      ]);
      const pos52 = q.high52 > q.low52 ? Math.max(0, Math.min(100, (q.price - q.low52) / (q.high52 - q.low52) * 100)) : 50;
      const head = el('div', { style: 'display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:8px;gap:20px' },
        el('div', null, el('div', { class: 'name', text: (prof && prof.name) || q.name }), el('div', { class: 'g', text: [q.exchange, q.currency, q.type, prof && prof.industry].filter(Boolean).join(' · ') })),
        el('div', { style: 'text-align:right' }, el('span', { class: 'big', text: F.price(q.price, q) }), ' ', el('span', { class: F.cls(q.change), style: 'font-size:15px', text: `${F.signed(q.change, q.type === 'CURRENCY' ? 4 : 2)}  ${F.pct(q.changePct)}` }),
          el('div', { class: 'g', text: `As of ${F.local(q.time)} local · ${q.realtime ? 'real time · ' + q.source : 'delayed'}` })));

      const trading = kv([
        ['Previous Close', F.price(q.prevClose, q)], ['Open', F.price(q.open, q)], ['Day Range', `${F.price(q.low, q)} - ${F.price(q.high, q)}`],
        ['52 Week Range', el('span', null, `${F.price(q.low52, q)} - ${F.price(q.high52, q)}`, el('div', { class: 'range52' }, el('i', { style: `left:${pos52}%` })))],
        q.volume ? ['Volume', F.big(q.volume)] : null, perf.avgVol3m ? ['Avg Volume (3M)', F.big(perf.avgVol3m)] : null,
        perf.sma50 ? ['50 Day Average', chg(q.price - perf.sma50, F.price(perf.sma50, q))] : null, perf.sma200 ? ['200 Day Average', chg(q.price - perf.sma200, F.price(perf.sma200, q))] : null,
        perf.vol1y ? ['Volatility (1Y, ann.)', F.num(perf.vol1y, 1) + '%'] : null,
      ]);
      const ret = el('table', null, el('tr', null, ['5D', '1M', '3M', '6M', 'YTD', '1Y', '3Y', '5Y'].map(h => el('th', { text: h }))),
        el('tr', null, [perf.r5d, perf.r1m, perf.r3m, perf.r6m, perf.rytd, perf.r1y, perf.r3y, perf.r5y].map(v => el('td', null, chg(v, F.pct(v, 1))))));

      const chartHost = el('div', { class: 'chart-host', style: 'height:230px;flex:none' });
      const left = [box('Price · 1 Year', q.currency, chartHost), box('Total Price Return', null, ret)];
      const right = [box('Trading', null, trading)];

      // Price ratios only make sense when the statements are in the quote's currency and per listed share (not a foreign filer's ordinary shares behind an ADR).
      const comparable = ks && ks.basis !== 'IFRS' && (!q.currency || ks.currency === q.currency);
      if (ks && !comparable) note2 = `Valuation ratios are not shown: ${prof && prof.name || q.name} reports in ${ks.currency}${ks.basis === 'IFRS' ? ' under IFRS, per ordinary share' : ''}, while this listing trades in ${q.currency}${ks.basis === 'IFRS' ? ' (usually as an ADR)' : ''}.`;
      if (ks && comparable) {
        const mcap = ks.shares > 1e6 && q.price ? ks.shares * q.price : null;
        const ev = mcap != null ? mcap + (ks.debt || 0) - (ks.cash || 0) - (ks.stInv || 0) : null;
        const ratio = (a, b, dec = 1) => (a != null && b ? (b > 0 ? F.num(a / b, dec) + 'x' : 'n.m.') : '--');
        right.push(box('Valuation', 'TTM · price × diluted shares', kv([
          ['Market Cap', F.big(mcap)], ['Enterprise Value', F.big(ev)], ['P/E', q.price && ks.epsTTM > 0 ? F.num(q.price / ks.epsTTM, 1) + 'x' : ks.epsTTM != null ? 'n.m.' : '--'],
          ['EV / EBIT', ratio(ev, ks.opIncomeTTM)], ['Price / Sales', ratio(mcap, ks.revenueTTM)], ['Price / Book', ratio(mcap, ks.equity)],
          ['FCF Yield', mcap && ks.fcfTTM != null ? F.num(ks.fcfTTM / mcap * 100, 1) + '%' : '--'], ['Dividend Yield', perf.divTTM && q.price ? F.num(perf.divTTM / q.price * 100, 2) + '%' : '0.00%'],
          ['EPS (diluted)', F.num(ks.epsTTM)], ['Shares Out (diluted)', F.big(ks.shares)],
        ])));
      }
      if (ks) {
        right.push(box('Profitability', `${ks.annualOnly ? 'FY' : 'TTM · FY'} ending ${F.isoDate(ks.fiscalPeriod)} · ${ks.currency}`, kv([
          ['Revenue', F.big(ks.revenueTTM)], ['Net Income', F.big(ks.netIncomeTTM)], ['Free Cash Flow', F.big(ks.fcfTTM)],
          ['Gross Margin', ks.grossMargin != null ? F.num(ks.grossMargin, 1) + '%' : '--'], ['Operating Margin', ks.opMargin != null ? F.num(ks.opMargin, 1) + '%' : '--'], ['Net Margin', ks.netMargin != null ? F.num(ks.netMargin, 1) + '%' : '--'],
          ['Return on Equity', ks.roe != null ? F.num(ks.roe, 1) + '%' : '--'], ['Revenue Growth (FY)', chg(ks.revGrowth, F.pct(ks.revGrowth, 1))], ['EPS Growth (FY)', chg(ks.epsGrowth, F.pct(ks.epsGrowth, 1))],
        ])));
        const a = ks.annual;
        left.push(box('Annual Results', `${ks.currency} millions, EPS in ${ks.currency}${ks.splitAdjusted ? ' · split-adjusted' : ''}`, el('table', null,
          el('tr', null, el('th', { class: 'l', text: 'Fiscal year end' }), a.periods.map(x => el('th', { text: F.isoDate(x) }))),
          el('tr', null, el('td', { class: 'lab', text: 'Revenue' }), a.revenue.map(v => el('td', { text: v == null ? '--' : F.num(v / 1e6, 0) }))),
          el('tr', null, el('td', { class: 'lab', text: 'Net Income' }), a.netIncome.map(v => el('td', null, v == null ? '--' : span(v < 0 ? 'down' : 'w', F.num(v / 1e6, 0))))),
          el('tr', null, el('td', { class: 'lab', text: 'EPS Diluted' }), a.eps.map(v => el('td', { text: v == null ? '--' : F.num(v) }))))));
      }
      if (prof) {
        left.push(box('Company', `SEC CIK ${+prof.cik}`, kv([
          ['Industry (SIC)', `${prof.industry || '--'} (${prof.sic || ''})`], ['Sector group', prof.sector || '--'], ['Listed on', (prof.exchanges || []).filter(Boolean).join(', ') || '--'],
          ['Tickers', (prof.tickers || []).join(', ')], ['Incorporated', prof.stateInc || '--'], ['Fiscal Year End', prof.fiscalYearEnd ? `${prof.fiscalYearEnd.slice(2)}/${prof.fiscalYearEnd.slice(0, 2)} (day/month)` : '--'],
          ['Address', prof.address || '--'], ['Phone', prof.phone || '--'], prof.website ? ['Website', span('b', prof.website)] : null,
          prof.formerNames.length ? ['Former names', prof.formerNames.slice(0, 3).join('; ')] : null,
        ])));
      }
      const kids = [head, el('div', { class: 'cols c2' }, el('div', { class: 'cols' }, left), el('div', { class: 'cols', style: 'align-content:start' }, right))];
      if (note) kids.push(el('div', { class: 'note', text: 'Fundamentals not shown: ' + note }));
      if (note2) kids.push(el('div', { class: 'note', text: note2 }));
      p.setBody(kids);
      if (ch) p.chart(chartHost, { mode: 'line', bars: ch.bars, gmtoffset: ch.gmtoffset, lineColor: C.amber });
      p.message(`${ctx.sec.display} loaded`);
    },
  });

  // ================= security: GP / GIP =================
  async function priceChart(p, ctx, defRange) {
    const s = ctx.sec.symbol; const up = ctx.args.map(a => a.toUpperCase());
    const range = up.find(a => RANGES.includes(a)) || defRange;
    p.pref = p.pref || { candle: false, ma: true };
    if (up.includes('CANDLE')) p.pref.candle = true; if (up.includes('LINE')) p.pref.candle = false;
    if (up.includes('MA')) p.pref.ma = !p.pref.ma;
    const d = await T.call('chart', s, range);
    if (!ctx.ok()) return;
    if (!d.bars.length) throw new Error(`No price history for ${ctx.sec.display} over ${range}`);
    const code = p.titleEl.querySelector('b').textContent;
    p.setOptions([
      ...RANGES.map(r => ({ label: r, on: r === range, run: () => p.exec(`${code === 'GIP' && r !== '1D' ? 'GP' : code} ${r}`, { push: false }) })),
      { label: p.pref.candle ? 'Line' : 'Candles', run: () => p.exec(`${code} ${range} ${p.pref.candle ? 'LINE' : 'CANDLE'}`, { push: false }) },
      { label: 'Mov Avgs', on: p.pref.ma && !d.intraday, run: () => p.exec(`${code} ${range} MA`, { push: false }) },
    ]);
    const closes = d.bars.map(b => b.c); const n = closes.length;
    const base = d.intraday && range === '1D' && d.prevClose ? d.prevClose : d.bars[0].c;
    const hi = Math.max(...d.bars.map(b => b.h)), lo = Math.min(...d.bars.map(b => b.l));
    const overlays = [];
    if (p.pref.ma && !d.intraday && n >= 30) {
      const [a, b] = n >= 210 ? [50, 200] : [20, 50];
      overlays.push({ name: `SMA${a}`, color: C.amber, values: sma(closes, a) }); if (n > b) overlays.push({ name: `SMA${b}`, color: '#4aa8ff', values: sma(closes, b) });
    }
    const readout = el('div', { class: 'readout' });
    const dec = d.type === 'CURRENCY' ? 4 : 2;
    const paint = i => {
      const b = d.bars[i < 0 ? n - 1 : i]; const prev = i > 0 ? d.bars[i - 1].c : (i === 0 ? base : (n > 1 ? d.bars[n - 2].c : base));
      const item = (k, v, cls) => el('span', null, k + ' ', el('b', { class: cls || '', text: v }));
      put(readout, 
        item(i < 0 ? 'Last' : F.date(b.t + d.gmtoffset * 1000) + (d.intraday ? ' ' + F.clock(b.t, d.gmtoffset) : ''), ''),
        item('O', F.num(b.o, dec)), item('H', F.num(b.h, dec)), item('L', F.num(b.l, dec)), item('C', F.num(b.c, dec)),
        item('Chg', `${F.signed(b.c - prev, dec)} (${F.pct((b.c / prev - 1) * 100)})`, F.cls(b.c - prev)), b.v ? item('Vol', F.big(b.v)) : null,
        ...overlays.map(o => { const v = o.values[i < 0 ? n - 1 : i]; return el('span', { style: `color:${o.color}`, text: `${o.name} ${v == null ? '--' : F.num(v, dec)}` }); }));
    };
    const lastC = closes[n - 1];
    const summary = el('div', { class: 'readout' },
      el('span', null, d.name + ' ', el('b', { text: F.num(lastC, dec) })), el('span', null, `${range} change `, el('b', { class: F.cls(lastC - base), text: `${F.signed(lastC - base, dec)} (${F.pct((lastC / base - 1) * 100)})` })),
      el('span', null, 'High ', el('b', { text: F.num(hi, dec) })), el('span', null, 'Low ', el('b', { text: F.num(lo, dec) })), el('span', null, 'Avg ', el('b', { text: F.num(closes.reduce((a, b) => a + b, 0) / n, dec) })),
      el('span', { class: 'g', text: `${d.exchange || ''} · ${d.currency || ''} · ${d.interval} bars · delayed` }));
    const host = el('div', { class: 'chart-host' });
    p.setBody([summary, readout, host], true);
    paint(-1);
    p.chart(host, { mode: p.pref.candle ? 'candle' : 'line', bars: d.bars, intraday: d.intraday, gmtoffset: d.gmtoffset, prevClose: range === '1D' ? d.prevClose : null, volume: true, overlays, onHover: paint });
    if (d.intraday) p.every(60000, () => p.exec(p.current, { push: false, auto: true }));
  }
  register({ code: 'GP', title: 'Price Graph', group: 'Security', sec: true, example: 'AAPL GP 5Y', run: (p, ctx) => priceChart(p, ctx, '1Y') });
  register({ code: 'GIP', title: 'Intraday Price Graph', group: 'Security', sec: true, example: 'SPX INDEX GIP', run: (p, ctx) => priceChart(p, ctx, '1D') });

  // ================= security: HP =================
  register({
    code: 'HP', title: 'Historical Price Table', group: 'Security', sec: true, example: 'AAPL HP 3M',
    async run(p, ctx) {
      const opts = ['1M', '3M', '6M', '1Y', '5Y'];
      const range = ctx.args.find(a => opts.includes(a)) || '3M';
      const d = await T.call('chart', ctx.sec.symbol, range);
      if (!ctx.ok()) return;
      p.setOptions(opts.map(r => ({ label: r, on: r === range, run: () => ctx.redo(r) })));
      const dec = d.type === 'CURRENCY' ? 4 : 2; const b = d.bars; const closes = b.map(x => x.c);
      const rows = [];
      for (let i = b.length - 1; i >= 0; i--) {
        const prev = i > 0 ? b[i - 1].c : null; const net = prev != null ? b[i].c - prev : null;
        rows.push(el('tr', null, el('td', { class: 'l', text: F.date(b[i].t + d.gmtoffset * 1000) }), el('td', { text: F.num(b[i].o, dec) }), el('td', { text: F.num(b[i].h, dec) }), el('td', { text: F.num(b[i].l, dec) }), el('td', { class: 'y', text: F.num(b[i].c, dec) }),
          el('td', null, chg(net, F.signed(net, dec))), el('td', null, chg(net, prev ? F.pct(net / prev * 100) : '--')), el('td', { text: b[i].v ? F.num(b[i].v, 0) : '--' })));
      }
      p.setBody([
        el('div', { class: 'readout' }, el('span', null, d.name + ' · ' + d.interval + ' bars'), el('span', null, 'High ', el('b', { text: F.num(Math.max(...b.map(x => x.h)), dec) })), el('span', null, 'Low ', el('b', { text: F.num(Math.min(...b.map(x => x.l)), dec) })),
          el('span', null, 'Average ', el('b', { text: F.num(closes.reduce((x, y) => x + y, 0) / closes.length, dec) })), el('span', null, 'Net ', el('b', { class: F.cls(closes[closes.length - 1] - closes[0]), text: F.pct((closes[closes.length - 1] / closes[0] - 1) * 100) }))),
        el('table', null, el('tr', null, el('th', { class: 'l', text: 'Date' }), ['Open', 'High', 'Low', 'Close', 'Net Chg', '% Chg', 'Volume'].map(h => el('th', { text: h }))), rows),
      ]);
    },
  });

  // ================= security: FA =================
  const FA_TABS = [['IS', 'Income'], ['BS', 'Balance Sheet'], ['CF', 'Cash Flow'], ['RATIOS', 'Ratios']];
  register({
    code: 'FA', title: 'Financial Analysis', group: 'Security', sec: true, example: 'MSFT FA', alias: ['FIN'],
    async run(p, ctx) {
      if (ctx.sec.kind !== 'equity') throw new Error('FA covers companies that file with the SEC; ' + ctx.sec.display + ' has no financial statements');
      const tab = ctx.args.find(a => FA_TABS.some(t => t[0] === a)) || 'IS'; const per = ctx.args.includes('Q') ? 'Q' : 'A';
      const d = await T.call('financials', ctx.sec.symbol, per);
      if (!ctx.ok()) return;
      p.setOptions([...FA_TABS.map(([k, label]) => ({ label, on: k === tab, run: () => ctx.redo(`${k} ${per}`) })),
        { label: 'Annual', on: per === 'A', run: () => ctx.redo(`${tab} A`) }, { label: 'Quarterly', on: per === 'Q', run: () => ctx.redo(`${tab} Q`) }]);
      const rowsData = d[tab].filter(r => r.values.some(v => v != null));
      const kind = r => (tab === 'RATIOS' ? 'ratio' : /EPS|\/ Share/.test(r.label) ? 'ps' : 'mm');
      const fmt = (r, v) => (v == null ? '--' : kind(r) === 'mm' ? F.num(v / 1e6, 0) : F.num(v, kind(r) === 'ratio' && Math.abs(v) >= 100 ? 0 : 2));
      const lastTtm = d.ttm ? d.periods.length - 1 : -1;
      const headLab = (e, i) => (i === lastTtm ? 'TTM' : per === 'A' ? 'FY ' + e.slice(0, 4) : `${['Mar', 'Jun', 'Sep', 'Dec'][Math.min(3, Math.floor((+e.slice(5, 7) - 1) / 3))]} ${e.slice(2, 4)}`);
      const canvas = el('canvas', { style: 'width:100%;height:150px;display:block' }); const chartTitle = span('', '');
      let sel = 0; const trs = [];
      const pick = k => {
        sel = k; trs.forEach((tr, i) => tr.classList.toggle('sel', i === k)); const r = rowsData[k]; chartTitle.textContent = r.label + (kind(r) === 'mm' ? ` (${d.currency} millions)` : '');
        Charts.bars(canvas, d.periods.map(headLab), r.values.map(v => (v == null ? null : kind(r) === 'mm' ? v / 1e6 : v)), { fmt: v => (kind(r) === 'mm' ? F.big(v * 1e6, 0) : F.num(v, 1)) });
      };
      rowsData.forEach((r, k) => trs.push(el('tr', { class: 'click', onclick: () => pick(k) }, el('td', { class: 'lab', text: r.label }),
        r.values.map(v => el('td', null, v == null ? span('g', '--') : span(v < 0 ? 'down' : 'w', fmt(r, v)))))));
      const table = el('table', { class: 'fa' }, el('tr', null, el('th', { class: 'l', title: d.entity, text: tab === 'RATIOS' ? 'Ratios' : d.currency + ' millions' }), d.periods.map((e, i) => el('th', { title: e, class: i === lastTtm ? 'y' : '', text: headLab(e, i) }))),
        el('tr', null, el('td', { class: 'lab g', text: 'Period end' }), d.periods.map(e => el('td', { class: 'g', text: F.isoDate(e) }))), trs);
      const scroller = el('div', { style: 'flex:1;overflow:auto;min-height:0' }, table);
      p.setBody([scroller, el('div', { class: 'box', style: 'flex:none;margin-top:6px' }, el('h4', null, chartTitle, span('g', 'click a row to chart it')), canvas)], true);
      if (!rowsData.length) throw new Error('No statement data found for this filer');
      requestAnimationFrame(() => { pick(0); scroller.scrollLeft = scroller.scrollWidth; });
      const ro = new ResizeObserver(() => pick(sel)); ro.observe(canvas); p.onCleanup(() => ro.disconnect());
      const adj = d.splitAdjusted && d.splits.length ? ` · per-share rows adjusted for splits (${d.splits.slice(-3).map(x => x.text + ' ' + x.date.slice(0, 4)).join(', ')})` : '';
      p.message(`Source: SEC EDGAR XBRL company facts · ${d.basis}, ${d.currency}${per === 'Q' ? ' · Q4 derived from the annual figure' : d.ttm ? ' · TTM = last four quarters' : ''}${adj}${d.basis === 'IFRS' ? ' · per ordinary share, not per ADR' : ''}`);
    },
  });

  // ================= security: DVD =================
  register({
    code: 'DVD', title: 'Dividend History', group: 'Security', sec: true, example: 'KO DVD', alias: ['DIV'],
    async run(p, ctx) {
      const d = await T.call('dividends', ctx.sec.symbol);
      let ks = null; if (ctx.sec.kind === 'equity') ks = await T.call('keyStats', ctx.sec.symbol).catch(() => null);
      if (!ctx.ok()) return;
      if (!d.payments.length) { p.setBody(el('div', { class: 'note', text: `${d.name} has no dividend payments in the price feed.` + (d.splits.length ? ` Splits: ${d.splits.map(x => x.text + ' on ' + F.isoDate(x.date)).join(', ')}.` : '') })); return; }
      const g = v => chg(v, F.pct(v, 1));
      const sameMoney = ks && ks.basis !== 'IFRS' && ks.currency === d.currency;
      const payout = sameMoney && ks.epsTTM > 0 ? d.ttm / ks.epsTTM * 100 : null;
      const fcfps = sameMoney && ks.fcfTTM != null && ks.shares ? ks.fcfTTM / ks.shares : null;
      const summary = box('Dividend Summary', d.currency, kv([
        ['Paid, last 12 months', F.num(d.ttm, 4)], ['Yield on last price', d.yield != null ? F.num(d.yield, 2) + '%' : '--'], ['Latest payment', d.last ? `${F.num(d.last.amount, 4)} · ex-date ${F.isoDate(d.last.date)}` : '--'],
        ['Payments per year', d.perYear || '--'], ['Years of consecutive increases', String(d.streak)],
        payout != null ? ['Payout, % of EPS (TTM)', F.num(payout, 0) + '%'] : null, fcfps > 0 ? ['Payout, % of free cash flow', F.num(d.ttm / fcfps * 100, 0) + '%'] : null,
      ]));
      const growth = box('Growth per year', 'full calendar years', kv([['1 year', g(d.cagr1)], ['3 years', g(d.cagr3)], ['5 years', g(d.cagr5)], ['10 years', g(d.cagr10)]]));
      const yrs = d.years.slice(-25);
      const canvas = el('canvas', { style: 'width:100%;height:170px;display:block' });
      const draw = () => Charts.bars(canvas, yrs.map(y => String(y.year).slice(2) + (y.partial ? '*' : '')), yrs.map(y => y.total), { fmt: v => F.num(v, 2) });
      const yearTable = el('table', null, el('tr', null, el('th', { class: 'l', text: 'Year' }), ['Per share', 'Growth', 'Payments'].map(h => el('th', { text: h }))),
        d.years.slice().reverse().map(y => el('tr', null, el('td', { class: 'l', text: y.year + (y.partial ? ' (so far)' : '') }), el('td', { class: 'y', text: F.num(y.total, 4) }), el('td', null, y.growth == null ? span('g', '--') : g(y.growth)), el('td', { text: y.count }))));
      const payTable = el('table', null, el('tr', null, el('th', { class: 'l', text: 'Ex-date' }), el('th', { text: 'Amount' })),
        d.payments.slice(0, 60).map(x => el('tr', null, el('td', { class: 'l', text: F.isoDate(x.date) }), el('td', { class: 'y', text: F.num(x.amount, 4) }))));
      const splitBox = d.splits.length ? box('Stock Splits', null, el('table', null, d.splits.map(x => el('tr', null, el('td', { class: 'l', text: F.isoDate(x.date) }), el('td', { class: 'y', text: x.text }))))) : null;
      p.setBody(el('div', { class: 'cols c2' },
        el('div', { class: 'cols' }, box('Dividends per share by year', '* = year not finished', canvas), box('By Year', null, yearTable)),
        el('div', { class: 'cols', style: 'align-content:start' }, summary, growth, box('Payments', 'latest 60', payTable), splitBox)));
      requestAnimationFrame(draw);
      const ro = new ResizeObserver(draw); ro.observe(canvas); p.onCleanup(() => ro.disconnect());
      p.message('Source: Yahoo Finance price feed. Amounts are adjusted for later splits; dates are ex-dividend dates.');
    },
  });

  // ================= security: DCF =================
  // Ten years of free cash flow: growth g for years 1-5, fading in a straight line to the terminal rate by year 10, then a perpetuity.
  function dcfValue(fcf0, g, r, tg) {
    let f = fcf0, pv = 0; const flows = [];
    for (let t = 1; t <= 10; t++) { const gt = t <= 5 ? g : g + (tg - g) * (t - 5) / 5; f *= 1 + gt; const d = f / Math.pow(1 + r, t); pv += d; flows.push({ t, growth: gt, fcf: f, pv: d }); }
    const tv = f * (1 + tg) / (r - tg), pvTv = tv / Math.pow(1 + r, 10);
    return { flows, pv, tv, pvTv, ev: pv + pvTv };
  }
  register({
    code: 'DCF', title: 'Discounted Cash Flow', group: 'Security', sec: true, example: 'AAPL DCF G 8 R 9 TG 2.5',
    async run(p, ctx) {
      if (ctx.sec.kind !== 'equity') throw new Error('DCF needs a company that files with the SEC; ' + ctx.sec.display + ' is not one');
      const s = ctx.sec.symbol;
      const [q, ks, fin] = await Promise.all([T.call('quote', s), T.call('keyStats', s), T.call('financials', s, 'A')]);
      if (!ctx.ok()) return;
      if (ks.basis === 'IFRS' || (q.currency && ks.currency !== q.currency)) throw new Error(`DCF is not available for ${fin.entity}: its statements are in ${ks.currency}${ks.basis === 'IFRS' ? ' per ordinary share' : ''} while this listing trades in ${q.currency}, so a value per share cannot be compared with the price.`);
      const arg = (k, def) => { const i = ctx.args.indexOf(k); const v = i >= 0 ? parseFloat(ctx.args[i + 1]) : NaN; return Number.isFinite(v) ? v : def; };
      const fcfRow = fin.CF.find(r => r.label === 'Free Cash Flow').values, revRow = fin.IS.find(r => r.label === 'Revenue').values;
      const n = fin.periods.length - (fin.ttm ? 1 : 0); // full fiscal years
      const yrs = fcfRow.slice(0, n).filter(v => v != null);
      const avg3 = yrs.length >= 3 ? yrs.slice(-3).reduce((x, y) => x + y, 0) / 3 : null;
      const useAvg = ctx.args.includes('AVG') && avg3 != null;
      const fcf0 = useAvg ? avg3 : (ks.fcfTTM != null ? ks.fcfTTM : yrs[yrs.length - 1]);
      const cagr = (row, k) => { const v = row.slice(0, n); const b = v[v.length - 1], a0 = v[v.length - 1 - k]; return a0 > 0 && b > 0 ? (Math.pow(b / a0, 1 / k) - 1) * 100 : null; };
      const rev5 = cagr(revRow, 5), fcf5 = cagr(fcfRow, 5), rev10 = cagr(revRow, 10);
      const gDef = Math.round(Math.max(2, Math.min(15, rev5 != null ? rev5 : 5)));
      const G = arg('G', gDef), R = arg('R', 9), TG = arg('TG', 2.5);
      if (!(fcf0 > 0)) throw new Error(`${fin.entity} has no positive free cash flow to project (${useAvg ? '3-year average' : 'trailing twelve months'}: ${F.big(fcf0)}). A cash-flow model does not fit it.`);
      if (!(R > TG)) throw new Error('The discount rate must be higher than the terminal growth rate');
      if (!(ks.shares > 0)) throw new Error('No share count found for ' + fin.entity);
      const netCash = (ks.cash || 0) + (ks.stInv || 0) - (ks.debt || 0);
      const perShare = (g, r, tg = TG) => (dcfValue(fcf0, g / 100, r / 100, tg / 100).ev + netCash) / ks.shares;
      const m = dcfValue(fcf0, G / 100, R / 100, TG / 100); const equity = m.ev + netCash; const value = equity / ks.shares; const upside = (value / q.price - 1) * 100;
      // reverse DCF: the growth that makes the model equal today's price
      let lo = -50, hi = 100, implied = null;
      if (perShare(lo, R) < q.price && perShare(hi, R) > q.price) { for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (perShare(mid, R) < q.price) lo = mid; else hi = mid; } implied = (lo + hi) / 2; }
      const again = (g, r, tg) => ctx.redo(`G ${+g.toFixed(2)} R ${+r.toFixed(2)} TG ${+tg.toFixed(2)}${useAvg ? ' AVG' : ''}`);
      p.setOptions([{ label: 'Growth -1', run: () => again(G - 1, R, TG) }, { label: 'Growth +1', run: () => again(G + 1, R, TG) }, { label: 'Rate -0.5', run: () => again(G, R - 0.5, TG) }, { label: 'Rate +0.5', run: () => again(G, R + 0.5, TG) },
        { label: useAvg ? 'Base: TTM' : 'Base: 3Y avg', on: useAvg, run: () => ctx.redo(`G ${G} R ${R} TG ${TG}${useAvg ? '' : ' AVG'}`) }]);
      const pc = v => F.num(v, 1) + '%';
      const result = box('Value per share', `${ks.currency} · your assumptions, not a forecast`, kv([
        ['Value per share', span('y', F.num(value, 2))], ['Last price', F.num(q.price, 2)], ['Value vs price', chg(upside, F.pct(upside, 1))],
        ['Growth the price implies', implied == null ? span('g', 'outside -50% to +100%') : el('span', null, span('y', pc(implied)), span('g', ` a year for 5 years at a ${pc(R)} discount rate`))],
        ['Enterprise value', F.big(m.ev)], ['  from years 1-10', `${F.big(m.pv)} (${F.num(m.pv / m.ev * 100, 0)}%)`], ['  from terminal value', `${F.big(m.pvTv)} (${F.num(m.pvTv / m.ev * 100, 0)}%)`],
        ['Cash less long-term debt', chg(netCash, F.big(netCash))], ['Equity value', F.big(equity)], ['Shares (diluted)', F.big(ks.shares)],
      ]));
      const assume = box('Assumptions', 'change with: DCF G 8 R 9 TG 2.5', kv([
        ['Starting free cash flow', `${F.big(fcf0)} (${useAvg ? 'average of the last 3 fiscal years' : 'trailing twelve months'})`], ['Growth, years 1-5 (G)', span('y', pc(G))], ['Growth, years 6-10', `fades from ${pc(G)} to ${pc(TG)}`], ['Terminal growth (TG)', span('y', pc(TG))], ['Discount rate (R)', span('y', pc(R))],
        ['Past revenue growth, 5Y / 10Y', `${rev5 == null ? '--' : pc(rev5)} / ${rev10 == null ? '--' : pc(rev10)}`], ['Past FCF growth, 5Y', fcf5 == null ? '--' : pc(fcf5)],
      ]));
      const flowTable = box('Projected free cash flow', ks.currency + ' millions', el('table', null,
        el('tr', null, el('th', { class: 'l', text: 'Year' }), m.flows.map(f => el('th', { text: String(f.t) }))),
        el('tr', null, el('td', { class: 'lab', text: 'Growth %' }), m.flows.map(f => el('td', { class: 'g', text: F.num(f.growth * 100, 1) }))),
        el('tr', null, el('td', { class: 'lab', text: 'Free cash flow' }), m.flows.map(f => el('td', { text: F.num(f.fcf / 1e6, 0) }))),
        el('tr', null, el('td', { class: 'lab', text: 'Present value' }), m.flows.map(f => el('td', { class: 'y', text: F.num(f.pv / 1e6, 0) })))));
      const gs = [-4, -2, 0, 2, 4].map(d => G + d), rs = [-2, -1, 0, 1, 2].map(d => R + d);
      const sens = box('Value per share by growth and discount rate', 'green = above the last price', el('table', { class: 'matrix' },
        el('tr', null, el('th', { text: 'Growth \\ Rate' }), rs.map(r => el('th', { text: pc(r) }))),
        gs.map(g => el('tr', null, el('td', { class: 'lab', text: pc(g) }), rs.map(r => { if (r <= TG) return el('td', { class: 'g', text: 'n/a' }); const v = perShare(g, r); return el('td', { class: g === G && r === R ? 'self' : '' }, span(v >= q.price ? 'up' : 'down', F.num(v, 2))); })))));
      const hist = box('Free cash flow history', ks.currency + ' millions', el('table', null,
        el('tr', null, el('th', { class: 'l', text: 'Fiscal year' }), fin.periods.slice(Math.max(0, n - 8), n).map(e => el('th', { text: e.slice(0, 4) }))),
        el('tr', null, el('td', { class: 'lab', text: 'Free cash flow' }), fcfRow.slice(Math.max(0, n - 8), n).map(v => el('td', null, v == null ? span('g', '--') : span(v < 0 ? 'down' : 'w', F.num(v / 1e6, 0))))),
        el('tr', null, el('td', { class: 'lab', text: 'Revenue' }), revRow.slice(Math.max(0, n - 8), n).map(v => el('td', { text: v == null ? '--' : F.num(v / 1e6, 0) })))));
      p.setBody([el('div', { class: 'cols c2' }, el('div', { class: 'cols', style: 'align-content:start' }, result, sens), el('div', { class: 'cols', style: 'align-content:start' }, assume, hist)), el('div', { style: 'margin-top:14px' }, flowTable),
        el('div', { class: 'note', text: 'How it works: free cash flow grows at G for five years, the growth then fades in a straight line to TG by year ten, and everything after is a perpetuity growing at TG. All of it is discounted at R, cash is added and long-term debt taken off, and the result is divided by diluted shares. Small changes in R and TG move the answer a lot. This is arithmetic on your inputs, not advice.' })]);
      p.message(`${fin.entity} · figures from SEC filings, delayed price · DCF G <growth> R <discount rate> TG <terminal growth> [AVG]`);
    },
  });

  // ================= ownership: INS / HDS / FUND =================
  register({
    code: 'INS', title: 'Insider Transactions', group: 'Security', sec: true, alias: ['INSIDER', 'INSIDERS'], example: 'NVDA INS',
    async run(p, ctx) {
      if (ctx.sec.kind !== 'equity') throw new Error('INS covers companies that file with the SEC; ' + ctx.sec.display + ' is not one');
      p.loading('Reading the latest insider filings (Form 4)…');
      const d = await T.call('insiders', ctx.sec.symbol); if (!ctx.ok()) return;
      const mode = ctx.args.includes('ALL') ? 'ALL' : 'MKT';
      p.setOptions([{ label: 'Buys and sells', on: mode === 'MKT', run: () => ctx.redo('') }, { label: 'Everything', on: mode === 'ALL', run: () => ctx.redo('ALL') }, { label: 'HDS Holders', run: () => p.exec('HDS') }]);
      const rows = d.rows.filter(r => mode === 'ALL' || r.code === 'P' || r.code === 'S');
      const side = (label, x, cls) => el('span', null, label + ' ', el('b', { class: cls, text: `${x.count} trades · ${F.big(x.shares, 1)} shares · ${F.big(x.value, 1)}` }), span('g', ` by ${x.people} ${x.people === 1 ? 'person' : 'people'}`));
      p.setBody([
        el('div', { class: 'readout' }, el('span', null, el('b', { text: d.name })), side('Open-market buys', d.buys, 'up'), side('Sells', d.sells, 'down'), span('g', d.from ? `${F.isoDate(d.from)} to ${F.isoDate(d.to)} · last ${d.filings} filings` : '')),
        rows.length ? el('table', null, el('tr', null, el('th', { class: 'l', text: 'Date' }), el('th', { class: 'l', text: 'Insider' }), el('th', { class: 'l', text: 'Role' }), el('th', { class: 'l', text: 'Transaction' }), ['Shares', 'Price', 'Value', 'Held after'].map(h => el('th', { text: h })), el('th', { class: 'l', text: 'Plan' })),
          rows.map(r => el('tr', { class: 'click', onclick: () => T.open(r.url) }, el('td', { class: 'l', text: F.isoDate(r.date) }), el('td', { class: 'l w', text: r.owner }), el('td', { class: 'l g', text: (r.role || '').slice(0, 34) }),
            el('td', { class: 'l' }, span(r.code === 'P' ? 'up' : r.code === 'S' ? 'down' : 'g', r.what)), el('td', { text: F.num(r.shares, 0) }), el('td', { text: r.price ? F.num(r.price, 2) : '--' }), el('td', { text: r.value ? F.big(r.value, 1) : '--' }), el('td', { class: 'g', text: r.after != null ? F.big(r.after, 1) : '--' }),
            el('td', { class: 'l g', text: r.planned ? '10b5-1' : '' }))))
          : el('div', { class: 'note', text: mode === 'ALL' ? 'No share transactions in the latest insider filings.' : 'No open-market buys or sells in the latest insider filings. "Everything" also shows awards, option exercises and tax withholding.' })]);
      p.message('Source: SEC Form 4 filings · "10b5-1" marks trades made under a pre-arranged plan · click a row to open the filing' + (d.failed ? ` · ${d.failed} filings could not be read` : ''));
    },
  });
  register({
    code: 'HDS', title: 'Major Holders (5% and over)', group: 'Security', sec: true, alias: ['HOLDERS', 'OWN'], example: 'GME HDS',
    async run(p, ctx) {
      if (ctx.sec.kind !== 'equity') throw new Error('HDS covers companies that file with the SEC; ' + ctx.sec.display + ' is not one');
      p.loading('Reading ownership statements (Schedules 13D and 13G)…');
      const d = await T.call('holders', ctx.sec.symbol); if (!ctx.ok()) return;
      p.setOptions([{ label: 'INS Insiders', run: () => p.exec('INS') }, { label: 'CF 13D / 13G filings', run: () => p.exec('CF OWN') }]);
      p.setBody([
        el('div', { class: 'readout' }, el('span', null, el('b', { text: d.name })), el('span', null, 'Holders on file ', el('b', { class: 'y', text: String(d.rows.filter(r => !r.gone).length) })), span('g', `from ${d.looked} statements filed since 2025`)),
        d.rows.length ? el('table', null, el('tr', null, el('th', { class: 'l', text: 'Holder' }), ['% of class', 'Shares'].map(h => el('th', { text: h })), el('th', { class: 'l', text: 'Type' }), el('th', { class: 'l', text: 'Filed' }), el('th', { class: 'l', text: 'Class' })),
          d.rows.map(r => el('tr', { class: 'click', onclick: () => T.open(r.url) }, el('td', { class: 'l ' + (r.gone ? 'g' : 'w'), text: r.holder + (r.group > 0 ? `  (+${r.group} related)` : '') }),
            el('td', { class: r.gone ? 'g' : 'y', text: r.pct == null ? '--' : F.num(r.pct, 2) + '%' }), el('td', { text: r.shares == null ? '--' : F.big(r.shares, 1) }),
            el('td', { class: 'l' }, r.gone ? span('g', 'now under 5%') : r.activist ? span('down', '13D · may seek influence') : span('g', '13G · passive')), el('td', { class: 'l g', text: `${F.isoDate(r.filed)} ${r.form.replace('SCHEDULE ', '')}` }), el('td', { class: 'l g', text: (r.cls || '').slice(0, 30) }))))
          : el('div', { class: 'note', text: 'No holder has filed a structured 13D or 13G statement about this company since 2025.' + (d.older ? ` ${d.older} older statements are listed under CF.` : '') }),
        el('div', { class: 'note', text: 'Only investors above 5% of a share class must file these, so this is not the full shareholder list. Each line is that holder\'s latest statement and may be months old. For what a fund manager owns across all stocks, use FUND <name>.' })]);
      p.message('Source: SEC Schedules 13D and 13G (structured filings, 2025 onward) · click a row to open the statement');
    },
  });
  register({
    code: 'FUND', title: 'Fund Manager Holdings (13F)', group: 'Markets', alias: ['13F'], example: 'FUND BERKSHIRE HATHAWAY',
    async run(p, ctx) {
      const all = ctx.args[ctx.args.length - 1] === 'ALL'; const q = (all ? ctx.args.slice(0, -1) : ctx.args).join(' ');
      if (!q) throw new Error('Name a fund manager. Examples: FUND BERKSHIRE HATHAWAY · FUND SCION ASSET · FUND PERSHING SQUARE');
      p.loading('Reading the latest quarterly holdings report (13F)…');
      const d = await T.call('fund', q); if (!ctx.ok()) return;
      if (d.choices) { p.setBody([el('div', { class: 'note', text: `Several 13F filers match "${q}". Pick one:` }), el('table', null, el('tr', null, el('th', { class: 'l', text: 'Manager' }), el('th', { text: 'SEC number' })), d.choices.map(c => el('tr', { class: 'click', onclick: () => p.exec('FUND ' + c.cik) }, el('td', { class: 'l w', text: c.name }), el('td', { class: 'g', text: c.cik }))))]); return; }
      const chgCell = r => el('td', null, r.chg == null ? span('g', '--') : r.chg === 'NEW' ? span('up', 'NEW') : Math.abs(r.chg) < 0.05 ? span('g', 'same') : chg(r.chg, F.pct(r.chg, 1)));
      const rows = all ? d.rows : d.rows.slice(0, 50);
      p.setOptions([{ label: 'Top 50', on: !all, run: () => ctx.redo(String(d.cik)) }, { label: 'Top 150', on: all, run: () => ctx.redo(d.cik + ' ALL') }]);
      p.setBody([
        el('div', { class: 'readout' }, el('span', null, el('b', { text: d.name })), el('span', null, 'Holdings at ', el('b', { text: F.isoDate(d.period) })), el('span', null, 'Value ', el('b', { class: 'y', text: F.big(d.total) })), el('span', null, 'Positions ', el('b', { text: String(d.count) })), el('span', null, 'Top 10 ', el('b', { text: F.num(d.top10, 0) + '%' })), span('g', `filed ${F.isoDate(d.filed)}${d.prevPeriod ? ' · change vs ' + F.isoDate(d.prevPeriod) : ''}`)),
        el('table', null, el('tr', null, el('th', { text: '#' }), el('th', { class: 'l', text: 'Issuer' }), el('th', { class: 'l', text: 'Class' }), ['Value', '% of fund', 'Shares', 'Change in shares'].map(h => el('th', { text: h }))),
          rows.map((r, i) => el('tr', { class: 'click', title: 'CUSIP ' + r.cusip, onclick: () => p.exec('SECF ' + r.name.replace(/[^A-Z0-9 ]/gi, ' ').split(/\s+/).filter(Boolean).slice(0, 2).join(' ')) }, el('td', { class: 'g', text: i + 1 }), el('td', { class: 'l w', text: r.name + (r.pc ? `  [${r.pc.toUpperCase()} option]` : '') }), el('td', { class: 'l g', text: r.cls }),
            el('td', { text: F.big(r.value, 1) }), el('td', { class: 'y', text: F.num(r.pct, 1) + '%' }), el('td', { text: F.big(r.shares, 1) }), chgCell(r)))),
        d.exits.length ? el('div', { class: 'note', text: 'Sold out since the previous report: ' + d.exits.map(x => `${x.name}${x.pc ? ' ' + x.pc : ''} (${F.big(x.value, 0)})`).join(' · ') }) : null,
        el('div', { class: 'note', text: '13F reports list US-listed shares and options a manager held at the quarter end, filed up to 45 days later. They leave out cash, bonds, short positions and most foreign holdings. Click a row to look the company up.' })].filter(Boolean));
      p.message(`Source: SEC Form 13F, quarter ending ${F.isoDate(d.period)} · FUND <manager name or SEC number>`);
    },
  });

  // ================= security: CF =================
  const CF_FILTERS = [['ALL', 'All', null], ['PERIODIC', '10-K / 10-Q', ['10-K', '10-Q', '20-F', '40-F']], ['8K', '8-K', ['8-K', '6-K']], ['PROXY', 'Proxy', ['DEF', 'DEFA', 'PRE 14']], ['INSIDER', 'Insider (3/4/5)', ['3', '4', '5']], ['OWN', '13D / 13G', ['SC 13', 'SCHEDULE 13']]];
  register({
    code: 'CF', title: 'Company Filings', group: 'Security', sec: true, example: 'TSLA CF',
    async run(p, ctx) {
      const key = ctx.args[0] && CF_FILTERS.some(f => f[0] === ctx.args[0]) ? ctx.args[0] : 'ALL'; const flt = CF_FILTERS.find(f => f[0] === key);
      const d = await T.call('filings', ctx.sec.symbol, key === 'INSIDER' ? null : flt[2]);
      if (!ctx.ok()) return;
      let list = d.filings; if (key === 'INSIDER') list = list.filter(f => ['3', '4', '5', '3/A', '4/A', '5/A'].includes(f.form));
      p.setOptions(CF_FILTERS.map(f => ({ label: f[1], on: f[0] === key, run: () => ctx.redo(f[0]) })));
      p.setBody(el('table', null, el('tr', null, el('th', { class: 'l', text: 'Filed' }), el('th', { class: 'l', text: 'Form' }), el('th', { class: 'l', text: 'Period' }), el('th', { class: 'l', text: `Description · ${d.name}` })),
        list.map(f => el('tr', { class: 'click', onclick: () => T.open(f.url) }, el('td', { class: 'l', text: F.isoDate(f.date) }), el('td', { class: 'l y', text: f.form }), el('td', { class: 'l g', text: f.period ? F.isoDate(f.period) : '' }), el('td', { class: 'l', text: (f.desc || f.form) + (f.items ? `  [items ${f.items}]` : '') }))),
        list.length ? null : el('tr', null, el('td', { class: 'l g', colspan: 4, text: 'No filings of this type among the most recent filings' }))));
      p.message('Click a filing to open it on sec.gov in your browser');
    },
  });

  // ================= annual report changes =================
  register({
    code: 'KDIFF', title: 'Annual Report Changes (10-K)', group: 'Security', sec: true, alias: ['DIFF', 'TENK', 'ARC'], example: 'NVDA KDIFF',
    async run(p, ctx) {
      p.loading('Reading the two latest annual reports…');
      const d = await T.call('reportDiff', ctx.sec.symbol); if (!ctx.ok()) return;
      const want = ctx.args[0] || '1A'; const s = d.sections.find(x => x.key === want) || d.sections.find(x => x.key === '1A') || d.sections[0];
      p.setOptions(d.sections.map(x => ({ label: x.key + ' ' + x.title, on: x === s, run: () => ctx.redo(x.key) })));
      const CAP = 120; const more = (n) => n > CAP ? el('div', { class: 'note', text: (n - CAP) + ' more not shown. Open the report for the rest.' }) : null;
      const head = (t, n, c) => el('div', { class: 'kd-h ' + c, text: t + ' · ' + n });
      const grow = (s.newWords - s.oldWords) / s.oldWords * 100;
      p.setBody([
        el('div', { class: 'sub' }, el('span', { class: 'w', text: d.name }), el('span', { class: 'g', text: '  Item ' + s.key + ' ' + s.title + '  ' }),
          el('span', { class: 'g', text: 'FY ending ' }), el('span', { class: 'w', text: F.isoDate(d.cur.period) }), el('span', { class: 'g', text: ' against ' }), el('span', { class: 'w', text: F.isoDate(d.old.period) }),
          el('span', { class: 'g', text: '  Length ' }), el('span', { class: 'w', text: s.newWords.toLocaleString("en-US") + ' words' }), el('span', { class: grow >= 0 ? 'up' : 'dn', text: ' ' + (grow >= 0 ? '+' : '') + grow.toFixed(0) + '%' })),
        el('div', { class: 'kd' },
          head('New this year', s.added.length, 'up'), s.added.slice(0, CAP).map(t => el('p', { class: 'kd-a', text: t })), more(s.added.length),
          head('Reworded', s.changed.length, 'y'), s.changed.slice(0, CAP).map(c => c.segs
            ? el('p', { class: 'kd-c' }, c.segs.map(([t, w]) => el(t === '=' ? 'span' : t === '+' ? 'ins' : 'del', { text: w + ' ' })))
            : el('p', { class: 'kd-c' }, el('del', { text: c.old }), el('br'), el('ins', { text: c.text }))), more(s.changed.length),
          head('Dropped', s.removed.length, 'dn'), s.removed.slice(0, CAP).map(t => el('p', { class: 'kd-r', text: t })), more(s.removed.length)),
      ].filter(Boolean));
      p.setOptions(d.sections.map(x => ({ label: x.key + ' ' + x.title, on: x === s, run: () => ctx.redo(x.key) })).concat([{ label: 'Open new 10-K', run: () => T.open(d.cur.url) }, { label: 'Open old 10-K', run: () => T.open(d.old.url) }]));
      p.message('Source: SEC Form 10-K filed ' + F.isoDate(d.cur.filed) + ' and ' + F.isoDate(d.old.filed) + ' · green is new wording, red struck-through is last year’s');
    },
  });

  // ================= news =================
  function newsTable(p, items) {
    if (!items.length) return el('div', { class: 'note', text: 'No stories found' });
    return el('table', { class: 'news' }, items.map((n, k) => el('tr', { class: 'click', onclick: () => T.open(n.link) },
      el('td', { class: 'n', text: String(k + 1) }), el('td', { class: 't', text: n.time ? F.local(n.time) : '' }), n.topic ? el('td', { class: 'tp', text: n.topic }) : null, el('td', { class: 's', text: n.source }), el('td', { class: 'w', text: n.title }))));
  }
  const TOPICS = [['ALL', 'All'], ['TOP', 'Business'], ['WORLD', 'World'], ['TECH', 'Technology'], ['US', 'US'], ['SCIENCE', 'Science']];
  register({
    code: 'TOP', title: 'Top News', group: 'News', alias: ['N'], example: 'TOP',
    async run(p, ctx) {
      const topic = TOPICS.some(t => t[0] === ctx.args[0]) ? ctx.args[0] : 'ALL';
      const load = async () => { const items = await T.call('news', { topic }); if (!ctx.ok()) return; p.setBody(newsTable(p, items)); p.message(`${items.length} stories · updated ${F.local(Date.now())} · click to open in your browser`); };
      p.setOptions(TOPICS.map(t => ({ label: t[1], on: t[0] === topic, run: () => ctx.redo(t[0]) })));
      await load(); p.every(180000, load);
    },
  });
  register({
    code: 'NI', title: 'News Search', group: 'News', example: 'NI FEDERAL RESERVE',
    async run(p, ctx) {
      if (!ctx.args.length) throw new Error('NI needs words to search for. Example: NI FEDERAL RESERVE');
      const items = await T.call('news', { query: ctx.args.join(' ').toLowerCase() }); if (!ctx.ok()) return;
      p.setBody(newsTable(p, items)); p.message(`${items.length} stories for "${ctx.args.join(' ')}" from the last 14 days`);
    },
  });
  register({
    code: 'CN', title: 'Company News', group: 'Security', sec: true, example: 'NVDA CN',
    async run(p, ctx) {
      const q = await T.call('quote', ctx.sec.symbol).catch(() => null);
      const tick = ctx.sec.display.split(' ')[0];
      const name = q && q.name ? q.name.replace(/,? (Inc\.?|Corporation|Corp\.?|Incorporated|Company|plc|Ltd\.?|Holdings|N\.V\.|S\.A\.)$/i, '') : tick;
      const query = ctx.sec.kind === 'equity' ? `"${name}" OR "${tick} stock"` : name;
      const items = await T.call('news', { query }); if (!ctx.ok()) return;
      p.setBody(newsTable(p, items)); p.message(`${items.length} stories about ${name} from the last 14 days`);
    },
  });

  // ================= boards =================
  async function board(p, ctx, groups, dec) {
    const syms = groups.flatMap(g => g.rows.map(r => r[1]));
    const tbody = el('tbody');
    const table = el('table', { class: 'board' }, el('thead', null, el('tr', null, el('th', { class: 'l', text: 'Name' }), ['Last', 'Net Chg', '% Chg', 'Today', 'Day Low', 'Day High', '52W Low', '52W High', 'Time'].map(h => el('th', { text: h })))), tbody);
    const sparks = {};
    const paint = qs => {
      const by = Object.fromEntries(qs.map(q => [q.symbol.toUpperCase(), q]));
      put(tbody, ...groups.flatMap(g => [el('tr', { class: 'grp' }, el('td', { colspan: 10, text: g.name })),
        ...g.rows.map(([label, sym]) => {
          const q = by[sym.toUpperCase()] || {};
          if (q.error || q.price == null) return el('tr', null, el('td', { class: 'lab', text: label }), el('td', { class: 'l g', colspan: 9, text: q.error || 'no data' }));
          const d = dec != null ? dec : (q.type === 'CURRENCY' ? (q.price >= 50 ? 2 : 4) : 2); const sp = sparks[sym];
          return el('tr', { class: 'click', onclick: () => openSec(p, sym, 'GP') }, el('td', { class: 'lab', text: label }), el('td', { class: 'y', text: F.num(q.price, d) }), el('td', null, chg(q.change, F.signed(q.change, d))), el('td', null, chg(q.changePct, F.pct(q.changePct))),
            sp ? sparkCell(sp.points, sp.prevClose) : el('td'), el('td', { text: q.low ? F.num(q.low, d) : '--' }), el('td', { text: q.high ? F.num(q.high, d) : '--' }), el('td', { class: 'g', text: q.low52 ? F.num(q.low52, d) : '--' }), el('td', { class: 'g', text: F.num(q.high52, d) }), el('td', { class: 'g', text: F.clock(q.time, q.gmtoffset) }));
        })]));
    };
    const load = async () => { const qs = await T.call('quotes', syms); if (!ctx.ok()) return; paint(qs); p.message(`Updated ${F.local(Date.now())} · delayed quotes, times are exchange local · click a row for its chart`); return qs; };
    p.setBody(table);
    const first = await load();
    Promise.all(syms.map(s => T.call('spark', s).then(r => { sparks[s] = r; }).catch(() => {}))).then(() => { if (ctx.ok() && first) paint(first); });
    p.every(60000, load);
  }
  const WEI = [
    { name: 'AMERICAS', rows: [['S&P 500', '^GSPC'], ['Dow Jones Industrial', '^DJI'], ['Nasdaq Composite', '^IXIC'], ['Nasdaq 100', '^NDX'], ['Russell 2000', '^RUT'], ['CBOE Volatility (VIX)', '^VIX'], ['S&P/TSX Composite', '^GSPTSE'], ['Bovespa', '^BVSP'], ['IPC Mexico', '^MXX']] },
    { name: 'EUROPE, MIDDLE EAST & AFRICA', rows: [['Euro Stoxx 50', '^STOXX50E'], ['FTSE 100', '^FTSE'], ['DAX', '^GDAXI'], ['CAC 40', '^FCHI'], ['IBEX 35', '^IBEX'], ['FTSE MIB', 'FTSEMIB.MI'], ['SMI', '^SSMI'], ['AEX', '^AEX']] },
    { name: 'ASIA / PACIFIC', rows: [['Nikkei 225', '^N225'], ['Hang Seng', '^HSI'], ['Shanghai Composite', '000001.SS'], ['KOSPI', '^KS11'], ['S&P/ASX 200', '^AXJO'], ['Nifty 50', '^NSEI'], ['Taiwan Weighted', '^TWII'], ['Straits Times', '^STI']] },
  ];
  register({ code: 'WEI', title: 'World Equity Indices', group: 'Markets', example: 'WEI', run: (p, ctx) => board(p, ctx, WEI, 2) });
  const GLCO = [
    { name: 'ENERGY', rows: [['WTI Crude Oil', 'CL=F'], ['Brent Crude Oil', 'BZ=F'], ['Natural Gas', 'NG=F'], ['RBOB Gasoline', 'RB=F'], ['Heating Oil', 'HO=F']] },
    { name: 'METALS', rows: [['Gold', 'GC=F'], ['Silver', 'SI=F'], ['Copper', 'HG=F'], ['Platinum', 'PL=F'], ['Palladium', 'PA=F']] },
    { name: 'AGRICULTURE', rows: [['Corn', 'ZC=F'], ['Wheat', 'ZW=F'], ['Soybeans', 'ZS=F'], ['Coffee', 'KC=F'], ['Sugar', 'SB=F'], ['Cotton', 'CT=F'], ['Live Cattle', 'LE=F']] },
  ];
  register({ code: 'GLCO', title: 'Global Commodity Prices', group: 'Markets', alias: ['CMDTY', 'CMD'], example: 'GLCO', run: (p, ctx) => board(p, ctx, GLCO) });
  const FXM = ['USD', 'EUR', 'JPY', 'GBP', 'CHF', 'CAD', 'AUD'];
  const FXB = [
    { name: 'MAJORS', rows: [['EUR/USD', 'EURUSD=X'], ['USD/JPY', 'USDJPY=X'], ['GBP/USD', 'GBPUSD=X'], ['USD/CHF', 'USDCHF=X'], ['USD/CAD', 'USDCAD=X'], ['AUD/USD', 'AUDUSD=X'], ['NZD/USD', 'NZDUSD=X'], ['US Dollar Index', 'DX-Y.NYB']] },
    { name: 'ASIA & EMERGING', rows: [['USD/CNY', 'USDCNY=X'], ['USD/HKD', 'USDHKD=X'], ['USD/SGD', 'USDSGD=X'], ['USD/INR', 'USDINR=X'], ['USD/KRW', 'KRW=X'], ['USD/MXN', 'USDMXN=X'], ['USD/BRL', 'USDBRL=X'], ['USD/ZAR', 'USDZAR=X']] },
    { name: 'CRYPTO', rows: [['Bitcoin', 'BTC-USD'], ['Ethereum', 'ETH-USD'], ['Solana', 'SOL-USD']] },
  ];
  register({
    code: 'FXC', title: 'Currency Rates', group: 'Markets', alias: ['FX'], example: 'FXC',
    async run(p, ctx) {
      const host = el('div'); const matrixHost = el('div', { style: 'margin-top:10px' });
      const fake = { setBody: n => put(host, n), message: (...a) => p.message(...a), every: (...a) => p.every(...a), setSec: s => p.setSec(s), exec: (...a) => p.exec(...a) };
      p.setBody([host, matrixHost]);
      const matrix = async () => {
        const qs = await T.call('quotes', FXM.slice(1).map(c => `USD${c}=X`)); if (!ctx.ok()) return;
        const perUsd = { USD: 1 }; qs.forEach((q, i) => { perUsd[FXM[i + 1]] = q.price; });
        put(matrixHost, box('Cross Rates', 'units of the column currency per 1 of the row currency', el('table', { class: 'matrix' },
          el('tr', null, el('th', { text: '' }), FXM.map(c => el('th', { text: c }))),
          FXM.map(r => el('tr', null, el('td', { class: 'lab', text: r }), FXM.map(c => { if (r === c) return el('td', { class: 'self', text: '1' }); const v = perUsd[c] / perUsd[r]; return el('td', { text: Number.isFinite(v) ? F.num(v, v >= 50 ? 2 : 4) : '--' }); }))))));
      };
      await Promise.all([board(fake, ctx, FXB), matrix()]);
      p.every(60000, matrix);
    },
  });

  // ================= watchlist =================
  register({
    code: 'W', title: 'Watchlist Monitor', group: 'Markets', alias: ['MON'], example: 'W + NVDA',
    async run(p, ctx) {
      let s = await T.call('getSettings'); let list = s.watchlist.slice();
      const a = ctx.args;
      if (a[0] === '+' || a[0] === 'ADD') { for (const t of a.slice(1)) { const y = fromSymbol(t).symbol; if (!list.includes(y)) list.push(y); } await T.call('setSetting', 'watchlist', list); }
      else if (a[0] === '-' || a[0] === 'DEL' || a[0] === 'REMOVE') { const rm = a.slice(1).map(t => fromSymbol(t).symbol); list = list.filter(x => !rm.includes(x)); await T.call('setSetting', 'watchlist', list); }
      if (a.length) { p.history[p.history.length - 1] = 'W'; p.current = 'W'; }
      if (!ctx.ok()) return;
      if (!list.length) { p.setBody(el('div', { class: 'note', text: 'The watchlist is empty. Add securities with: W + AAPL MSFT' })); return; }
      const qs0 = await T.call('quotes', list); if (!ctx.ok()) return;
      const names = Object.fromEntries(qs0.map(q => [q.symbol, q.name]));
      await board(p, ctx, [{ name: 'WATCHLIST', rows: list.map(t => [`${t.padEnd(8)} ${(names[t] || '').slice(0, 30)}`, t]) }]);
      p.message('Add: W + TICKER    Remove: W - TICKER    Click a row for its chart');
    },
  });

  // ================= rates & macro =================
  register({
    code: 'GC', title: 'US Treasury Yield Curve', group: 'Macro', alias: ['YCRV', 'RATES'], example: 'GC',
    async run(p, ctx) {
      const d = await T.call('yieldCurve'); if (!ctx.ok()) return;
      const host = el('div', { class: 'chart-host' });
      const bp = (a, b) => (a != null && b != null ? (a - b) * 100 : null);
      const row = (label, vals, cls) => el('tr', null, el('td', { class: 'lab', text: label }), vals.map(v => el('td', { class: cls || '', text: v == null ? '--' : F.num(v, 2) })));
      const chgRow = (label, ref) => el('tr', { class: 'sub' }, el('td', { class: 'lab', text: label }), d.now.map((v, i) => { const x = bp(v, ref[i]); return el('td', null, chg(x, x == null ? '--' : F.signed(x, 0))); }));
      const spread = (a, b) => (d.now[a] != null && d.now[b] != null ? F.signed((d.now[a] - d.now[b]) * 100, 0) + ' bp' : '--');
      p.setBody([
        el('div', { class: 'readout' }, el('span', null, 'As of ', el('b', { text: F.date(d.asOf) })), el('span', null, '2s10s ', el('b', { text: spread(8, 4) })), el('span', null, '3m10y ', el('b', { text: spread(8, 1) })), el('span', null, '5s30s ', el('b', { text: spread(10, 6) }))),
        el('div', { class: 'legend' }, el('span', { class: 'w' }, el('i', { style: 'background:#f2f2f2' }), 'Current'), el('span', null, el('i', { style: `background:${C.amber}` }), '1 month ago'), el('span', { class: 'b' }, el('i', { style: 'background:#4aa8ff' }), '1 year ago')),
        host,
        el('div', { style: 'flex:none;margin-top:6px' }, el('table', null, el('tr', null, el('th', { class: 'l', text: 'Constant maturity yield, %' }), d.tenors.map(t => el('th', { text: t }))),
          row('Current', d.now, 'y'), chgRow('Change 1 day (bp)', d.d1), chgRow('Change 1 week (bp)', d.w1), chgRow('Change 1 month (bp)', d.m1), chgRow('Change 3 months (bp)', d.m3), chgRow('Change 1 year (bp)', d.y1),
          row('1 month ago', d.m1), row('1 year ago', d.y1))),
      ], true);
      p.chart(host, { labels: d.tenors, series: [{ name: '1Y ago', color: '#4aa8ff', values: d.y1, dashed: true }, { name: '1M ago', color: C.amber, values: d.m1 }, { name: 'Now', color: '#f2f2f2', values: d.now, dots: true, width: 2 }], percent: true });
      p.message('Source: FRED (US Treasury constant maturity series DGS1MO … DGS30), daily');
    },
  });
  register({
    code: 'ECO', title: 'US Economic Indicators', group: 'Macro', example: 'ECO',
    async run(p, ctx) {
      const groups = await T.call('eco'); if (!ctx.ok()) return;
      p.setBody(el('table', { class: 'eco' }, el('tr', null, el('th', { class: 'l', text: 'Indicator' }), ['Latest', 'Prior', 'Change', 'Trend (24 obs)', 'Period'].map(h => el('th', { text: h })), el('th', { class: 'l', text: 'FRED series' })),
        groups.flatMap(g => [el('tr', { class: 'grp' }, el('td', { colspan: 7, text: g.name })), ...g.items.map(it => it.error
          ? el('tr', null, el('td', { class: 'lab', text: it.label }), el('td', { class: 'l g', colspan: 6, text: it.error }))
          : el('tr', { class: 'click', onclick: () => p.exec('ECST ' + it.id) }, el('td', { class: 'lab', text: it.label }), el('td', { class: 'y', text: F.num(it.last, it.dec) + it.unit }), el('td', { text: F.num(it.prev, it.dec) + it.unit }),
            el('td', null, chg(it.last - it.prev, F.signed(it.last - it.prev, Math.max(it.dec, 1)))), sparkCell(it.hist), el('td', { class: 'g', text: F.date(it.date) }), el('td', { class: 'l b', text: it.id })))])));
      p.message('Source: FRED · click a row to chart the underlying series · any series: ECST <FRED id>');
    },
  });
  register({
    code: 'ECST', title: 'Economic Series Graph', group: 'Macro', alias: ['FRED'], example: 'ECST UNRATE',
    async run(p, ctx) {
      const yrs = { '1Y': 1, '5Y': 5, '10Y': 10, '25Y': 25, MAX: 80 };
      const id = ctx.args.find(a => !yrs[a]); const range = ctx.args.find(a => yrs[a]) || '10Y';
      if (!id) throw new Error('ECST needs a FRED series id. Examples: ECST UNRATE, ECST CPIAUCSL, ECST DGS10, ECST GDPC1');
      const d = await T.call('fred', id, yrs[range]); if (!ctx.ok()) return;
      if (!d.points.length) throw new Error(`FRED series ${d.id} has no observations in this range`);
      p.setOptions(Object.keys(yrs).map(r => ({ label: r, on: r === range, run: () => ctx.redo(`${id} ${r}`) })));
      const v = d.points.map(x => x.v); const n = v.length; const readout = el('div', { class: 'readout' });
      const paint = i => { const k = i < 0 ? n - 1 : i; const prev = k > 0 ? v[k - 1] : null; put(readout, el('span', null, d.id + ' ', el('b', { class: 'y', text: F.num(v[k], Math.abs(v[k]) >= 1000 ? 1 : 2) })), el('span', null, 'Date ', el('b', { text: F.date(d.points[k].t) })), prev != null ? el('span', null, 'Chg ', el('b', { class: F.cls(v[k] - prev), text: F.signed(v[k] - prev, 2) })) : null, el('span', null, 'High ', el('b', { text: F.num(Math.max(...v), 2) })), el('span', null, 'Low ', el('b', { text: F.num(Math.min(...v), 2) })), el('span', null, 'Avg ', el('b', { text: F.num(v.reduce((a, b) => a + b, 0) / n, 2) })), span('g', `${n} observations`)); };
      const host = el('div', { class: 'chart-host' });
      p.setBody([readout, host], true); paint(-1);
      p.chart(host, { times: d.points.map(x => x.t), series: [{ name: d.id, color: C.amber, values: v, fill: 'rgba(255,160,40,0.18)' }], onHover: paint, zeroLine: Math.min(...v) < 0 });
      p.message('Source: FRED, Federal Reserve Bank of St. Louis');
    },
  });

  register({
    code: 'ECAL', title: 'Economic Release Calendar', group: 'Macro', alias: ['CAL'], example: 'ECAL',
    async run(p, ctx) {
      const all = ctx.args.includes('ALL'); const days = +(ctx.args.find(a => /^\d+$/.test(a)) || 14);
      const d = await T.call('econCalendar', days); if (!ctx.ok()) return;
      p.setOptions([{ label: 'Major', on: !all, run: () => ctx.redo(String(days)) }, { label: 'All releases', on: all, run: () => ctx.redo(days + ' ALL') }, { label: '7 days', on: days === 7, run: () => ctx.redo('7' + (all ? ' ALL' : '')) }, { label: '14 days', on: days === 14, run: () => ctx.redo('14' + (all ? ' ALL' : '')) }, { label: '30 days', on: days === 30, run: () => ctx.redo('30' + (all ? ' ALL' : '')) }]);
      const items = d.items.filter(x => all || x.major); const today = new Date().toISOString().slice(0, 10);
      const dow = s => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(s + 'T12:00:00Z').getUTCDay()];
      const rows = []; let last = '';
      for (const x of items) { if (x.date !== last) { rows.push(el('tr', { class: 'grp' }, el('td', { colspan: 3, text: `${dow(x.date).toUpperCase()} ${F.isoDate(x.date)}${x.date === today ? '  —  TODAY' : ''}` }))); last = x.date; }
        rows.push(el('tr', null, el('td', { class: 'lab', text: x.what || '' }), el('td', { class: 'l ' + (x.major ? 'w' : 'g'), text: x.name }), el('td', { class: 'g', text: 'release ' + x.id }))); }
      p.setBody(items.length ? el('table', null, el('tr', null, el('th', { class: 'l', text: 'What' }), el('th', { class: 'l', text: 'Release' }), el('th', { text: 'FRED id' })), rows) : el('div', { class: 'note', text: 'No ' + (all ? '' : 'major ') + 'releases are scheduled in this period.' }));
      p.message(`${items.length} of ${d.items.length} scheduled releases, ${F.isoDate(d.from)} to ${F.isoDate(d.to)} · source: FRED release calendar (dates only; times and forecasts are not in it)`);
    },
  });
  const wbFmt = (k, v) => (v == null ? '--' : k === 'gdp' ? F.big(v, 2) : k === 'pop' ? F.big(v, 1) : F.num(v, 1));
  register({
    code: 'WECO', title: 'World Economies', group: 'Macro', alias: ['WORLD'], example: 'WECO DEU',
    async run(p, ctx) {
      const iso = ctx.args.find(a => /^[A-Z]{3}$/.test(a));
      p.loading('Loading World Bank figures (can take half a minute the first time each day)…');
      if (!iso) {
        const d = await T.call('worldEco'); if (!ctx.ok()) return;
        const cell = (c, k, color) => { const x = c[k]; if (!x) return el('td', null, span('g', '--')); const prev = c[k + 'Prev']; return el('td', { title: 'year ' + x.year }, color ? span(x.value < 0 ? 'down' : 'w', wbFmt(k, x.value)) : wbFmt(k, x.value), ' ', k === 'gdp' || k === 'pop' || prev == null ? '' : span('g', x.value > prev ? '▲' : x.value < prev ? '▼' : '')); };
        p.setBody(el('table', { class: 'board' }, el('thead', null, el('tr', null, el('th', { class: 'l', text: 'Country' }), d.indicators.map(i => el('th', { text: i[1] })), el('th', { text: 'Year' }))),
          el('tbody', null, d.rows.map(c => el('tr', { class: 'click', onclick: () => p.exec('WECO ' + c.iso) }, el('td', { class: 'lab', text: `${c.iso}  ${c.name}` }), cell(c, 'gdp'), cell(c, 'growth', true), cell(c, 'cpi', true), cell(c, 'unemp'), cell(c, 'ca', true), cell(c, 'pop'), el('td', { class: 'g', text: c.growth ? c.growth.year : '' }))))));
        p.message('Source: World Bank open data · yearly figures, latest available year (arrows compare with the year before) · click a country, or WECO <three-letter code>');
        return;
      }
      const d = await T.call('worldEco', iso); if (!ctx.ok()) return;
      const pick = ctx.args.find(a => d.series.some(s => s.key.toUpperCase() === a)) || 'GROWTH';
      const sr = d.series.find(s => s.key.toUpperCase() === pick);
      p.setOptions([...d.series.map(s => ({ label: s.label, on: s === sr, run: () => ctx.redo(`${iso} ${s.key.toUpperCase()}`) })), { label: 'All countries', run: () => p.exec('WECO') }]);
      const years = [...new Set(d.series.flatMap(s => s.points.map(x => x[0])))].sort().slice(-20);
      const host = el('div', { class: 'chart-host' });
      p.setBody([el('div', { class: 'readout' }, el('span', null, el('b', { text: d.name })), el('span', null, sr.label + ' ', el('b', { class: 'y', text: sr.points.length ? wbFmt(sr.key, sr.points[sr.points.length - 1][1]) : '--' })), span('g', sr.points.length ? 'year ' + sr.points[sr.points.length - 1][0] : '')), host,
        el('div', { style: 'flex:none;margin-top:6px;overflow:auto' }, el('table', null, el('tr', null, el('th', { class: 'l', text: d.name }), years.map(y => el('th', { text: String(y) }))),
          d.series.map(s => { const m = new Map(s.points); return el('tr', { class: 'click' + (s === sr ? ' sel' : ''), onclick: () => ctx.redo(`${iso} ${s.key.toUpperCase()}`) }, el('td', { class: 'lab', text: s.label }), years.map(y => el('td', null, m.get(y) == null ? span('g', '--') : span(m.get(y) < 0 ? 'down' : 'w', wbFmt(s.key, m.get(y)))))); })))], true);
      if (sr.points.length > 1) p.chart(host, { times: sr.points.map(x => Date.UTC(x[0], 6, 1)), series: [{ name: sr.label, color: C.amber, values: sr.points.map(x => x[1]), fill: 'rgba(255,160,40,0.18)' }], zeroLine: sr.points.some(x => x[1] < 0) });
      p.message('Source: World Bank open data · yearly figures');
    },
  });

  // ================= compare =================
  register({
    code: 'COMP', title: 'Comparative Returns', group: 'Markets', example: 'COMP AAPL MSFT SPX 5Y',
    async run(p, ctx) {
      const R = ['1M', '3M', '6M', 'YTD', '1Y', '5Y', 'MAX']; const range = ctx.args.find(a => R.includes(a)) || '1Y';
      const names = ctx.args.filter(a => !R.includes(a));
      let secs = names.map(n => (window.M.INDEX[n] ? fromSymbol(window.M.INDEX[n]) : fromSymbol(n)));
      if (p.sec && !secs.some(s => s.symbol === p.sec.symbol)) secs.unshift(p.sec);
      if (secs.length === 1) secs.push(fromSymbol('^GSPC'));
      if (!secs.length) throw new Error('COMP needs securities to compare. Example: COMP AAPL MSFT SPX');
      secs = secs.slice(0, 8);
      const data = await Promise.all(secs.map(s => T.call('chart', s.symbol, range).catch(e => ({ error: e.message })))); if (!ctx.ok()) return;
      const good = secs.map((s, i) => ({ s, d: data[i] })).filter(x => !x.d.error && x.d.bars.length > 1);
      if (!good.length) throw new Error('No price history found for these securities');
      p.setOptions(R.map(r => ({ label: r, on: r === range, run: () => ctx.redo([...names, r].join(' ')) })));
      const key = t => new Date(t).toISOString().slice(0, 10);
      const times = good[0].d.bars.map(b => b.t);
      const series = good.map((x, k) => { const m = new Map(x.d.bars.map(b => [key(b.t), b.c])); let base = null, last = null; const values = times.map(t => { const c = m.get(key(t)); if (c != null) { if (base == null) base = c; last = c; } return base != null && last != null ? (last / base - 1) * 100 : null; }); return { name: x.s.display.replace(/ US Equity| Equity/, ''), color: Charts.COLORS.series[k], values }; });
      const legend = el('div', { class: 'legend' });
      const paint = i => put(legend, ...series.map(sr => { const v = sr.values[i < 0 ? times.length - 1 : i]; return el('span', { style: `color:${sr.color}` }, el('i', { style: `background:${sr.color}` }), `${sr.name} `, el('b', { text: F.pct(v, 1) })); }), span('g', i < 0 ? `total return over ${range}, price only` : F.date(times[i])));
      const host = el('div', { class: 'chart-host' });
      p.setBody([legend, host], true); paint(-1);
      p.chart(host, { times, series, percent: true, zeroLine: true, onHover: paint });
      const bad = secs.filter((s, i) => data[i].error).map(s => s.display); if (bad.length) p.message('No data for: ' + bad.join(', '), true);
    },
  });

  // ================= screener / peers =================
  const SCR_FIELDS = [['REV', 'Revenue'], ['NI', 'Net income'], ['REVG', 'Revenue growth %'], ['NIG', 'Net income growth %'], ['GM', 'Gross margin %'], ['OPM', 'Operating margin %'], ['NM', 'Net margin %'], ['FCFM', 'FCF margin %'], ['ROE', 'Return on equity %'], ['ROA', 'Return on assets %'], ['DE', 'LT debt / equity'], ['EPS', 'EPS diluted'], ['FCF', 'Free cash flow'],
    ['MCAP', 'Market cap *'], ['PE', 'Price / earnings *'], ['PS', 'Price / sales *'], ['PB', 'Price / book *'], ['FCFY', 'FCF yield % *']];
  const SCR_PRESETS = [['Quality', 'ROE>20 NM>15 REVG>5 DE<1 REV>1B SORT ROE'], ['Growth', 'REVG>25 NM>0 REV>500M SORT REVG'], ['Value', 'PE<15 ROE>12 REV>1B SORT PE ASC'], ['Cash machines', 'FCFM>20 REV>1B SORT FCFM'], ['Largest', 'REV>100M']];
  const mult = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 };
  const pctCell = v => el('td', null, v == null ? span('g', '--') : span(v < 0 ? 'down' : 'w', F.num(v, Math.abs(v) >= 1000 ? 0 : 1)));
  const xCell = (v, dec = 1) => el('td', null, v == null ? span('g', '--') : F.num(v, dec));
  function companyTable(p, rows, { mark, footer } = {}) {
    const head = ['Rev', 'Rev gr%', 'Gross%', 'Oper%', 'Net%', 'ROE%', 'D/E', 'FCF%', 'Price', 'Mkt cap', 'P/E', 'P/S', 'P/B', 'FCF yld%'];
    return el('table', { class: 'fa' }, el('tr', null, el('th', { class: 'l', text: 'Ticker' }), el('th', { class: 'l', text: 'Company' }), el('th', { text: 'FY end' }), head.map(h => el('th', { text: h }))),
      rows.map(m => el('tr', { class: 'click' + (mark && m.symbol === mark ? ' sel' : ''), onclick: () => openSec(p, m.symbol) },
        el('td', { class: 'l y', text: m.symbol }), el('td', { class: 'l', text: (m.name || '').slice(0, 30) }), el('td', { class: 'g', text: m.fy ? F.isoDate(m.fy) : '' }),
        el('td', { text: F.big(m.REV, 1) }), pctCell(m.REVG), pctCell(m.GM), pctCell(m.OPM), pctCell(m.NM), pctCell(m.ROE), xCell(m.DE, 2), pctCell(m.FCFM),
        el('td', { class: 'y', text: m.price == null ? '--' : F.num(m.price, 2) }), el('td', { text: F.big(m.MCAP, 1) }), xCell(m.PE), xCell(m.PS), xCell(m.PB), pctCell(m.FCFY))), footer || null);
  }
  register({
    code: 'EQS', title: 'Equity Screening', group: 'Markets', alias: ['SCREEN', 'SCR'], example: 'EQS ROE>20 NM>15 REVG>10',
    async run(p, ctx) {
      const text = ctx.args.join(' ');
      const filters = []; let m; const re = /([A-Z]+)\s*(>=|<=|>|<)\s*(-?[\d.]+)\s*([KMBT])?%?/g;
      while ((m = re.exec(text))) { if (!SCR_FIELDS.some(f => f[0] === m[1])) throw new Error(`${m[1]} is not a screening field. Fields: ${SCR_FIELDS.map(f => f[0]).join(' ')}`); filters.push([m[1], m[2], +m[3] * (mult[m[4]] || 1)]); }
      const sm = /\bSORT\s+([A-Z]+)(\s+ASC)?/.exec(text); const sic = (/\bSIC\s+(\d{3,4})/.exec(text) || [])[1];
      if (!filters.some(f => f[0] === 'REV' || f[0] === 'MCAP') && !sic) filters.push(['REV', '>', 1e8]); // keeps shells and micro-caps out unless asked for
      p.setOptions(SCR_PRESETS.map(([label, cmd]) => ({ label, run: () => p.exec('EQS ' + cmd) })));
      p.loading('Loading figures for every SEC filer (a few seconds the first time each day)…');
      const d = await T.call('screen', { filters, sort: sm && sm[1], asc: !!(sm && sm[2]), sic }); if (!ctx.ok()) return;
      const crit = d.filters.map(f => `${f[0]} ${f[1]} ${Math.abs(f[2]) >= 1e6 ? F.big(f[2], 0) : f[2]}`).join('   ');
      const legend = el('div', { class: 'note', text: 'Fields: ' + SCR_FIELDS.map(f => `${f[0]} ${f[1]}`).join(' · ') + '.  Add SORT <field> [ASC], SIC <code> for one industry. Example: EQS ROE>20 NM>15 REVG>10 SORT ROE.  * price fields are checked only on the ' + 200 + ' largest matches.' });
      p.setBody([
        el('div', { class: 'readout' }, el('span', null, 'Criteria ', el('b', { text: crit || 'none' })), d.sic ? el('span', null, 'Industry ', el('b', { text: 'SIC ' + d.sic })) : null, el('span', null, 'Matches ', el('b', { class: 'y', text: String(d.total) })), el('span', null, 'of ', el('b', { text: F.num(d.universe, 0) }), ' companies'),
          el('span', { class: 'g', text: 'sorted by ' + (d.sort ? d.sort + (d.asc ? ' ascending' : ' descending') : 'size') })),
        el('div', { style: 'flex:1;overflow:auto;min-height:0' }, d.rows.length ? companyTable(p, d.rows) : el('div', { class: 'note', text: 'No company passes every test. Loosen a criterion.' })), legend], true);
      p.message(`Showing ${d.rows.length} of ${d.total}${d.checked ? ` · price tests ran on the ${d.checked} largest of ${d.fundMatches} fundamental matches` : ''} · latest fiscal year from SEC filings, delayed prices · click a row to open it`);
    },
  });
  register({
    code: 'RV', title: 'Relative Valuation (Peers)', group: 'Security', sec: true, alias: ['PEERS'], example: 'NVDA RV',
    async run(p, ctx) {
      if (ctx.sec.kind !== 'equity') throw new Error('RV compares companies that file with the SEC; ' + ctx.sec.display + ' is not one');
      p.loading('Finding companies in the same industry…');
      const d = await T.call('peers', ctx.sec.symbol); if (!ctx.ok()) return;
      const md = d.median;
      const medRow = el('tr', { class: 'sub' }, el('td', { class: 'l g', text: 'MEDIAN' }), el('td', { class: 'l g', text: 'of the companies shown' }), el('td'), el('td'), pctCell(md.REVG), pctCell(md.GM), pctCell(md.OPM), pctCell(md.NM), pctCell(md.ROE), xCell(md.DE, 2), el('td'), el('td'), el('td', { text: F.big(md.MCAP, 1) }), xCell(md.PE), xCell(md.PS), xCell(md.PB), pctCell(md.FCFY));
      const me = d.rows.find(r => r.symbol === d.symbol);
      const vs = (label, k, dec = 1, suffix = 'x') => { if (!me || me[k] == null || md[k] == null) return null; const diff = (me[k] / md[k] - 1) * 100; return el('span', null, label + ' ', el('b', { text: F.num(me[k], dec) + suffix }), ' vs ', F.num(md[k], dec) + suffix, ' ', span(F.cls(diff), '(' + F.pct(diff, 0) + ')')); };
      p.setOptions([{ label: 'Screen this industry', run: () => p.exec(`EQS SIC ${d.sic}`) }, { label: 'COMP returns', run: () => p.exec('COMP ' + d.rows.filter(r => r.symbol !== d.symbol).slice(0, 5).map(r => r.symbol).join(' ') + ' 1Y') }]);
      p.setBody([
        el('div', { class: 'readout' }, el('span', null, 'Industry ', el('b', { text: `${d.industry} (SIC ${d.sic})` })), el('span', null, el('b', { text: String(d.inIndustry) }), ' filers with figures'), vs('P/E', 'PE'), vs('P/S', 'PS'), vs('Net margin', 'NM', 1, '%'), vs('ROE', 'ROE', 1, '%')),
        el('div', { style: 'flex:1;overflow:auto;min-height:0' }, companyTable(p, d.rows, { mark: d.symbol, footer: medRow })),
        d.covered ? null : el('div', { class: 'note', text: `${d.name} itself has no US-GAAP figures in the SEC screening data (foreign filers are not in it), so only its peers are shown.` })].filter(Boolean), true);
      p.message('The 15 largest SEC filers with the same industry code · latest fiscal year, delayed prices · click a row to open it');
    },
  });

  // ================= search / settings / help =================
  register({
    code: 'SECF', title: 'Security Finder', group: 'System', alias: ['FIND', 'SEARCH'], example: 'SECF MICRO',
    async run(p, ctx) {
      if (!ctx.args.length) throw new Error('SECF needs a name or ticker. Example: SECF MICRO');
      const res = await T.call('search', ctx.args.join(' ')); if (!ctx.ok()) return;
      if (!res.length) { p.setBody(el('div', { class: 'note', text: `No US filer matches "${ctx.args.join(' ')}". Indices, currencies, futures and foreign listings can still be loaded by symbol, e.g. SPX INDEX, EURUSD CURNCY, CL1 COMDTY, VOD.L` })); return; }
      p.setBody(el('table', null, el('tr', null, el('th', { class: 'l', text: 'Ticker' }), el('th', { class: 'l', text: 'Company (SEC filer list)' })),
        res.map(r => el('tr', { class: 'click', onclick: () => openSec(p, r.symbol) }, el('td', { class: 'l y', text: r.symbol }), el('td', { class: 'l', text: r.name })))));
    },
  });
  register({
    code: 'SET', title: 'Settings', group: 'System', example: 'SET EMAIL you@example.com',
    async run(p, ctx) {
      if (ctx.args[0] === 'EMAIL') { const v = (ctx.args[1] || '').toLowerCase(); if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new Error('That does not look like an email address'); await T.call('setSetting', 'contactEmail', v === 'none' ? '' : v); }
      if (ctx.args[0] === 'STATS' && ['ON', 'OFF'].includes(ctx.args[1])) await T.call('setSetting', 'statsOff', ctx.args[1] === 'OFF');
      if (ctx.args[0] === 'KEY') {
        // keys are case-sensitive, so read the key from the text as typed; then drop it from the screen's history
        const m = /^\s*SET\s+KEY\s+(\S+)(?:\s+(\S+))?\s*$/i.exec(ctx.raw || ''); if (!m) throw new Error('Use: SET KEY FINNHUB <key> or SET KEY FRED <key>. SET KEY FINNHUB NONE removes one.');
        await T.call('setKey', m[1], !m[2] || /^none$/i.test(m[2]) ? '' : m[2]);
        p.history[p.history.length - 1] = 'SET'; p.current = 'SET'; p.setTitle('SET', 'Settings');
      }
      const s = await T.call('getSettings'); const st = await T.call('statsInfo').catch(() => null); const ki = await T.call('keysInfo').catch(() => null); if (!ctx.ok()) return;
      const keyText = k => (!ki || !ki[k].set ? span('g', 'not set') : ki[k].ok ? span('up', 'set and working') : span('down', 'set, but ' + (ki[k].error || 'not working')));
      const statsText = !st ? 'unknown' : st.byFlag ? 'off (started with --no-stats)' : st.enabled ? 'on' : 'off';
      p.setBody([box('Settings', null, kv([['SEC contact address', s.contactEmail || span('g', 'not set')], ['Watchlist', s.watchlist.join(' ')], ['Usage count', span(st && st.enabled ? 'up' : 'g', statsText)], st && st.total ? ['Commands run, everyone', F.num(st.total.commands, 0)] : null,
        ['Finnhub key (real-time US quotes)', keyText('finnhub')], ['FRED key (release calendar, ECAL)', keyText('fred')]])),
        el('div', { class: 'note', text: 'Optional free keys — SET KEY FINNHUB <key>: real-time US stock quotes from finnhub.io (free account, 60 requests a minute; beyond that Meridian Terminal falls back to delayed prices). SET KEY FRED <key>: the economic release calendar (ECAL), from fred.stlouisfed.org. Keys are stored only on this computer, sent only to the service they belong to, and never shown again. SET KEY <name> NONE removes one. Crypto prices are real time from Coinbase without any key.' }),
        el('div', { class: 'note', text: 'Usage count — the one thing Meridian Terminal sends out: how many commands were run, as a number added to a shared total, plus a single count the first time it starts on a computer. No tickers, watchlist, names or anything identifying. SET STATS OFF turns it off; SET STATS ON turns it back on.' }),
        el('div', { class: 'note', text: 'SET EMAIL <address> — the SEC asks automated clients to name a contact in their requests. If company lookups say a filer number is unknown, set this once. It is stored only on this Mac and sent only to sec.gov. SET EMAIL NONE clears it.' }),
        el('div', { class: 'note', text: 'Watchlist: W + TICKER adds, W - TICKER removes.' })]);
    },
  });
  register({
    code: 'UPDATE', title: 'Software Update', group: 'System', alias: ['UPD'], example: 'UPDATE',
    async run(p, ctx) {
      const u = await T.call('updateInfo', true); if (!ctx.ok()) return;
      if (u.web) { p.setBody(el('div', { class: 'note', text: `Web version ${u.current}. It is updated on the computer that serves it: npm run update in its folder, then restart the service.` })); return; }
      const status = el('div', { class: 'note' });
      if (u.error) status.textContent = u.error;
      else if (!u.newer) status.textContent = 'You have the newest version.';
      else { status.style.color = '#f2f2f2'; status.textContent = `Version ${u.latest} is available. ${u.how}`; }
      p.setOptions([{ label: 'See what changed', run: () => T.open(u.page) }]);
      p.setBody([box('Meridian Terminal', null, kv([['Installed version', u.current], ['Newest version', u.latest || span('g', 'unknown')]])), status,
        el('div', { class: 'note', text: 'Updating changes only the program. Your settings and watchlist are kept in a separate folder and are not touched.' })]);
    },
  });
  register({
    code: 'HELP', title: 'Function List', group: 'System', alias: ['MENU', 'H'], example: 'HELP',
    async run(p) {
      const groups = ['Security', 'Markets', 'Macro', 'News', 'System'];
      const rows = groups.flatMap(g => [el('tr', { class: 'grp' }, el('td', { colspan: 3, text: g.toUpperCase() + (g === 'Security' ? '  —  load a security first, or type it in front: AAPL GP' : '') })),
        ...window.M.ORDER.filter(f => f.group === g).map(f => el('tr', { class: 'click', onclick: () => { if (f.sec && !p.sec) { p.input.value = f.example; p.input.focus(); } else p.exec(['NI', 'ECST', 'SECF', 'COMP', 'EQS', 'FUND'].includes(f.code) ? f.example : f.code); } },
          el('td', { class: 'k', text: f.code + (f.alias && f.alias.length ? '  (' + f.alias.join(', ') + ')' : '') }), el('td', { class: 'w', text: f.title }), el('td', { class: 'e', text: 'e.g. ' + f.example })))]);
      const ver = el('span', { text: '' });
      T.call('updateInfo').then(u => { if (u && u.current) ver.textContent = 'Version ' + u.current; }).catch(() => {});
      p.setBody([el('div', { class: 'banner' }, el('img', { src: 'logo.svg', alt: '' }), el('div', null, el('div', { class: 'wm', text: 'MERIDIAN TERMINAL' }), el('div', { class: 'tag' }, ver))),
        el('table', { class: 'help' }, rows),
        el('div', { class: 'note', text: 'Securities: AAPL · AAPL US EQUITY · BRK/B · SPX INDEX (INDU, CCMP, NDX, RTY, VIX, UKX, DAX, NKY, HSI…) · EURUSD CURNCY · JPY CURNCY · XBT CURNCY · CL1 COMDTY (CO1, NG1, GC1, SI1, HG1…) · foreign listings by exchange suffix: VOD.L, 7203.T, SAP.DE' }),
        el('div', { class: 'note', text: 'Keys: Enter = GO · Esc = back · a number + Enter picks a numbered option on the screen · Tab completes a suggestion · Up/Down recalls commands · PageUp/PageDown scroll · Cmd+1…4 switch panel · Cmd+G shows all four panels.' }),
        el('div', { class: 'note', text: 'A ticker that is also a function code (CF, ON, W…) loads as a security when followed by US or EQUITY: CF US EQUITY.' })]);
    },
  });
})();
