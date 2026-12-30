// Web server mode: serves the same terminal to browsers (phone, other computers).
// Usage: node server.js [port]    Data folder: MERIDIAN_DATA or ~/Library/Application Support/Meridian
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const data = require('./data.js');

const PORT = +(process.argv[2] || process.env.MERIDIAN_PORT || 7780);
const IN_APP = process.argv.includes('--in-app'); // started by the Mac app: this computer only
const DIR = process.env.MERIDIAN_DATA || path.join(os.homedir(), 'Library', 'Application Support', 'Meridian');
fs.mkdirSync(DIR, { recursive: true });
data.init(DIR);
const { Stats } = require('./stats.js');
const stats = new Stats({ file: path.join(DIR, 'stats.json') });
stats.start();

// One access key per install; a device presents it once in the link and then keeps a cookie.
const keyFile = path.join(DIR, 'server-key');
let KEY;
try { KEY = fs.readFileSync(keyFile, 'utf8').trim(); } catch (e) { KEY = ''; }
if (!/^[a-f0-9]{32}$/.test(KEY)) { KEY = crypto.randomBytes(16).toString('hex'); fs.writeFileSync(keyFile, KEY + '\n', { mode: 0o600 }); }
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const API = ['chart', 'quote', 'quotes', 'spark', 'performance', 'dividends', 'fred', 'yieldCurve', 'eco', 'news', 'profile', 'filings', 'financials', 'keyStats', 'search', 'screen', 'peers', 'insiders', 'holders', 'fund', 'reportDiff', 'setKey', 'keysInfo', 'econCalendar', 'worldEco', 'getSettings', 'setSetting'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const ROOT = path.join(__dirname, 'renderer');
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };

function send(res, code, body, headers) { res.writeHead(code, Object.assign({}, HEADERS, headers)); res.end(body); }
function cookieKey(req) { const m = /(?:^|;\s*)mk=([a-f0-9]{32})/.exec(req.headers.cookie || ''); return m ? m[1] : ''; }

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const k = url.searchParams.get('k');
    if (k) {
      if (!same(k, KEY)) return send(res, 403, 'Wrong key', { 'Content-Type': 'text/plain' });
      return send(res, 302, '', { Location: '/', 'Set-Cookie': `mk=${KEY}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`, 'Cache-Control': 'no-store' });
    }
    if (!same(cookieKey(req), KEY)) return send(res, 401, 'Meridian Terminal: open the link that includes your access key on this device once.', { 'Content-Type': 'text/plain' });

    if (url.pathname === '/api') {
      if (req.method !== 'POST') return send(res, 405, 'POST only');
      // a page on another site must not be able to drive the API with this device's cookie
      const origin = req.headers.origin; if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, 'Cross-site request refused');
      let body = ''; for await (const c of req) { body += c; if (body.length > 20000) return send(res, 413, 'Too large'); }
      let out;
      try {
        const { name, args } = JSON.parse(body);
        if (name === 'countCommand') { stats.count(); out = { value: true }; }
        else if (name === 'statsInfo') { out = { value: { enabled: stats.enabled, waiting: stats.pending, total: stats.total } }; }
        else if (name === 'updateInfo') out = { value: { web: true, current: require('./package.json').version } };
        else { if (!API.includes(name)) throw new Error('Unknown call ' + name);
        out = { value: await data[name](...(Array.isArray(args) ? args : [])) }; }
      } catch (e) { out = { __error: e.message || String(e) }; }
      return send(res, 200, JSON.stringify(out === undefined ? {} : out), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    }
    if (req.method !== 'GET') return send(res, 405, 'GET only');
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep) || !TYPES[path.extname(file)]) return send(res, 404, 'Not found');
    fs.readFile(file, (err, buf) => (err ? send(res, 404, 'Not found') : send(res, 200, buf, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' })));
  } catch (e) { send(res, 500, 'Server error'); }
});
server.listen(PORT, IN_APP ? '127.0.0.1' : '0.0.0.0', () => console.log(`Meridian Terminal server on port ${server.address().port}; data in ${DIR}`));
// The app holds standard input open; when it closes, the app has gone.
if (IN_APP) process.stdin.resume().on('end', () => { Promise.race([stats.stop(), new Promise(r => setTimeout(r, 2500))]).finally(() => process.exit(0)); });
