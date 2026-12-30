#!/usr/bin/env node
// `npm run app`: build Meridian Terminal as a Mac app, ready to release, in app/release:
//   Meridian.dmg           to download
//   Meridian.app.tar.gz    for updates
//   latest.json            tells an installed copy which version is the newest
//
// The app carries Node (the one running this script) and Meridian Terminal's
// server. Needs Rust, and the update key in TAURI_SIGNING_PRIVATE_KEY: an
// installed copy takes only updates signed with it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TAURI = '@tauri-apps/cli@2.13.1';
const REPO = 'https://github.com/hansenvalueinvesting/meridian-terminal';
const root = path.resolve(import.meta.dirname, '..');
const app = path.join(root, 'app'), server = path.join(app, 'server'), release = path.join(app, 'release');

const stopWith = text => { console.error(text); process.exit(1); };
if (process.platform !== 'darwin' || process.arch !== 'arm64') stopWith('The app is built on a Mac with Apple silicon.');
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) stopWith('Set TAURI_SIGNING_PRIVATE_KEY to the update key first.');

const env = { ...process.env, PATH: [path.dirname(process.execPath), path.join(os.homedir(), '.cargo', 'bin'), process.env.PATH].join(path.delimiter) };
const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, env, stdio: 'inherit' });

fs.rmSync(server, { recursive: true, force: true });
for (const part of ['server.js', 'data.js', 'stats.js', 'cik-seed.json', 'renderer', 'package.json', 'LICENSE']) {
  fs.cpSync(path.join(root, part), path.join(server, part), { recursive: true });
}
const node = path.join(app, 'binaries', 'node-aarch64-apple-darwin');
fs.mkdirSync(path.dirname(node), { recursive: true });
fs.rmSync(node, { force: true });
fs.copyFileSync(fs.realpathSync(process.execPath), node);
fs.chmodSync(node, 0o755);

const bundle = path.join(app, 'target', 'release', 'bundle', 'macos');
fs.rmSync(bundle, { recursive: true, force: true });
run('npx', ['--yes', TAURI, 'build', ...process.argv.slice(2)], app);

fs.rmSync(release, { recursive: true, force: true });
fs.mkdirSync(release);
const update = path.join(bundle, 'Meridian Terminal.app.tar.gz');
fs.copyFileSync(update, path.join(release, 'Meridian.app.tar.gz'));

// The disk image: the app beside a link to Applications, to drag it onto.
const image = path.join(app, 'target', 'image');
fs.rmSync(image, { recursive: true, force: true });
fs.mkdirSync(image);
run('ditto', [path.join(bundle, 'Meridian Terminal.app'), path.join(image, 'Meridian Terminal.app')]);
fs.symlinkSync('/Applications', path.join(image, 'Applications'));
run('hdiutil', ['create', '-quiet', '-volname', 'Meridian Terminal', '-srcfolder', image, '-format', 'ULFO', '-ov', path.join(release, 'Meridian.dmg')]);
fs.rmSync(image, { recursive: true, force: true });

const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
fs.writeFileSync(path.join(release, 'latest.json'), JSON.stringify({
  version,
  pub_date: new Date().toISOString(),
  platforms: { 'darwin-aarch64': { signature: fs.readFileSync(`${update}.sig`, 'utf8'), url: `${REPO}/releases/download/v${version}/Meridian.app.tar.gz` } },
}, null, 2) + '\n');
console.log(`\nMeridian Terminal ${version} is in app/release.`);
