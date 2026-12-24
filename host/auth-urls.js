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
  // The session an email link or Google brings back in the address (#access_token=...&refresh_token=..., or rarely in the query). Takes
  // it out of the address at once, on the same history entry, so Back and a copied address never hold it. The browser's saved history
  // file can still list the address first opened; that is why the console renews the session right away. Returns it once, or null.
  var SESSION_PARAMS = ['access_token', 'refresh_token', 'provider_token', 'provider_refresh_token', 'expires_in', 'expires_at', 'token_type', 'type', 'code', 'token_hash'];
  function takeSession(loc, hist) {
    var h = new URLSearchParams(loc.hash.replace(/^#\/?/, '')), q = new URLSearchParams(loc.search || '');
    var has = function (p) { return p.has('access_token') || p.has('refresh_token'); };
    var from = has(h) ? h : has(q) ? q : null;
    if (!from) return null;
    var search = loc.search;
    if (has(q)) { var rest = new URLSearchParams(loc.search); SESSION_PARAMS.forEach(function (k) { rest.delete(k); }); search = rest.toString() ? '?' + rest.toString() : ''; }
    hist.replaceState(null, '', loc.pathname + search);
    return { access_token: from.get('access_token') || '', refresh_token: from.get('refresh_token') || '', type: from.get('type') || '' };
  }
  root.EverySpaceAuthUrls = { CANONICAL_BASE: CANONICAL_BASE, PRODUCTION_HOSTS: PRODUCTION_HOSTS, siteBase: siteBase, authUrls: authUrls, oauthReturn: oauthReturn, takeSession: takeSession };
})(typeof window !== 'undefined' ? window : globalThis);
