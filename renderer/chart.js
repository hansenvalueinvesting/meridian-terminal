// Canvas charts: price (candles / line + volume + overlays), multi-line, bars, sparklines.
(function () {
  const C = {
    bg: '#000000', grid: '#1c1c1c', axis: '#8a8a8a', text: '#c8c8c8', amber: '#ffa028', up: '#00d75f', down: '#ff433d',
    white: '#f2f2f2', cross: '#6a6a6a', series: ['#f2f2f2', '#ffa028', '#4aa8ff', '#ff5fd2', '#00d75f', '#ffe14a', '#b48cff', '#ff433d'],
  };
  const FONT = '11px Menlo, "SF Mono", Monaco, monospace';
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function niceStep(span, target) {
    const raw = span / Math.max(1, target); const mag = Math.pow(10, Math.floor(Math.log10(raw))); const n = raw / mag;
    return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
  }
  function fmtAxis(v, step) {
    const a = Math.abs(v);
    if (a >= 1e12) return (v / 1e12).toFixed(1) + 'T';
    if (a >= 1e9) return (v / 1e9).toFixed(1) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (a >= 1e4) return v.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const dec = step >= 1 ? (a >= 1000 ? 0 : step >= 10 ? 0 : 2) : Math.min(5, Math.max(2, Math.ceil(-Math.log10(step)) + 1));
    return v.toFixed(dec);
  }
  function setup(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h); ctx.font = FONT; ctx.textBaseline = 'middle';
    return { ctx, w, h };
  }

  // opts: { mode:'candle'|'line', bars:[{t,o,h,l,c,v}], overlays:[{name,color,values[]}], series:[{name,color,values[]}] (line mode, aligned to x),
  //         times:[ms] | labels:[str], intraday, gmtoffset, prevClose, volume:bool, percent:bool, zeroLine:bool, decimals, onHover(i) }
  class Chart {
    constructor(host, opts) {
      this.host = host; this.opts = opts; this.hover = -1;
      this.canvas = document.createElement('canvas'); this.canvas.className = 'chart-canvas';
      host.appendChild(this.canvas);
      this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(host);
      this.canvas.addEventListener('mousemove', e => { const r = this.canvas.getBoundingClientRect(); this.setHover(e.clientX - r.left, e.clientY - r.top); });
      this.canvas.addEventListener('mouseleave', () => { this.hover = -1; this.my = null; this.draw(); if (this.opts.onHover) this.opts.onHover(-1); });
      this.draw();
    }
    update(opts) { this.opts = Object.assign({}, this.opts, opts); this.hover = -1; this.draw(); }
    destroy() { this.ro.disconnect(); this.canvas.remove(); }
    count() { const o = this.opts; return o.bars ? o.bars.length : o.times ? o.times.length : o.labels ? o.labels.length : 0; }
    setHover(mx, my) {
      const g = this.geom; if (!g) return;
      const n = this.count(); if (!n) return;
      const i = Math.max(0, Math.min(n - 1, Math.round((mx - g.x0) / g.step - 0.5)));
      this.my = my;
      if (i !== this.hover || true) { this.hover = i; this.draw(); if (this.opts.onHover) this.opts.onHover(i); }
    }
    timeLabel(t, prevT) {
      const o = this.opts; const d = new Date(t + (o.gmtoffset || 0) * 1000);
      if (o.intraday) {
        const hm = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
        if (prevT == null) return hm;
        const p = new Date(prevT + (o.gmtoffset || 0) * 1000);
        return p.getUTCDate() !== d.getUTCDate() ? `${d.getUTCDate()} ${MON[d.getUTCMonth()]}` : hm;
      }
      return null;
    }
    draw() {
      const { ctx, w, h } = setup(this.canvas); const o = this.opts; const n = this.count();
      if (w < 40 || h < 40) return;
      if (!n) { ctx.fillStyle = C.axis; ctx.fillText('No data', 12, 16); return; }
      const padR = 62, padL = 6, padT = 8, padB = 20;
      const showVol = o.volume && o.bars && o.bars.some(b => b.v > 0) && h > 180;
      const volH = showVol ? Math.max(40, Math.round((h - padT - padB) * 0.18)) : 0;
      const priceH = h - padT - padB - volH - (showVol ? 6 : 0);
      const x0 = padL, plotW = w - padL - padR; const step = plotW / n;
      this.geom = { x0, step };
      const xc = i => x0 + (i + 0.5) * step;

      // value range
      let lo = Infinity, hi = -Infinity;
      const scan = v => { if (v != null && Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } };
      if (o.bars) for (const b of o.bars) { if (o.mode === 'candle') { scan(b.h); scan(b.l); } else scan(b.c); }
      for (const s of (o.overlays || [])) s.values.forEach(scan);
      for (const s of (o.series || [])) s.values.forEach(scan);
      if (o.prevClose != null && o.intraday) scan(o.prevClose);
      if (o.zeroLine) scan(0);
      if (!Number.isFinite(lo)) { ctx.fillStyle = C.axis; ctx.fillText('No data', 12, 16); return; }
      if (hi === lo) { hi += Math.abs(hi) * 0.01 || 1; lo -= Math.abs(lo) * 0.01 || 1; }
      const padV = (hi - lo) * 0.06; lo -= padV; hi += padV;
      const y = v => padT + (hi - v) / (hi - lo) * priceH;
      this.geom.y = y;

      // grid + y axis
      const st = niceStep(hi - lo, Math.max(3, Math.floor(priceH / 46)));
      ctx.lineWidth = 1; ctx.textAlign = 'left';
      for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) {
        const yy = Math.round(y(v)) + 0.5;
        ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x0 + plotW, yy); ctx.stroke();
        ctx.fillStyle = C.axis; ctx.fillText(fmtAxis(v, st) + (o.percent ? '%' : ''), x0 + plotW + 6, yy);
      }
      // x axis labels
      ctx.textAlign = 'center';
      const minGap = 70; let lastX = -1e9; let prevKey = null;
      for (let i = 0; i < n; i++) {
        let label = null, major = false;
        if (o.labels) { label = o.labels[i]; major = true; }
        else {
          const t = o.bars ? o.bars[i].t : o.times[i];
          const d = new Date(t + (o.gmtoffset || 0) * 1000);
          if (o.intraday) {
            const dayKey = d.getUTCDate();
            if (prevKey !== null && dayKey !== prevKey) { label = `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; major = true; }
            else if (d.getUTCMinutes() === 0 && (n < 120 || d.getUTCHours() % 2 === 0)) label = String(d.getUTCHours()).padStart(2, '0') + ':00';
            prevKey = dayKey;
          } else {
            const spanDays = ((o.bars ? o.bars[n - 1].t : o.times[n - 1]) - (o.bars ? o.bars[0].t : o.times[0])) / 86400000;
            const key = spanDays > 900 ? d.getUTCFullYear() : d.getUTCFullYear() * 12 + d.getUTCMonth();
            if (prevKey !== null && key !== prevKey) {
              if (spanDays > 900) { label = String(d.getUTCFullYear()); major = true; }
              else if (d.getUTCMonth() === 0) { label = String(d.getUTCFullYear()); major = true; }
              else label = MON[d.getUTCMonth()];
            }
            prevKey = key;
          }
        }
        if (!label) continue;
        const xx = xc(i);
        if (xx - lastX < (o.labels ? 34 : minGap) && !(major && xx - lastX > 40)) continue;
        lastX = xx;
        ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(Math.round(xx) + 0.5, padT); ctx.lineTo(Math.round(xx) + 0.5, padT + priceH + volH + (showVol ? 6 : 0)); ctx.stroke();
        ctx.fillStyle = major ? C.text : C.axis; ctx.fillText(label, xx, h - padB / 2);
      }
      if (o.zeroLine && lo < 0 && hi > 0) { ctx.strokeStyle = '#555'; ctx.beginPath(); ctx.moveTo(x0, Math.round(y(0)) + 0.5); ctx.lineTo(x0 + plotW, Math.round(y(0)) + 0.5); ctx.stroke(); }
      if (o.prevClose != null && o.intraday) {
        ctx.setLineDash([3, 3]); ctx.strokeStyle = C.amber; ctx.beginPath(); ctx.moveTo(x0, y(o.prevClose)); ctx.lineTo(x0 + plotW, y(o.prevClose)); ctx.stroke(); ctx.setLineDash([]);
      }

      const line = (values, color, width = 1.4, fillTo) => {
        ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath(); let started = false, firstX = 0, lastXX = 0;
        for (let i = 0; i < n; i++) { const v = values[i]; if (v == null || !Number.isFinite(v)) continue; const xx = xc(i), yy = y(v); if (!started) { ctx.moveTo(xx, yy); started = true; firstX = xx; } else ctx.lineTo(xx, yy); lastXX = xx; }
        ctx.stroke(); ctx.lineWidth = 1;
        if (fillTo && started) { ctx.lineTo(lastXX, padT + priceH); ctx.lineTo(firstX, padT + priceH); ctx.closePath(); const g = ctx.createLinearGradient(0, padT, 0, padT + priceH); g.addColorStop(0, fillTo); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; ctx.fill(); }
      };

      if (o.bars) {
        if (o.mode === 'candle') {
          const bw = Math.max(1, Math.min(13, Math.floor(step * 0.7)));
          for (let i = 0; i < n; i++) {
            const b = o.bars[i]; const up = b.c >= b.o; const col = up ? C.up : C.down; const xx = Math.round(xc(i));
            ctx.strokeStyle = col; ctx.fillStyle = col;
            ctx.beginPath(); ctx.moveTo(xx + 0.5, y(b.h)); ctx.lineTo(xx + 0.5, y(b.l)); ctx.stroke();
            const top = y(Math.max(b.o, b.c)), bot = y(Math.min(b.o, b.c));
            if (bw >= 3) ctx.fillRect(xx - Math.floor(bw / 2), top, bw, Math.max(1, bot - top));
          }
        } else {
          const first = o.intraday && o.prevClose != null ? o.prevClose : o.bars[0].c; const lastC = o.bars[n - 1].c;
          const col = o.lineColor || (lastC >= first ? C.up : C.down);
          line(o.bars.map(b => b.c), col, 1.5, col === C.up ? 'rgba(0,215,95,0.22)' : col === C.down ? 'rgba(255,67,61,0.22)' : 'rgba(255,160,40,0.2)');
        }
        if (showVol) {
          const vmax = Math.max(...o.bars.map(b => b.v)) || 1; const vy0 = padT + priceH + 6 + volH; const bw = Math.max(1, Math.floor(step * 0.7));
          for (let i = 0; i < n; i++) { const b = o.bars[i]; const hh = (b.v / vmax) * volH; ctx.fillStyle = b.c >= b.o ? 'rgba(0,215,95,0.55)' : 'rgba(255,67,61,0.55)'; ctx.fillRect(Math.round(xc(i)) - Math.floor(bw / 2), vy0 - hh, bw, hh); }
          ctx.fillStyle = C.axis; ctx.textAlign = 'left'; ctx.fillText(fmtAxis(vmax, vmax), x0 + plotW + 6, padT + priceH + 12);
        }
        // last price tag
        const lastB = o.bars[n - 1]; const ty = y(lastB.c); const up = o.intraday && o.prevClose != null ? lastB.c >= o.prevClose : lastB.c >= o.bars[0].c;
        ctx.fillStyle = up ? C.up : C.down; ctx.fillRect(x0 + plotW + 1, ty - 8, padR - 2, 16);
        ctx.fillStyle = '#000'; ctx.textAlign = 'left'; ctx.fillText(fmtAxis(lastB.c, st / 10), x0 + plotW + 5, ty);
      }
      for (const s of (o.overlays || [])) line(s.values, s.color, 1);
      (o.series || []).forEach((s, k) => {
        const color = s.color || C.series[k % C.series.length];
        if (s.dashed) ctx.setLineDash([4, 3]);
        line(s.values, color, s.width || 1.5, s.fill);
        ctx.setLineDash([]);
        if (s.dots) { ctx.fillStyle = color; for (let i = 0; i < n; i++) { const v = s.values[i]; if (v != null) { ctx.beginPath(); ctx.arc(xc(i), y(v), 2.5, 0, 6.3); ctx.fill(); } } }
      });

      // crosshair
      if (this.hover >= 0 && this.hover < n) {
        const xx = Math.round(xc(this.hover)) + 0.5;
        ctx.strokeStyle = C.cross; ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + priceH + volH + (showVol ? 6 : 0)); ctx.stroke();
        if (this.my != null && this.my > padT && this.my < padT + priceH) {
          const yy = Math.round(this.my) + 0.5; ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x0 + plotW, yy); ctx.stroke(); ctx.setLineDash([]);
          const val = hi - (this.my - padT) / priceH * (hi - lo);
          ctx.fillStyle = '#333'; ctx.fillRect(x0 + plotW + 1, yy - 8, padR - 2, 16); ctx.fillStyle = C.white; ctx.textAlign = 'left'; ctx.fillText(fmtAxis(val, st / 10) + (o.percent ? '%' : ''), x0 + plotW + 5, yy);
        }
        ctx.setLineDash([]);
        let lab;
        if (o.labels) lab = o.labels[this.hover];
        else { const t = o.bars ? o.bars[this.hover].t : o.times[this.hover]; const d = new Date(t + (o.gmtoffset || 0) * 1000); lab = `${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}` + (o.intraday ? ` ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` : ''); }
        const tw = ctx.measureText(lab).width + 10; const lx = Math.max(x0, Math.min(x0 + plotW - tw, xx - tw / 2));
        ctx.fillStyle = '#333'; ctx.fillRect(lx, h - padB + 1, tw, padB - 2); ctx.fillStyle = C.white; ctx.textAlign = 'left'; ctx.fillText(lab, lx + 5, h - padB / 2);
      }
    }
  }

  function sparkline(canvas, values, base) {
    const { ctx, w, h } = setup(canvas); const v = (values || []).filter(x => x != null);
    if (v.length < 2) return;
    let lo = Math.min(...v, base ?? Infinity), hi = Math.max(...v, base ?? -Infinity); if (hi === lo) { hi += 1; lo -= 1; }
    const y = x => 2 + (hi - x) / (hi - lo) * (h - 4);
    const up = v[v.length - 1] >= (base ?? v[0]);
    if (base != null) { ctx.strokeStyle = '#444'; ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.moveTo(0, y(base)); ctx.lineTo(w, y(base)); ctx.stroke(); ctx.setLineDash([]); }
    ctx.strokeStyle = up ? C.up : C.down; ctx.lineWidth = 1.2; ctx.beginPath();
    v.forEach((x, i) => { const xx = (i / (v.length - 1)) * (w - 2) + 1; if (i) ctx.lineTo(xx, y(x)); else ctx.moveTo(xx, y(x)); });
    ctx.stroke();
  }

  // simple bar chart for statement rows
  function bars(canvas, labels, values, opts = {}) {
    const { ctx, w, h } = setup(canvas);
    const vals = values.map(v => (v == null ? 0 : v)); const hi = Math.max(0, ...vals), lo = Math.min(0, ...vals);
    if (hi === lo) return;
    const padL = 6, padR = 62, padT = 8, padB = 18; const ph = h - padT - padB, pw = w - padL - padR; const step = pw / vals.length;
    const y = v => padT + (hi - v) / (hi - lo) * ph;
    const st = niceStep(hi - lo, 3); ctx.textAlign = 'left';
    for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) { const yy = Math.round(y(v)) + 0.5; ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + pw, yy); ctx.stroke(); ctx.fillStyle = C.axis; ctx.fillText(opts.fmt ? opts.fmt(v) : fmtAxis(v, st), padL + pw + 6, yy); }
    ctx.textAlign = 'center';
    vals.forEach((v, i) => {
      const bw = Math.max(2, Math.min(46, step * 0.62)); const xx = padL + (i + 0.5) * step;
      ctx.fillStyle = values[i] == null ? '#222' : v >= 0 ? C.amber : C.down;
      const y0 = y(0), y1 = y(v); ctx.fillRect(xx - bw / 2, Math.min(y0, y1), bw, Math.max(1, Math.abs(y1 - y0)));
      ctx.fillStyle = C.axis; if (step > 34 || i % 2 === 0) ctx.fillText(labels[i], xx, h - padB / 2);
    });
  }

  window.Charts = { Chart, sparkline, bars, COLORS: C };
})();
