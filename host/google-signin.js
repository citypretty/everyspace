// "Continue with Google" on the Host Console sign-in screen. OFF until the owner has set Google up (docs/google-signin-setup.md):
// while it is off the button is not on the page and nothing here runs. To switch it on for everyone, change false to true below.
// To try it in one browser only: localStorage 'everyspace.google' = 'on'. window.EVERYSPACE_FLAGS.googleSignin = true/false wins over both.
(function (root) {
  'use strict';
  var GOOGLE_SIGNIN_ENABLED = false;

  function enabled() {
    var flag = root.EVERYSPACE_FLAGS && root.EVERYSPACE_FLAGS.googleSignin;
    if (flag === true || flag === false) return flag;
    if (GOOGLE_SIGNIN_ENABLED) return true;
    try { return root.localStorage.getItem('everyspace.google') === 'on'; } catch (e) { return false; }
  }

  // Google's own rules for this button: the standard four-colour G, white fill, #747775 border, #1F1F1F text, this exact label.
  var G = '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">'
    + '<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>'
    + '<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>'
    + '<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>'
    + '<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
  function html() {
    return enabled() ? '<button class="gbtn" type="button" data-act="google">' + G + '<span>Continue with Google</span></button><p class="or"><span>or use your email</span></p>' : '';
  }

  // A note in this tab that the host left for Google, so an error in the address on the way back is not mistaken for a bad email link.
  var LEFT = 'everyspace.google-left';
  function clearLeft() { try { root.sessionStorage.removeItem(LEFT); } catch (e) { /* storage off */ } }

  // Sends the host to Google. Returns a sentence to show when that is not possible, or '' when the browser is on its way.
  // o: { url, key, redirectTo, offline }
  async function go(sb, o) {
    // Ask first whether Google is set up: if it is not, the sign-in service answers with a page of code instead of a sentence.
    try {
      var r = await fetch(o.url + '/auth/v1/settings', { headers: { apikey: o.key } });
      var s = r.ok ? await r.json().catch(function () { return null; }) : null;
      if (s && s.external && s.external.google === false) return 'Google sign-in isn\'t ready yet. Use your email and password for now.';
    } catch (e) { return o.offline; }
    try { root.sessionStorage.setItem(LEFT, String(Date.now())); } catch (e) { /* storage off: only the wording of an error changes */ }
    var out = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: o.redirectTo } });
    if (out.error) { clearLeft(); return 'Google sign-in didn\'t start. Try again, or use your email and password.'; }
    return '';
  }

  // Call once when the page opens. Returns a sentence when the host is back from Google without being signed in, otherwise ''.
  function problemOnReturn() {
    var left = 0;
    try { left = Number(root.sessionStorage.getItem(LEFT)); } catch (e) { /* storage off */ }
    clearLeft();
    if (!left || Date.now() - left > 3600000) return '';
    var h = new URLSearchParams(location.hash.slice(1)), q = new URLSearchParams(location.search);
    var get = function (k) { return h.get(k) || q.get(k) || ''; };
    var error = get('error'), code = get('error_code');
    if (!error && !code) return '';
    // The error arrives in both the hash and the query: take it out so a reload does not repeat it, and keep everything else.
    ['error', 'error_code', 'error_description', 'sb'].forEach(function (k) { q.delete(k); });
    history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : ''));
    if (code === 'provider_email_needs_verification') return 'Check your email to confirm your address, then press “Continue with Google” again.';
    if (code === 'signup_disabled') return 'New accounts are closed right now.';
    if (code === 'user_banned') return 'This account can\'t sign in.';
    if (error === 'access_denied' && !code) return 'Google sign-in was cancelled. Try again, or use your email and password.';
    return 'Google sign-in didn\'t work. Try again, or use your email and password.';
  }

  root.EverySpaceGoogle = { enabled: enabled, html: html, go: go, problemOnReturn: problemOnReturn };
})(window);
