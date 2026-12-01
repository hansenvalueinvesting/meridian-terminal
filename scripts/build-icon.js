// Renders renderer/icon.svg to renderer/icon.png. Run with: npx electron scripts/build-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  const svg = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'icon.svg'), 'utf8');
  await win.loadURL('data:text/html,' + encodeURIComponent(`<body style="margin:0;background:transparent">${svg.replace('<svg ', '<svg width="512" height="512" ')}</body>`));
  await new Promise(r => setTimeout(r, 500));
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(__dirname, '..', 'renderer', 'icon.png'), img.resize({ width: 512, height: 512 }).toPNG());
  app.exit(0);
});
