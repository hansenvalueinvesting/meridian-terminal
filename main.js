const { app, BrowserWindow, ipcMain, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const data = require('./data.js');
const updater = require('./updater.js');
const { Stats, disabledByFlag } = require('./stats.js');
let stats;

const API = ['chart', 'quote', 'quotes', 'spark', 'performance', 'dividends', 'fred', 'yieldCurve', 'eco', 'news', 'profile', 'filings', 'financials', 'keyStats', 'search', 'screen', 'peers', 'portfolio', 'portfolioEdit', 'alertAdd', 'alertRemove', 'alertsCheck', 'setKey', 'keysInfo', 'econCalendar', 'worldEco', 'getSettings', 'setSetting'];
let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 950, minWidth: 900, minHeight: 600, backgroundColor: '#000000', title: 'Meridian Terminal',
    show: !process.env.MERIDIAN_SHOTS,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  if (process.env.MERIDIAN_SHOTS) win.webContents.once('did-finish-load', () => shots().catch(e => { console.error(e); app.exit(1); }));
}

// Test mode: MERIDIAN_SHOTS='[["AAPL DES",4000], ...]' MERIDIAN_SHOT_DIR=... runs commands and saves a picture of each.
async function shots() {
  const list = JSON.parse(process.env.MERIDIAN_SHOTS); const dir = process.env.MERIDIAN_SHOT_DIR || process.cwd();
  const [sw, sh] = (process.env.MERIDIAN_SHOT_SIZE || '1500x950').split('x').map(Number);
  win.setMinimumSize(400, 300); win.setContentSize(sw, sh); win.showInactive();
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(1500);
  let i = 0;
  for (const [cmd, ms, js] of list) {
    if (cmd) await win.webContents.executeJavaScript(`window.__run(${JSON.stringify(cmd)})`);
    if (js) await win.webContents.executeJavaScript(js);
    await wait(ms || 3000);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `shot-${String(++i).padStart(2, '0')}.png`), img.toPNG());
    const errs = await win.webContents.executeJavaScript('JSON.stringify(window.__errors || [])');
    console.log(`shot ${i} ${cmd} errors=${errs}`);
  }
  app.exit(0);
}

// MERIDIAN_DATA: keep settings somewhere else (used by tests so they do not touch the real folder)
if (process.env.MERIDIAN_DATA) app.setPath('userData', process.env.MERIDIAN_DATA);

app.whenReady().then(() => {
  data.init(app.getPath('userData'));
  // test runs (MERIDIAN_SHOTS) never count
  stats = new Stats({ file: path.join(app.getPath('userData'), 'stats.json'), disabled: disabledByFlag() || (!!process.env.MERIDIAN_SHOTS && !process.env.MERIDIAN_TEST_STATS), isOff: () => !!data.getSettings().statsOff });
  stats.start();
  // Failures the user can expect (unknown ticker, a feed being down) go back as data so the panel can show them.
  ipcMain.handle('api', async (_e, name, args) => {
    try {
      if (name === 'countCommand') { stats.count(); return { value: true }; }
      if (name === 'statsInfo') return { value: { enabled: stats.enabled, byFlag: stats.disabled, waiting: stats.pending, total: stats.total } };
      if (name === 'updateInfo') return { value: await updater.check(app, !!(args && args[0])) };
    } catch (e) { return { __error: e.message || String(e) }; }
    if (!API.includes(name)) return { __error: 'Unknown call ' + name };
    try { return { value: await data[name](...(args || [])) }; }
    catch (e) { return { __error: e.message || String(e) }; }
  });
  ipcMain.handle('open', (_e, url) => { if (typeof url === 'string' && /^https:\/\//.test(url)) return shell.openExternal(url); });
  const tpl = [
    { role: 'appMenu' }, { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
  if (app.dock) { try { app.dock.setIcon(path.join(__dirname, 'renderer', 'icon.png')); } catch (e) { /* icon is optional */ } }
  app.setAboutPanelOptions({ applicationName: 'Meridian Terminal', applicationVersion: app.getVersion(), copyright: 'Personal market terminal. Free public data; quotes are delayed.', iconPath: path.join(__dirname, 'renderer', 'icon.png') });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
let quitting = false;
app.on('before-quit', e => { if (quitting || !stats) return; quitting = true; e.preventDefault(); Promise.race([stats.stop(), new Promise(r => setTimeout(r, 2500))]).finally(() => app.quit()); });
app.on('window-all-closed', () => app.quit());
