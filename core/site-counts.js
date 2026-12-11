// First-party counts for the Everyspace admin page. No third-party tracker, no cookie.
//
// 1. countEstimate(types): adds one to an ANONYMOUS daily counter each time an estimate is shown, and one to a counter per kind
//    of space on it. What is sent: a list of short space-type keys (for example ["entire_home", "pool"]). Never the address,
//    never anything typed, never an id. The server keeps a day, a name, a label and a number (public.event_counts).
// 2. noteSource() / takeSource(): where a visitor came from (the referring site's host name and utm_ tags), kept in this tab's
//    sessionStorage only. It leaves the browser in one case: the visitor creates an account, and the Host Console then stores it
//    once with that account (public.record_signup_source).
//
// Both calls fail silently: the site works the same when the counting service is off, blocked or missing.
const REST = 'https://hnzcwfvxpfsyjpbebevp.supabase.co/rest/v1/rpc/';
// Public key, the same one host/index.html uses. Row-level security decides what it can do: here, call record_estimate only.
const PUBLIC_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhuemN3ZnZ4cGZzeWpwYmViZXZwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ3OTc1OTQsImV4cCI6MjExMDM3MzU5NH0.1f_cTQkLdy4_yph68M-AcTNhbEfmPtMotia-zZPoDCE';
const NOTE = 'everyspace-source';
const TYPE = /^[a-z][a-z0-9_]{1,39}$/;

/** True on the published site (https, a real host name). */
export function isLiveSite(loc) {
  const h = String(loc?.hostname ?? '').toLowerCase();
  return loc?.protocol === 'https:' && h !== '' && h !== 'localhost' && h !== '127.0.0.1' && h !== '[::1]' && !h.endsWith('.localhost');
}

/** @param {string[]} types space-type keys shown on the estimate */
export function countEstimate(types, fetchImpl = globalThis.fetch, loc = globalThis.location) {
  try {
    if (!isLiveSite(loc)) return []; // a copy on a developer's machine or in a test never adds to the real count
    const list = [...new Set((Array.isArray(types) ? types : []).filter((t) => typeof t === 'string' && TYPE.test(t)))].slice(0, 20);
    const p = fetchImpl(`${REST}record_estimate`, { method: 'POST', keepalive: true, credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { apikey: PUBLIC_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_types: list }) });
    if (p && typeof p.catch === 'function') p.catch(() => {});
    return list;
  } catch { return []; }
}

const short = (v, n = 80) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n) : '') || null;

/** Remember, for this tab only, where the visitor came from. The first note wins. Returns the note or null. */
export function noteSource(loc = globalThis.location, referrer = globalThis.document?.referrer, store = globalThis.sessionStorage) {
  try {
    if (store.getItem(NOTE)) return JSON.parse(store.getItem(NOTE));
    const q = new URLSearchParams(loc.search || '');
    let host = null;
    try { const h = new URL(referrer).hostname.toLowerCase(); if (h && h !== loc.hostname) host = h.slice(0, 120); } catch { /* no referrer */ }
    const note = { referrer: host, utm_source: short(q.get('utm_source')), utm_medium: short(q.get('utm_medium')), utm_campaign: short(q.get('utm_campaign')), landing: short(loc.pathname, 120) };
    if (!note.referrer && !note.utm_source && !note.utm_medium && !note.utm_campaign) return null;
    store.setItem(NOTE, JSON.stringify(note));
    return note;
  } catch { return null; }
}

/** The note, removed from the tab so it is sent at most once. */
export function takeSource(store = globalThis.sessionStorage) {
  try { const raw = store.getItem(NOTE); if (!raw) return null; store.removeItem(NOTE); return JSON.parse(raw); } catch { return null; }
}
