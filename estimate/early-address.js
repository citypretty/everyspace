// In place before the form exists. window.__esAddress is an address waiting for app.js to load: the home page's note (this tab
// only, deleted as it is read), an old #address= link (taken out of the address at once), or an early press of the button.
// waiting-address.js, after app.js, looks it up. It is never put in the web address, so neither the server nor the history gets it.
// A link that also names a parcel or unit is left as it is: app.js reads those parts together.
(function () {
  try {
    var note = JSON.parse(sessionStorage.getItem('everyspace-estimate-address'));
    sessionStorage.removeItem('everyspace-estimate-address');
    if (note && note.address) window.__esAddress = note;
  } catch (err) { /* storage off */ }
  try {
    var h = new URLSearchParams(location.hash.slice(1));
    var plain = h.get('address') && Array.from(h.keys()).every(function (k) { return /^(address|lat|lng|precision|source)$/.test(k); })
      && !/[?&](parcel|scope|unit|address)=/.test(location.search);
    if (plain) {
      history.replaceState(history.state, '', location.pathname + location.search);
      window.__esAddress = Object.fromEntries(h);
    }
  } catch (err) { /* app.js reads the link itself */ }
  if (window.__esAddress && window.MutationObserver) { // show it in the box the moment the box exists
    var seen = new MutationObserver(function () {
      var box = document.getElementById('address');
      if (!box) return;
      seen.disconnect();
      if (window.__esAddress) box.value = window.__esAddress.address;
    });
    seen.observe(document.documentElement, { childList: true, subtree: true });
  }
  document.addEventListener('submit', function (e) {
    if (!e.target || e.target.id !== 'address-form' || e.defaultPrevented) return;
    e.preventDefault();
    var v = document.getElementById('address').value.trim();
    if (!v) return;
    window.__esAddress = { address: v };
    var s = document.getElementById('status');
    if (s) s.textContent = 'Still loading. The lookup starts by itself in a moment.';
  });
  document.addEventListener('input', function (e) { // changed by hand: keep what is in the box and wait for a new press
    if (!window.__esAddress || !e.target || e.target.id !== 'address') return;
    delete window.__esAddress;
    var s = document.getElementById('status');
    if (s) s.textContent = '';
  });
})();
