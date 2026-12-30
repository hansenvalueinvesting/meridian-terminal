// The server as the app runs it: needs the key, serves the page, and stops when the app goes away.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-test-'));
  fs.writeFileSync(path.join(dir, 'stats.json'), '{"pending":0,"installReported":true}'); // a test is not an install
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '0', '--in-app'], { env: { ...process.env, MERIDIAN_DATA: dir }, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = new Promise(r => child.on('exit', r));
  const port = await new Promise((ok, no) => { child.stdout.on('data', d => { const m = /port (\d+)/.exec(d); if (m) ok(m[1]); }); exited.then(() => no(new Error('the server ended'))); });
  const base = `http://localhost:${port}`, key = fs.readFileSync(path.join(dir, 'server-key'), 'utf8').trim();
  assert.equal((await fetch(base)).status, 401);
  const cookie = (await fetch(`${base}/?k=${key}`, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  assert.match(await (await fetch(base, { headers: { cookie } })).text(), /<title>Meridian Terminal/);
  const info = await (await fetch(`${base}/api`, { method: 'POST', headers: { cookie }, body: '{"name":"updateInfo"}' })).json();
  assert.equal(info.value.current, require('../package.json').version);
  child.stdin.end();
  assert.equal(await Promise.race([exited, new Promise(r => setTimeout(r, 5000, 'still running'))]), 0);
  fs.rmSync(dir, { recursive: true });
  console.log('OK   server');
})().catch(e => { console.error(e); process.exit(1); });
