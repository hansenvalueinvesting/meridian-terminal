// Browser mode: when the page is served by server.js there is no desktop bridge, so talk to the server over HTTP.
(function () {
  if (window.terminal) return;
  document.documentElement.classList.add('web');
  window.terminal = {
    async call(name, ...args) {
      const r = await fetch('/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, args }) });
      if (r.status === 401) throw new Error('This device has no access key. Open the link that includes your key once.');
      if (!r.ok) throw new Error('Server answered ' + r.status);
      const j = await r.json(); if (j.__error) throw new Error(j.__error); return j.value;
    },
    open(url) { if (/^https:\/\//.test(url)) window.open(url, '_blank', 'noopener'); },
  };
})();
