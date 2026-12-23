// Where sign-in emails (confirm account, reset password) send people back to. The ONE place these addresses are defined.
// Both production hosts use the canonical address, so every email link points at the same site whichever copy sent it.
// Anywhere else (localhost, a preview deployment) uses its own address, so local tests never leave the machine.
// The sign-in service only honours an address that is on its allowed list (see docs/AUTH-URLS.md); anything else falls back
// to its Site URL, which is why the site root and the estimator forward stray email links (see the forwarder in index.html).
(function (root) {
  'use strict';
  var CANONICAL_BASE = 'https://citypretty.github.io/everyspace/';
  // www.milessilverman.com/everyspace/ passes GitHub Pages through (README), so it is the same site.
  var PRODUCTION_HOSTS = ['citypretty.github.io', 'everyspace-theta.vercel.app', 'www.milessilverman.com'];
  // loc: a Location-like object { hostname, origin, protocol, host, pathname }.
  function siteBase(loc) {
    return PRODUCTION_HOSTS.indexOf(loc.hostname) !== -1 ? CANONICAL_BASE : ownBase(loc);
  }
  function ownBase(loc) {
    var origin = loc.origin && loc.origin !== 'null' ? loc.origin : loc.protocol + '//' + loc.host;
    var m = /^(.*?\/)host\//.exec(loc.pathname); // the site root is the folder that holds host/
    return origin + (m ? m[1] : '/');
  }
  function authUrls(loc) {
    var base = siteBase(loc);
    return { base: base, console: base + 'host/', reset: base + 'host/reset/' };
  }
  // Where Google sends the host back: the console on the SAME copy of the site they pressed the button on, never the canonical one.
  // An email link opens a new page anyway, but here the host is mid-visit, and this tab holds the place they were about to add.
  // Each production host's address must be on the allowed list (docs/google-signin-setup.md).
  function oauthReturn(loc) { return ownBase(loc) + 'host/'; }
  // The session an email link or Google brings back in the address (#access_token=...&refresh_token=...). Takes it out of the address at
  // once, on the same history entry, so Back, history and a copied address never hold it. Returns it once, or null when there is none.
  function takeSession(loc, hist) {
    var h = new URLSearchParams(loc.hash.replace(/^#\/?/, ''));
    if (!h.has('access_token') && !h.has('refresh_token')) return null;
    hist.replaceState(null, '', loc.pathname + loc.search);
    return { access_token: h.get('access_token') || '', refresh_token: h.get('refresh_token') || '', type: h.get('type') || '' };
  }
  root.EverySpaceAuthUrls = { CANONICAL_BASE: CANONICAL_BASE, PRODUCTION_HOSTS: PRODUCTION_HOSTS, siteBase: siteBase, authUrls: authUrls, oauthReturn: oauthReturn, takeSession: takeSession };
})(typeof window !== 'undefined' ? window : globalThis);
