const d = require('../data.js');
const os = require('os'), path = require('path'), fs = require('fs');
d.init(fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-test-')));
const f = (n, dp = 2) => (n == null ? 'null' : Number(n).toFixed(dp));
(async () => {
  const run = async (name, fn) => { try { console.log('OK  ', name, await fn()); } catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; } };
  await run('quote AAPL', async () => { const q = await d.quote('AAPL'); return `${q.name} ${q.price} chg ${f(q.change)} (${f(q.changePct)}%) prev ${q.prevClose} 52w ${q.low52}-${q.high52}`; });
  await run('quotes idx', async () => (await d.quotes(['^GSPC', 'EURUSD=X', 'CL=F', 'BTC-USD', 'NOPE123'])).map(q => q.error ? `${q.symbol}:ERR ${q.error}` : `${q.symbol}:${q.price}(${f(q.changePct)}%)`).join(' '));
  await run('chart 1Y', async () => { const c = await d.chart('MSFT', '1Y'); return `${c.bars.length} bars, divs ${c.dividends.length}, last ${JSON.stringify(c.bars.at(-1))}`; });
  await run('chart 1D', async () => { const c = await d.chart('MSFT', '1D'); return `${c.bars.length} bars intraday=${c.intraday} prev ${c.prevClose}`; });
  await run('perf', async () => JSON.stringify(await d.performance('AAPL'), (k, v) => typeof v === 'number' ? +v.toFixed(2) : v));
  await run('fred', async () => { const s = await d.fred('UNRATE', 2); return `${s.points.length} pts last ${JSON.stringify(s.points.at(-1))}`; });
  await run('fred bad', async () => { try { await d.fred('NOTASERIES123'); return 'no error?!'; } catch (e) { return 'error as expected: ' + e.message; } });
  await run('curve', async () => { const c = await d.yieldCurve(); return `${new Date(c.asOf).toISOString().slice(0, 10)} now ${c.now.join(',')} y1 ${c.y1.join(',')}`; });
  await run('eco', async () => (await d.eco()).map(g => g.name + ': ' + g.items.map(i => i.error ? `${i.id} ERR ${i.error}` : `${i.id}=${f(i.last, i.dec)}`).join(' ')).join('\n     '));
  await run('news top', async () => { const n = await d.news({}); return `${n.length} items; ${n[0].source}: ${n[0].title.slice(0, 60)} @${new Date(n[0].time).toISOString()}`; });
  await run('news q', async () => { const n = await d.news({ query: 'NVDA stock' }); return `${n.length} items; ${n[0].title.slice(0, 60)}`; });
  await run('profile', async () => JSON.stringify(await d.profile('AAPL')));
  await run('filings', async () => { const x = await d.filings('AAPL', ['10-K', '10-Q']); return `${x.filings.length}; ${JSON.stringify(x.filings[0])}`; });
  for (const t of ['AAPL', 'JPM', 'GOOGL', 'BRK-B']) {
    await run('fin A ' + t, async () => { const x = await d.financials(t, 'A'); return `${x.periods.slice(-3).join(' ')} | ` + [...x.IS, ...x.BS, ...x.CF].map(r => `${r.label}=${r.values.at(-1) == null ? '-' : (Math.abs(r.values.at(-1)) > 1e6 ? (r.values.at(-1) / 1e9).toFixed(1) + 'B' : r.values.at(-1))}`).join('; '); });
    await run('fin Q ' + t, async () => { const x = await d.financials(t, 'Q'); return `${x.periods.slice(-5).join(' ')} | rev ${x.IS[0].values.slice(-5).map(v => v == null ? '-' : (v / 1e9).toFixed(1)).join(',')} eps ${x.IS.find(r => r.label === 'EPS Diluted').values.slice(-5).map(v => f(v)).join(',')}`; });
    await run('stats ' + t, async () => { const k = await d.keyStats(t); return `shares ${(k.shares / 1e9).toFixed(2)}B revTTM ${(k.revenueTTM / 1e9).toFixed(1)}B niTTM ${(k.netIncomeTTM / 1e9).toFixed(1)}B epsTTM ${f(k.epsTTM)} fcf ${k.fcfTTM == null ? '-' : (k.fcfTTM / 1e9).toFixed(1)} roe ${f(k.roe)} gm ${f(k.grossMargin)}`; });
  }
  await run('split adj', async () => { const x = await d.financials('AAPL', 'A'); const i = x.periods.findIndex(p => p.startsWith('2013')); const eps = x.IS.find(r => r.label === 'EPS Diluted').values[i]; if (!(eps > 1 && eps < 2)) throw new Error('FY2013 EPS should be about 1.42 after the 7:1 and 4:1 splits, got ' + eps); return `FY2013 EPS ${f(eps)} adjusted=${x.splitAdjusted} periods=${x.periods.length} ttm=${!!x.ttm}`; });
  await run('ifrs TSM', async () => { const x = await d.financials('TSM', 'A'); if (x.basis !== 'IFRS') throw new Error('expected IFRS, got ' + x.basis); return `${x.basis} ${x.currency} ${x.periods.length} years, revenue ${(x.IS[0].values.at(-1) / 1e9).toFixed(0)}B`; });
  await run('dividends KO', async () => { const x = await d.dividends('KO'); if (x.years.length < 30) throw new Error('dividend history is cut short: ' + x.years.length + ' years'); return `ttm ${x.ttm} yield ${f(x.yield)}% 5y growth ${f(x.cagr5)}% streak ${x.streak} splits ${x.splits.length}`; });
  await run('screen', async () => { const x = await d.screen({ filters: [['ROE', '>', 20], ['NM', '>', 15], ['REV', '>', 1e9]], sort: 'ROE' }); if (x.universe < 1000 || !x.rows.length) throw new Error('screen came back thin: ' + x.universe + ' companies'); return `${x.total} of ${x.universe} pass; top ${x.rows.slice(0, 4).map(m => `${m.symbol} ROE ${f(m.ROE, 0)}% P/E ${f(m.PE, 1)}`).join(', ')}`; });
  await run('peers', async () => { const x = await d.peers('NVDA'); if (!x.covered || x.rows.length < 5) throw new Error('too few peers'); return `${x.industry}: ${x.rows.map(m => m.symbol).join(' ')} median P/E ${f(x.median.PE, 1)}`; });
  await run('insiders', async () => { const x = await d.insiders('NVDA'); if (!x.rows.length) throw new Error('no insider trades'); return `${x.rows.length} trades from ${x.filings} filings`; });
  await run('holders', async () => { const x = await d.holders('GME'); if (!x.rows.length) throw new Error('no 5% holders'); return x.rows.map(r => r.holder).join(', ').slice(0, 80); });
  await run('fund 13F', async () => { const x = await d.fund('BERKSHIRE HATHAWAY'); if (x.rows.length < 10 || !(x.total > 1e11)) throw new Error('thin 13F'); return `${x.name} ${x.period} ${x.count} positions, top ${x.rows[0].name}`; });
  await run('crypto live', async () => { const q = await d.quote('BTC-USD'); if (!q.realtime) throw new Error('no real-time crypto price'); return `${q.price} from ${q.source}`; });
  await run('keys hidden', async () => { d.setKey('FINNHUB', 'notARealKey123'); const s = JSON.stringify(d.getSettings()); d.setKey('FINNHUB', ''); if (s.includes('notARealKey123')) throw new Error('getSettings leaks the key'); return 'settings show only whether a key is set'; });
  await run('calendar no key', async () => { try { await d.econCalendar(); return 'no error?!'; } catch (e) { return 'error as expected: ' + e.message.slice(0, 60); } });
  await run('world', async () => { const x = await d.worldEco('JPN'); const g = x.series.find(s => s.key === 'growth'); if (g.points.length < 10) throw new Error('thin World Bank series'); return `${x.name} growth ${g.points.at(-1).join(': ')}`; });
  await run('nocik', async () => { try { await d.profile('ZZZZ'); return 'no error?!'; } catch (e) { return 'error as expected: ' + e.message.slice(0, 70); } });
  await run('search', async () => (await d.search('micro')).slice(0, 5).map(x => x.symbol + ' ' + x.name).join(' | '));
})();
