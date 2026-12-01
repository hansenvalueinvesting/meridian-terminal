// Meridian's one piece of telemetry: two shared totals.
//   commands - how many functions were run (a number only: not which, not for what security)
//   installs - one, the first time Meridian Terminal starts on a computer
// Nothing else is sent: no tickers, no watchlist, no install id, no version.
// Turn it off with `npm start -- --no-stats`, MERIDIAN_NO_STATS=1, or SET STATS OFF inside the app.
const fs = require('fs');
const path = require('path');

// The key is a publishable one: it can only add to and read these totals.
const ENDPOINT = 'https://uhnvmozjjjgpgaltsbwz.supabase.co/rest/v1/rpc';
const KEY = 'sb_publishable_0GmClbONuhRyEoH588ArXQ__IxXW3YS';
const MAX_PER_REPORT = 5000;
const REPORT_EVERY_MS = 5 * 60 * 1000;
const REPORT_SOON_MS = 10 * 1000;
const FIRST_REPORT_AFTER_MS = 15 * 1000;
const TIMEOUT_MS = 5000;

class Stats {
  // opts: { file, disabled: bool (flag or env), isOff: () => bool (the in-app setting), endpoint, key, fetch }
  constructor(opts) {
    this.file = opts.file; this.disabled = !!opts.disabled; this.isOff = opts.isOff || (() => false);
    this.endpoint = opts.endpoint || ENDPOINT; this.key = opts.key || KEY; this.fetch = opts.fetch || ((u, i) => fetch(u, i));
    this.pending = 0; this.installReported = false; this.total = null; this.timers = []; this.sending = null;
    try { const s = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (s.pending > 0) this.pending = Math.floor(s.pending); this.installReported = s.installReported === true; } catch (e) { /* first run */ }
  }
  get enabled() { return !this.disabled && !this.isOff(); }
  count() {
    if (!this.enabled) return; this.pending++; this.save();
    // report shortly after the last command, so the total does not depend on a slow timer or a clean quit
    clearTimeout(this.soon); this.soon = setTimeout(() => this.flush(), REPORT_SOON_MS);
  }
  start() {
    const first = setTimeout(() => this.flush(), FIRST_REPORT_AFTER_MS), regular = setInterval(() => this.flush(), REPORT_EVERY_MS);
    this.timers.push(first, regular);
  }
  async stop() { for (const t of this.timers) clearTimeout(t); clearTimeout(this.soon); this.timers = []; await this.flush(); }
  // Failures are silent: Meridian Terminal works the same offline, and the count waits for the next attempt.
  flush() {
    if (!this.enabled || (this.pending === 0 && this.installReported)) return this.sending || Promise.resolve();
    if (!this.sending) this.sending = this.send().finally(() => { this.sending = null; });
    return this.sending;
  }
  async send() {
    while (this.pending > 0 || !this.installReported) {
      const commands = Math.min(this.pending, MAX_PER_REPORT), installs = this.installReported ? 0 : 1;
      try {
        const r = await this.fetch(`${this.endpoint}/report_meridian`, { method: 'POST', headers: { apikey: this.key, 'content-type': 'application/json' }, body: JSON.stringify({ commands, installs }), signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!r.ok) return;
        const t = await r.json(); if (t && Number.isFinite(t.commands)) this.total = t;
      } catch (e) { return; }
      // only what was acknowledged is taken off; commands counted meanwhile stay
      this.pending -= commands; this.installReported = true; this.save();
    }
  }
  save() {
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify({ pending: this.pending, installReported: this.installReported }) + '\n'); }
    catch (e) { /* counting must never get in the way */ }
  }
}
const disabledByFlag = () => process.argv.includes('--no-stats') || !!process.env.MERIDIAN_NO_STATS;
module.exports = { Stats, disabledByFlag, ENDPOINT, KEY };
