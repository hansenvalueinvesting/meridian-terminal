// The page talks to server.js over HTTP, in a browser and in the Mac app alike. Only the app can update itself.
(function () {
  const app = window.__TAURI__ && window.__TAURI__.core;
  if (!app) document.documentElement.classList.add('web');
  let update = null;
  async function updateInfo(info, force) {
    if (!force && update && Date.now() - update.at < 3 * 3600000) return update.info;
    const out = { current: info.current, latest: info.current };
    try { const v = await app.invoke('check_update'); if (v) Object.assign(out, { latest: v, newer: true }); }
    catch (e) { out.error = `Could not check for updates: ${e}`; delete out.latest; }
    update = { at: Date.now(), info: out };
    return out;
  }
  window.terminal = {
    async call(name, ...args) {
      const r = await fetch('/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, args }) });
      if (r.status === 401) throw new Error('This device has no access key. Open the link that includes your key once.');
      if (!r.ok) throw new Error('Server answered ' + r.status);
      const j = await r.json(); if (j.__error) throw new Error(j.__error);
      return app && name === 'updateInfo' ? updateInfo(j.value, args[0]) : j.value;
    },
    installUpdate: () => app.invoke('install_update'),
    open(url) { if (/^https:\/\//.test(url)) window.open(url, '_blank', 'noopener'); },
  };
})();
