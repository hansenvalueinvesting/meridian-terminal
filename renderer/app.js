// Core: helpers, command parsing, panels.
(function () {
  const T = window.terminal;
  window.__errors = [];
  window.addEventListener('error', e => window.__errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', e => window.__errors.push('rejection: ' + (e.reason && e.reason.message || e.reason)));

  // ---------- dom + format helpers ----------
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'style') n.style.cssText = v; else n.setAttribute(k, v);
    }
    for (const k of kids.flat(9)) { if (k == null || k === false) continue; n.appendChild(typeof k === 'object' ? k : document.createTextNode(String(k))); }
    return n;
  }
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const F = {
    num(v, dec = 2) { if (v == null || !Number.isFinite(v)) return '--'; return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }); },
    price(v, q) { if (v == null) return '--'; const a = Math.abs(v); const dec = q && q.type === 'CURRENCY' ? (a >= 50 ? 2 : 4) : a >= 10000 ? 2 : a < 1 ? 4 : 2; return F.num(v, dec); },
    big(v, dec = 2) { if (v == null || !Number.isFinite(v)) return '--'; const a = Math.abs(v); if (a >= 1e12) return F.num(v / 1e12, dec) + 'T'; if (a >= 1e9) return F.num(v / 1e9, dec) + 'B'; if (a >= 1e6) return F.num(v / 1e6, dec) + 'M'; if (a >= 1e3) return F.num(v / 1e3, dec) + 'K'; return F.num(v, dec); },
    signed(v, dec = 2) { if (v == null || !Number.isFinite(v)) return '--'; return (v > 0 ? '+' : '') + F.num(v, dec); },
    pct(v, dec = 2) { if (v == null || !Number.isFinite(v)) return '--'; return (v > 0 ? '+' : '') + F.num(v, dec) + '%'; },
    cls(v) { return v == null || !Number.isFinite(v) ? 'g' : v > 0 ? 'up' : v < 0 ? 'down' : 'flat'; },
    date(ms) { if (!ms) return '--'; const d = new Date(ms); return `${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`; },
    isoDate(s) { if (!s) return '--'; const [y, m, d] = s.split('-'); return `${d} ${MON[+m - 1]} ${y.slice(2)}`; },
    clock(ms, offsetSec) { const d = new Date(ms + (offsetSec || 0) * 1000); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; },
    ago(ms) { if (!ms) return ''; const m = Math.round((Date.now() - ms) / 60000); if (m < 1) return 'now'; if (m < 60) return m + 'm ago'; if (m < 1440) return Math.round(m / 60) + 'h ago'; return Math.round(m / 1440) + 'd ago'; },
    local(ms) { const d = new Date(ms); return `${String(d.getDate()).padStart(2, '0')} ${MON[d.getMonth()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; },
  };
  const span = (cls, text) => el('span', { class: cls, text });
  const chg = (v, text) => span(F.cls(v), text);

  // ---------- security parsing ----------
  const YELLOW = ['EQUITY', 'INDEX', 'CURNCY', 'COMDTY', 'CORP', 'GOVT', 'MTGE', 'PFD', 'MUNI'];
  const INDEX = { SPX: '^GSPC', INDU: '^DJI', CCMP: '^IXIC', NDX: '^NDX', RTY: '^RUT', VIX: '^VIX', UKX: '^FTSE', DAX: '^GDAXI', CAC: '^FCHI', SX5E: '^STOXX50E', IBEX: '^IBEX', SMI: '^SSMI', FTSEMIB: 'FTSEMIB.MI', NKY: '^N225', HSI: '^HSI', SHCOMP: '000001.SS', KOSPI: '^KS11', AS51: '^AXJO', SENSEX: '^BSESN', NIFTY: '^NSEI', TWSE: '^TWII', IBOV: '^BVSP', MEXBOL: '^MXX', SPTSX: '^GSPTSE', DXY: 'DX-Y.NYB' };
  const CMD = { CL1: 'CL=F', CO1: 'BZ=F', NG1: 'NG=F', XB1: 'RB=F', HO1: 'HO=F', GC1: 'GC=F', SI1: 'SI=F', HG1: 'HG=F', PL1: 'PL=F', PA1: 'PA=F', XAU: 'GC=F', XAG: 'SI=F', 'C 1': 'ZC=F', 'W 1': 'ZW=F', 'S 1': 'ZS=F', KC1: 'KC=F', SB1: 'SB=F', CT1: 'CT=F', LC1: 'LE=F' };
  const CCY = new Set('USD EUR JPY GBP CHF CAD AUD NZD CNY CNH HKD SGD INR MXN KRW BRL ZAR SEK NOK DKK PLN TRY TWD THB IDR'.split(' '));
  const CRYPTO = { XBT: 'BTC-USD', BTC: 'BTC-USD', XBTUSD: 'BTC-USD', BTCUSD: 'BTC-USD', ETH: 'ETH-USD', XET: 'ETH-USD', ETHUSD: 'ETH-USD', SOL: 'SOL-USD', SOLUSD: 'SOL-USD' };
  const REV_INDEX = Object.fromEntries(Object.entries(INDEX).map(([k, v]) => [v, k]));
  const REV_CMD = {}; for (const [k, v] of Object.entries(CMD)) if (!REV_CMD[v]) REV_CMD[v] = k;

  function resolveSec(toks) {
    let t = toks.slice();
    if (t.length > 1) t = t.filter((x, i) => !(i > 0 && x === 'US'));
    const yellow = t.find(x => YELLOW.includes(x));
    const core = t.filter(x => !YELLOW.includes(x));
    if (!core.length) return null;
    const base = core.join(' '); const one = core[0];
    if (yellow === 'INDEX' || (!yellow && INDEX[base])) return { symbol: INDEX[base] || (one.startsWith('^') ? one : '^' + one), display: `${base} Index`, kind: 'index' };
    if (yellow === 'CURNCY' || (!yellow && (CRYPTO[one] && one.length > 3 || (one.length === 6 && CCY.has(one.slice(0, 3)) && CCY.has(one.slice(3)))))) {
      if (CRYPTO[one]) return { symbol: CRYPTO[one], display: `${one} Curncy`, kind: 'fx' };
      if (one.length === 6) return { symbol: `${one}=X`, display: `${one} Curncy`, kind: 'fx' };
      if (one.length === 3 && CCY.has(one)) return { symbol: ['EUR', 'GBP', 'AUD', 'NZD'].includes(one) ? `${one}USD=X` : `USD${one}=X`, display: `${one} Curncy`, kind: 'fx' };
    }
    if (yellow === 'COMDTY' || (!yellow && CMD[base])) return { symbol: CMD[base] || `${one.replace(/\d+$/, '')}=F`, display: `${base} Comdty`, kind: 'cmdty' };
    return fromSymbol(one);
  }
  // make a security from a raw feed symbol (used when clicking rows) or a plain ticker
  function fromSymbol(sym) {
    sym = String(sym).toUpperCase();
    if (REV_INDEX[sym]) return { symbol: sym, display: `${REV_INDEX[sym]} Index`, kind: 'index' };
    if (sym.startsWith('^')) return { symbol: sym, display: `${sym.slice(1)} Index`, kind: 'index' };
    if (sym.endsWith('=X')) return { symbol: sym, display: `${sym.slice(0, -2)} Curncy`, kind: 'fx' };
    if (/-USD$/.test(sym)) return { symbol: sym, display: `${sym.replace('-', '')} Curncy`, kind: 'fx' };
    if (sym.endsWith('=F')) return { symbol: sym, display: `${REV_CMD[sym] || sym.slice(0, -2)} Comdty`, kind: 'cmdty' };
    if (/\.[A-Z]{1,3}$/.test(sym) && !/\.[AB]$/.test(sym)) return { symbol: sym, display: `${sym} Equity`, kind: 'equity' };
    const y = sym.replace(/[\/.]/g, '-');
    return { symbol: y, display: `${sym.replace(/-/g, '/')} US Equity`, kind: 'equity' };
  }

  // ---------- function registry ----------
  const FUNCS = {}; const ALIAS = {}; const ORDER = [];
  // def: { code, title, group, sec:bool, alias:[], example, run(panel, ctx) }
  function register(def) { FUNCS[def.code] = def; ORDER.push(def); for (const a of def.alias || []) ALIAS[a] = def.code; }
  const funcOf = tok => FUNCS[tok] || FUNCS[ALIAS[tok]];

  function parse(text) {
    const toks = text.trim().toUpperCase().split(/\s+/).filter(Boolean);
    if (!toks.length) return null;
    if (toks.length === 1 && /^\d{1,2}$/.test(toks[0])) return { option: +toks[0] };
    if (toks[0] === 'BACK') return { back: true };
    const hasYellow = toks.some(t => YELLOW.includes(t));
    const f0 = funcOf(toks[0]);
    if (f0 && !hasYellow && toks[1] !== 'US') return { func: f0, args: toks.slice(1) };
    let i = 1; while (i < toks.length && !funcOf(toks[i])) i++;
    const sec = resolveSec(toks.slice(0, i));
    if (!sec) return { error: 'Not understood: ' + text };
    return { sec, func: toks[i] ? funcOf(toks[i]) : FUNCS.DES, args: toks.slice(i + 1) };
  }

  // ---------- panels ----------
  const panels = []; let active = 0; let grid = false;
  // on a phone, focusing the command line pops the keyboard up, so only do it when the user taps it
  const TOUCH = window.matchMedia('(pointer: coarse)').matches;
  class Panel {
    constructor(i) {
      this.i = i; this.sec = null; this.history = []; this.typed = []; this.typedAt = -1; this.token = 0; this.options = []; this.cleanups = []; this.current = null;
      this.input = el('input', { spellcheck: 'false', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', enterkeyhint: 'go', placeholder: TOUCH ? 'COMMAND' : '' });
      this.secEl = el('span', { class: 'sec' });
      this.titleEl = el('div', { class: 'title' }); this.optsEl = el('div', { class: 'opts' });
      this.body = el('div', { class: 'body' }); this.msgEl = el('div', { class: 'msg' }); this.autoEl = el('div', { class: 'auto', style: 'display:none' });
      this.root = el('div', { class: 'panel', onmousedown: () => setActive(i) },
        el('div', { class: 'cmdline' }, this.secEl, this.input,
          el('span', { class: 'key', text: 'MENU', title: 'Function list (HELP)', onclick: () => this.exec('HELP') }),
          el('span', { class: 'key', text: 'BACK', title: 'Previous screen (Esc)', onclick: () => this.back() }),
          el('span', { class: 'go', text: '<GO>', title: 'Run the command (Enter)', onclick: () => this.go() })),
        el('div', { class: 'titlebar' }, this.titleEl, this.optsEl), this.body, this.msgEl, this.autoEl);
      this.input.addEventListener('keydown', e => this.onKey(e));
      this.input.addEventListener('input', () => this.suggest());
      this.input.addEventListener('blur', () => setTimeout(() => this.hideAuto(), 150));
    }
    // --- screen api ---
    setTitle(code, title) { this.titleEl.replaceChildren(el('b', { text: code }), title); updateTabs(); }
    setOptions(list) {
      this.options = list;
      this.optsEl.replaceChildren(...list.map((o, k) => el('span', { class: 'opt' + (o.on ? ' on' : ''), onclick: () => o.run() }, el('b', { text: `${k + 1})` }), o.label)));
    }
    setBody(nodes, flex) { this.body.className = 'body' + (flex ? ' flexcol' : ''); this.body.replaceChildren(...[].concat(nodes)); this.body.scrollTop = 0; }
    loading(text) { this.setBody(el('div', { class: 'loading', text: text || 'Loading…' })); }
    message(text, err) { this.msgEl.textContent = text || ''; this.msgEl.className = 'msg' + (err ? ' err' : ''); }
    onCleanup(fn) { this.cleanups.push(fn); }
    every(ms, fn) { const id = setInterval(() => { if (document.hidden) return; if (!grid && active !== this.i) return; fn(); }, ms); this.onCleanup(() => clearInterval(id)); }
    chart(host, opts) { const c = new Charts.Chart(host, opts); this.onCleanup(() => c.destroy()); return c; }
    cleanup() { for (const f of this.cleanups.splice(0)) { try { f(); } catch (e) { /* ignore */ } } }
    setSec(sec) { this.sec = sec; this.secEl.textContent = sec ? sec.display : ''; }
    // --- commands ---
    go() { const v = this.input.value; this.input.value = ''; this.hideAuto(); if (v.trim()) { if (!/^\s*SET\s+KEY\s/i.test(v)) this.typed.push(v.trim()); this.typedAt = -1; this.exec(v); } }
    // auto: true for screens the app loads by itself (start-up, refresh timers, BACK); those are not counted as commands
    async exec(text, { push = true, auto = false } = {}) {
      const p = parse(text);
      if (!p) return;
      if (p.error) return this.message(p.error, true);
      if (p.back) return this.back();
      if (p.option) { const o = this.options[p.option - 1]; if (o) o.run(); else this.message(`No option ${p.option} on this screen`, true); return; }
      if (!p.func) return this.message('Unknown function', true);
      const sec = p.sec || this.sec;
      if (p.func.sec && !sec) return this.message(`${p.func.code} needs a security. Example: AAPL ${p.func.code}`, true);
      const prevSec = this.sec;
      if (p.sec) this.setSec(p.sec);
      const canonical = (p.func.sec && sec ? sec.display.toUpperCase() + ' ' : '') + p.func.code + (p.args.length ? ' ' + p.args.join(' ') : '');
      if (push) this.history.push(canonical); else if (this.history.length) this.history[this.history.length - 1] = canonical; else this.history.push(canonical);
      if (!auto) T.call('countCommand').catch(() => {});
      this.cleanup(); const token = ++this.token; this.message(''); this.setOptions([]);
      this.current = canonical;
      this.setTitle(p.func.code, p.func.title);
      const ctx = { sec: p.func.sec ? sec : null, args: p.args, raw: text, ok: () => token === this.token, redo: argStr => this.exec(p.func.code + (argStr ? ' ' + argStr : ''), { push: false }) };
      this.loading();
      try { await p.func.run(this, ctx); }
      catch (e) { if (ctx.ok()) { if (/^Unknown security/.test(e.message || '') && p.sec) { this.setSec(prevSec); this.history.pop(); this.current = this.history[this.history.length - 1] || null; updateTabs(); } this.setBody(el('div', { class: 'note', text: e.message || String(e) })); this.message(e.message || String(e), true); } }
    }
    back() { if (this.history.length > 1) { this.history.pop(); const prev = this.history.pop(); this.exec(prev, { auto: true }); } else this.message('Nothing to go back to'); }
    // --- input handling ---
    onKey(e) {
      const open = this.autoEl.style.display !== 'none' && this.autoItems && this.autoItems.length;
      if (e.key === 'Enter') { e.preventDefault(); if (open && this.autoSel >= 0) { const it = this.autoItems[this.autoSel]; this.input.value = ''; this.hideAuto(); this.typed.push(it.cmd); this.exec(it.cmd); } else this.go(); }
      else if (e.key === 'Escape') { e.preventDefault(); if (open) this.hideAuto(); else if (this.input.value) this.input.value = ''; else this.back(); }
      else if (e.key === 'ArrowDown' && open) { e.preventDefault(); this.autoSel = Math.min(this.autoItems.length - 1, this.autoSel + 1); this.paintAuto(); }
      else if (e.key === 'ArrowUp' && open) { e.preventDefault(); this.autoSel = Math.max(-1, this.autoSel - 1); this.paintAuto(); }
      else if (e.key === 'Tab') { e.preventDefault(); if (open) { const it = this.autoItems[Math.max(0, this.autoSel)]; this.input.value = it.fill; this.hideAuto(); } }
      else if (e.key === 'ArrowUp' && this.typed.length) { e.preventDefault(); this.typedAt = this.typedAt < 0 ? this.typed.length - 1 : Math.max(0, this.typedAt - 1); this.input.value = this.typed[this.typedAt]; }
      else if (e.key === 'ArrowDown' && this.typedAt >= 0) { e.preventDefault(); this.typedAt++; if (this.typedAt >= this.typed.length) { this.typedAt = -1; this.input.value = ''; } else this.input.value = this.typed[this.typedAt]; }
      else if (e.key === 'PageDown') { this.body.scrollBy(0, this.body.clientHeight * 0.9); e.preventDefault(); }
      else if (e.key === 'PageUp') { this.body.scrollBy(0, -this.body.clientHeight * 0.9); e.preventDefault(); }
    }
    hideAuto() { this.autoEl.style.display = 'none'; this.autoItems = []; this.autoSel = -1; }
    paintAuto() {
      if (!this.autoItems.length) return this.hideAuto();
      this.autoEl.replaceChildren(...this.autoItems.map((it, k) => el('div', { class: k === this.autoSel ? 'sel' : '', onmousedown: e => { e.preventDefault(); this.input.value = ''; this.hideAuto(); this.exec(it.cmd); } }, span('k', it.key), span('', it.text), span('t', it.tag))));
      this.autoEl.style.display = 'block';
    }
    suggest() {
      const raw = this.input.value.toUpperCase(); const toks = raw.trim().split(/\s+/).filter(Boolean);
      clearTimeout(this.sugTimer);
      if (!toks.length || /^\d+$/.test(raw.trim())) return this.hideAuto();
      const last = toks[toks.length - 1]; const head = toks.slice(0, -1).join(' ');
      const items = [];
      if (!raw.endsWith(' ')) for (const f of ORDER) {
        if (f.code.startsWith(last) || (f.alias || []).some(a => a.startsWith(last))) {
          if (toks.length === 1 && f.sec && !this.sec) continue;
          const cmd = (head ? head + ' ' : '') + f.code;
          items.push({ key: f.code, text: f.title, tag: 'function', cmd, fill: cmd + ' ' });
        }
      }
      this.autoItems = items.slice(0, 8); this.autoSel = -1; this.paintAuto();
      if (toks.length === 1 && last.length >= 2 && !raw.endsWith(' ')) {
        this.sugTimer = setTimeout(async () => {
          try {
            const res = await T.call('search', last);
            if (this.input.value.toUpperCase().trim() !== last) return;
            const secs = res.slice(0, 8).map(r => ({ key: r.symbol, text: r.name, tag: 'equity', cmd: `${r.symbol} US EQUITY DES`, fill: `${r.symbol} US EQUITY ` }));
            this.autoItems = this.autoItems.filter(x => x.tag === 'function').slice(0, 5).concat(secs); this.paintAuto();
          } catch (e) { /* suggestions are optional */ }
        }, 180);
      }
    }
  }

  function setActive(i) { active = i; panels.forEach((p, k) => p.root.classList.toggle('active', k === i)); updateTabs(); if (!TOUCH && document.activeElement !== panels[i].input) panels[i].input.focus(); }
  function setGrid(on) { grid = on; document.getElementById('panels').className = on ? 'grid' : 'single'; updateTabs(); window.dispatchEvent(new Event('resize')); }
  function updateTabs() {
    const tabs = document.getElementById('tabs'); if (!tabs) return;
    tabs.replaceChildren(...panels.map((p, k) => el('div', { class: 'tab' + (k === active ? ' active' : ''), onclick: () => setActive(k) }, el('b', { text: String(k + 1) }), p.current ? p.current.replace(/ US EQUITY| EQUITY| INDEX| CURNCY| COMDTY/, '') : 'NEW')),
      el('div', { class: 'tab tool', title: 'Show all four panels (Cmd+G)', onclick: () => setGrid(!grid) }, grid ? '▣ SINGLE' : '▦ GRID'));
  }
  function clocks() {
    const z = [['NY', 'America/New_York'], ['LON', 'Europe/London'], ['TKY', 'Asia/Tokyo'], ['HK', 'Asia/Hong_Kong']];
    const now = new Date();
    document.getElementById('clocks').replaceChildren(...z.map(([n, tz]) => el('span', null, n + ' ', el('i', { text: now.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }) }))),
      el('span', null, el('i', { text: now.toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) })));
  }

  function boot() {
    const host = document.getElementById('panels');
    for (let i = 0; i < 4; i++) { const p = new Panel(i); panels.push(p); host.appendChild(p.root); }
    document.getElementById('status-left').textContent = 'Prices delayed (Yahoo Finance) · Filings: SEC EDGAR · Macro: FRED · News: Google News';
    document.getElementById('status-right').textContent = 'Type a ticker or function, then Enter · HELP lists functions · Cmd+1-4 panels · Cmd+G grid · Esc back';
    document.addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && /^[1-4]$/.test(e.key)) { e.preventDefault(); setActive(+e.key - 1); return; }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'g') { e.preventDefault(); setGrid(!grid); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const inp = panels[active].input; if (!TOUCH && document.activeElement !== inp) inp.focus();
    });
    setActive(0); clocks(); setInterval(clocks, 1000);
    const checkUpdate = async () => {
      try {
        const u = await T.call('updateInfo'); const left = document.getElementById('status-left');
        if (u && u.newer && !left.querySelector('.upd')) left.prepend(el('span', { class: 'upd', title: 'Open the update screen', onclick: () => panels[active].exec('UPDATE'), text: `VERSION ${u.latest} AVAILABLE — npm run update` }), ' ');
      } catch (e) { /* the check is optional */ }
    };
    setTimeout(checkUpdate, 4000); setInterval(checkUpdate, 6 * 3600000);
    // alerts: look once a minute; a triggered alert shows in the status bar and as a system notification
    const alertFired = fired => {
      const left = document.getElementById('status-left'); const old = left.querySelector('.alrt'); if (old) old.remove();
      const text = fired.map(a => a.hit.text).join(' · ');
      left.prepend(el('span', { class: 'upd alrt', title: 'Open the alerts screen', onclick: e => { e.currentTarget.remove(); panels[active].exec('ALRT'); }, text: 'ALERT — ' + text }), ' ');
      try { if (window.Notification && Notification.permission === 'granted') new Notification('Meridian Terminal alert', { body: text }); } catch (e) { /* notifications are optional */ }
    };
    window.M.alertFired = alertFired;
    const checkAlerts = async () => { try { const d = await T.call('alertsCheck'); if (d.fired.length) alertFired(d.fired); } catch (e) { /* next minute */ } };
    setTimeout(checkAlerts, 8000); setInterval(checkAlerts, 60000);
    window.__run = cmd => panels[active].exec(cmd);
    window.__panel = i => setActive(i);
    window.__grid = on => setGrid(on);
    panels[0].exec('HELP', { auto: true }); panels[1].exec('WEI', { auto: true }); panels[2].exec('TOP', { auto: true }); panels[3].exec('ECO', { auto: true });
    setActive(0);
  }

  window.M = { T, el, F, span, chg, register, FUNCS, ORDER, fromSymbol, boot, panels, INDEX };
})();
