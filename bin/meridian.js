#!/usr/bin/env node
// The `meridian` command, for copies installed from npm (`npm install -g meridian-terminal`).
//   meridian                start Meridian Terminal
//   meridian serve [port]   serve it to browsers instead (phones, other computers)
//   meridian update         update to the latest version
//   meridian --version
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const updater = require(path.join(root, 'updater.js'));
const [cmd, ...rest] = process.argv.slice(2);

const HELP = `Meridian Terminal ${pkg.version}

  meridian                start Meridian Terminal
  meridian serve [port]   serve it to browsers instead (phones, other computers); port 7780 unless you give one
  meridian update         update to the latest version
  meridian --version      show the version number

Your settings and watchlist are kept in a separate folder and are never touched by an update.`;

if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
  console.log(pkg.version);
} else if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
  console.log(HELP);
} else if (cmd === 'serve') {
  process.argv = [process.argv[0], path.join(root, 'server.js'), ...rest];
  require(path.join(root, 'server.js'));
} else if (cmd === 'update') {
  const how = updater.install();
  if (how.kind === 'git') {
    process.exit(spawnSync(process.execPath, [path.join(root, 'scripts', 'update.mjs'), ...rest], { stdio: 'inherit' }).status ?? 1);
  }
  console.log(`Meridian Terminal ${pkg.version}: installing the latest version. This can take a minute.\n`);
  const r = spawnSync('npm', how.args, { cwd: how.cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`\nThe update failed (see the messages above). You can run it yourself:\n\n  ${how.cmd}\n\nYour settings and watchlist are not affected.`);
    process.exit(1);
  }
  console.log('\nDone. Quit Meridian Terminal if it is open, then start it again with: ' + how.start);
} else if (cmd === undefined) {
  let electron;
  try { electron = require('electron'); } catch (e) { electron = null; }
  if (typeof electron !== 'string') {
    console.error(`Meridian Terminal's window program (Electron) is not installed. Install Meridian Terminal again:\n\n  ${updater.install().cmd}`);
    process.exit(1);
  }
  const child = spawn(electron, [root], { stdio: 'inherit' });
  child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 0));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
} else {
  console.error(`Unknown command: ${cmd}\n\n${HELP}`);
  process.exit(1);
}
