// Version check. Reads the version number from the repository and tells the user when theirs is older.
// Updating itself is done outside the app with `npm run update`.
const REPO = 'hansenvalueinvesting/meridian-terminal';
// Test hook: point the check at another copy of package.json.
const FEED = process.env.MERIDIAN_UPDATE_FEED || `https://raw.githubusercontent.com/${REPO}/main/package.json`;

const path = require('path');
const fs = require('fs');

// How this copy was installed, and so how it is updated.
//   git: cloned from GitHub        npm: `npm install -g meridian-terminal` (or without -g, in a folder)
function install() {
  if (fs.existsSync(path.join(__dirname, '.git'))) return { kind: 'git', cmd: 'npm run update', cwd: __dirname, where: 'in its folder' };
  const modules = path.dirname(__dirname); // …/node_modules
  const local = path.basename(modules) === 'node_modules' && path.basename(path.dirname(modules)) !== 'lib' && fs.existsSync(path.join(path.dirname(modules), 'package.json'));
  const args = local ? ['install', 'meridian-terminal@latest'] : ['install', '-g', 'meridian-terminal@latest'];
  return { kind: 'npm', args, local, cmd: 'npm ' + args.join(' '), short: local ? 'npx meridian update' : 'meridian update', start: local ? 'npx meridian' : 'meridian', cwd: local ? path.dirname(modules) : undefined, where: local ? 'in the folder you installed it in' : 'in any folder' };
}

let cache = null;

function newer(a, b) { // is a newer than b
  const p = v => String(v).replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}

async function check(app, force) {
  if (!force && cache && Date.now() - cache.checkedAt < 3 * 3600000) return cache;
  const current = app.getVersion();
  const inst = install();
  const out = {
    current, checkedAt: Date.now(), page: `https://github.com/${REPO}/commits/main`,
    cmd: inst.kind === 'npm' ? inst.short : inst.cmd,
    how: app.isPackaged
      ? 'This is a packaged copy. In the folder you cloned Meridian Terminal into, run:  npm run update   and then:  npm run package'
      : inst.kind === 'npm'
        ? `Quit Meridian Terminal and run this ${inst.where}:  ${inst.short}   then start it again with:  ${inst.start}`
        : 'Quit Meridian Terminal and run this in its folder:  npm run update   then start it again with:  npm start',
  };
  try {
    const r = await fetch(FEED, { headers: { 'User-Agent': 'meridian-terminal' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const latest = String((await r.json()).version || '');
    if (!/^\d+\.\d+\.\d+$/.test(latest)) throw new Error('the repository did not give a version number');
    Object.assign(out, { latest, newer: newer(latest, current) });
  } catch (e) { out.error = `Could not check for updates: ${e.message}`; }
  return (cache = out);
}

module.exports = { check, install, REPO, _newer: newer };
