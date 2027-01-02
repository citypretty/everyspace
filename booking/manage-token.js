// First thing on the page: take the key out of the address, before anything else loads, so it stays in neither the address bar nor this
// history entry. manage.js picks it up. A key opens one person's call, so it is kept in memory only and never stored.
(function () {
  var h = new URLSearchParams(location.hash.slice(1));
  window.__esManage = { token: h.get('manage') || '', rebook: h.get('rebook') === '1' };
  if (location.hash) history.replaceState(null, '', location.pathname);
})();
