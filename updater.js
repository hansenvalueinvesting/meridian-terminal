// Built-in update check for the packaged Mac app.
// Looks at the newest GitHub release; on request downloads it, verifies it, swaps the app bundle and restarts.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const REPO = 'hansenvalueinvesting/meridian-terminal';
const ASSET = 'Meridian-darwin-arm64.zip';
// Test hooks: point the check at another feed / allow another download origin.
const FEED = process.env.MERIDIAN_UPDATE_FEED || `https://api.github.com/repos/${REPO}/releases/latest`;
const ORIGIN = process.env.MERIDIAN_UPDATE_ORIGIN || `https://github.com/${REPO}/releases/download/`;
const UA = 'meridian-terminal-updater';

let cache = null; let busy = null;
const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { maxBuffer: 1 << 20 }, (e, out, err) => (e ? rej(new Error(`${path.basename(cmd)} failed: ${(err || e.message).trim().slice(0, 200)}`)) : res(out.trim()))));

function newer(a, b) { // is a newer than b
  const p = v => String(v).replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}

// where the running app bundle is, and whether it can be replaced in place
function bundle(app) {
  if (!app.isPackaged) return { ok: false, why: 'This copy was installed with git. Quit Meridian and run this in its folder:  npm run update' };
  const appPath = path.resolve(process.execPath, '..', '..', '..');
  if (!appPath.endsWith('.app')) return { ok: false, why: 'Could not find the app bundle to replace.' };
  if (appPath.includes('/AppTranslocation/')) return { ok: false, why: 'macOS is running this copy from a temporary location. Quit, move Meridian into the Applications folder, open it from there, then run UPDATE again.' };
  try { fs.accessSync(path.dirname(appPath), fs.constants.W_OK); fs.accessSync(appPath, fs.constants.W_OK); }
  catch (e) { return { ok: false, why: `Meridian cannot write to ${path.dirname(appPath)}. Move the app to a folder you own, or download the new version by hand.` }; }
  return { ok: true, appPath };
}

async function check(app, force) {
  if (!force && cache && Date.now() - cache.checkedAt < 3 * 3600000) return cache;
  const current = app.getVersion(); const b = bundle(app);
  const out = { current, checkedAt: Date.now(), canInstall: b.ok, why: b.why || '', busy: busy || '' };
  try {
    const r = await fetch(FEED, { headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
    if (r.status === 404) return (cache = Object.assign(out, { latest: null, newer: false, note: 'No release has been published yet.' }));
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const j = await r.json();
    const find = n => (j.assets || []).find(a => a.name === n);
    const zip = find(ASSET), sum = find(ASSET + '.sha256');
    Object.assign(out, {
      latest: String(j.tag_name || '').replace(/^v/, ''), newer: newer(j.tag_name, current), notes: String(j.body || '').slice(0, 4000), published: j.published_at || null,
      page: typeof j.html_url === 'string' && j.html_url.startsWith('https://') ? j.html_url : `https://github.com/${REPO}/releases`,
      zipUrl: zip ? zip.browser_download_url : null, sumUrl: sum ? sum.browser_download_url : null, size: zip ? zip.size : null,
    });
    if (out.newer && !zip) { out.canInstall = false; out.why = 'This release has no Mac download attached yet.'; }
  } catch (e) { out.error = `Could not check for updates: ${e.message}`; }
  return (cache = out);
}

async function install(app) {
  if (busy) throw new Error('An update is already being installed.');
  const info = await check(app, true);
  if (info.error) throw new Error(info.error);
  if (!info.newer) throw new Error(`Meridian ${info.current} is already the newest version.`);
  const b = bundle(app); if (!b.ok) throw new Error(b.why);
  if (!info.zipUrl || !info.sumUrl) throw new Error('This release is missing its download or its checksum file.');
  for (const u of [info.zipUrl, info.sumUrl]) if (!u.startsWith(ORIGIN)) throw new Error('The release points at an unexpected download address; not installing.');
  const stage = b.appPath + '.update-tmp';
  try {
    busy = 'downloading';
    await fs.promises.rm(stage, { recursive: true, force: true }); await fs.promises.mkdir(stage);
    const zipFile = path.join(stage, ASSET);
    const [zr, sr] = await Promise.all([fetch(info.zipUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(600000) }), fetch(info.sumUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) })]);
    if (!zr.ok || !sr.ok) throw new Error(`Download failed (${zr.status}/${sr.status}).`);
    const want = (await sr.text()).trim().split(/\s+/)[0].toLowerCase();
    const buf = Buffer.from(await zr.arrayBuffer());
    const got = crypto.createHash('sha256').update(buf).digest('hex');
    if (!/^[a-f0-9]{64}$/.test(want) || got !== want) throw new Error('The download does not match its checksum; not installing.');
    await fs.promises.writeFile(zipFile, buf);
    busy = 'unpacking';
    await run('/usr/bin/ditto', ['-x', '-k', zipFile, stage]);
    const fresh = path.join(stage, path.basename(b.appPath));
    const exe = path.join(fresh, 'Contents', 'MacOS', path.basename(process.execPath));
    if (!fs.existsSync(exe)) throw new Error('The download does not contain the app.');
    const ver = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(fresh, 'Contents', 'Info.plist')]);
    if (ver !== info.latest) throw new Error(`The download is version ${ver}, expected ${info.latest}; not installing.`);
    await fs.promises.rm(zipFile, { force: true });
    // A small helper waits for this app to quit, swaps the bundles and reopens. If the swap fails it puts the old one back.
    const helper = path.join(stage, 'swap.sh');
    await fs.promises.writeFile(helper, `#!/bin/bash
PID="$1"; OLD="$2"; NEW="$3"; STAGE="$4"
case "$OLD" in *.app) ;; *) exit 1 ;; esac
case "$STAGE" in *.app.update-tmp) ;; *) exit 1 ;; esac
for i in $(seq 1 200); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
if mv "$OLD" "$STAGE/previous.app"; then
  if mv "$NEW" "$OLD"; then /usr/bin/open "$OLD"; cd /; rm -rf "$STAGE"; exit 0; fi
  mv "$STAGE/previous.app" "$OLD"
fi
/usr/bin/open "$OLD"
`, { mode: 0o700 });
    busy = 'restarting';
    spawn('/bin/bash', [helper, String(process.pid), b.appPath, fresh, stage], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.quit(), 400);
    return { restarting: true, version: info.latest };
  } catch (e) {
    busy = null; await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

module.exports = { check, install, REPO, _newer: newer };
