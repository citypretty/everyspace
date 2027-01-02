// Local stand-in for the booking function (contract v1) plus a static server for the site. In memory only, no network,
// no email. For tests and for trying the window: node booking/mock-server.mjs  ->  http://localhost:4230/booking/demo.html
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
export const CSP = "script-src 'self'; style-src 'self'";
const HOURS_LA = [[12, 0], [12, 15], [12, 30], [12, 45], [13, 0], [13, 15], [14, 0]];

const parts = (date, tz) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', minute: '2-digit' }).formatToParts(date).map((p) => [p.type, p.value]));
const ymd = (date, tz) => { const p = parts(date, tz); return `${p.year}-${p.month}-${p.day}`; };
const monday = (day) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.getTime(); };

// the UTC instant of a wall-clock time in Los Angeles
function fromLa(day, hour, minute) {
  const want = Date.parse(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
  let t = want;
  for (let i = 0; i < 2; i++) {
    const p = parts(new Date(t), 'America/Los_Angeles');
    t += want - Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  }
  return new Date(t);
}

export function slotDays(tz, taken, now = new Date()) {
  const thisWeek = monday(ymd(now, tz));
  const days = new Map();
  for (let i = 0, working = 0; working < 10; i++) { // the contract's window: 10 working days, so up to three calendar weeks
    const la = ymd(new Date(now.getTime() + i * 86400000), 'America/Los_Angeles');
    const weekday = new Date(`${la}T00:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    working += 1;
    for (const [h, m] of HOURS_LA) {
      const start = fromLa(la, h, m);
      if (start.getTime() < now.getTime() + 12 * 3600000) continue;
      const date = ymd(start, tz);
      const weeks = Math.round((monday(date) - thisWeek) / (7 * 86400000));
      if (!days.has(date)) days.set(date, { date, label: new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }).format(start), week: ['this', 'next', 'later'][Math.min(weeks, 2)], times: [] });
      const iso = start.toISOString();
      days.get(date).times.push({ start_utc: iso, label: new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(start).replace(/ /g, ' '), taken: taken(iso, days.get(date).times.length) });
    }
  }
  return [...days.values()];
}

export function createMock({ csp = () => true } = {}) {
  const fresh = () => ({ paused: false, unavailable: false, noTimes: false, takeNextHold: false, fail: 0, holdMs: 600000, resendS: 30, code: '123456', contact: 'calls@example.com', tries: 5, nextHold: 1, holds: new Map(), calls: new Map(), booked: new Set(), log: [] });
  const state = fresh();
  const reset = (over = {}) => Object.assign(state, fresh(), over);
  const error = (code, extra = {}) => ({ error: { code, message: code, retryable: false, ...extra } });

  // the "change or cancel" link: state.calls maps a link's token to its call
  function manage({ action, manage_token: token, start_utc, tz }) {
    const call = state.calls.get(token);
    if (!call) return error('VALIDATION', { field: 'manage_token' });
    const canCancel = ['requested', 'accepted'].includes(call.status);
    const canRebook = !call.rebooked && (canCancel || call.status === 'expired' || (call.status === 'declined' && call.reason === 'reschedule_offered'));
    if (action === 'manage_get') return { status: call.status, start_utc: call.start_utc, tz: call.tz, first_name: call.first_name, can_cancel: canCancel, can_rebook: canRebook };
    if (action === 'manage_cancel') { if (canCancel) call.status = 'cancelled'; return { status: call.status }; }
    if (!canRebook) return error('VALIDATION', { field: 'status' });
    if (state.takeNextHold) { state.takeNextHold = false; state.booked.add(start_utc); return error('SLOT_TAKEN'); }
    const next = `${token}-next`;
    state.calls.set(next, { status: 'requested', start_utc, tz, first_name: call.first_name });
    Object.assign(call, { status: 'cancelled', rebooked: true });
    return { status: 'requested', start_utc, manage_url: `https://example.com/booking/manage.html#manage=${next}` };
  }

  function handle(body) {
    const { action } = body;
    state.log.push(body);
    if (action === 'track') return {};
    if (action?.startsWith('manage_')) return manage(body);
    if (state.paused || state.unavailable) return { [state.paused ? 'paused' : 'unavailable']: true, contact_email: state.contact };
    if (action === 'slots') {
      const taken = (iso, index) => state.noTimes || index === 1 || state.booked.has(iso) || [...state.holds.values()].some((h) => h.start === iso && h.expires > Date.now());
      return { tz: body.tz, paused: false, days: slotDays(body.tz, taken), contact_email: state.contact };
    }
    if (action === 'hold') {
      if (state.takeNextHold) { state.takeNextHold = false; state.booked.add(body.start_utc); return error('SLOT_TAKEN'); }
      if (body.browser_token !== undefined && !/^[0-9a-f]{32}$/.test(body.browser_token)) return error('VALIDATION', { field: 'browser_token' });
      if (body.browser_token) for (const [key, h] of state.holds) if (h.browser === body.browser_token) state.holds.delete(key); // one active hold per browser
      const id = `hold-${state.nextHold++}`;
      const hold = { browser: body.browser_token, token: `token-${id}`, start: body.start_utc, expires: Date.now() + state.holdMs, tries: state.tries };
      state.holds.set(id, hold);
      return { hold_id: id, hold_token: hold.token, hold_expires_at: new Date(hold.expires).toISOString() };
    }
    const hold = state.holds.get(body.hold_id);
    if (!hold || hold.token !== body.hold_token || hold.expires <= Date.now()) return error('HOLD_EXPIRED');
    if (action === 'request_code') {
      if (body.website !== '') return { code_sent: true, resend_after_s: state.resendS };
      hold.tries = state.tries;
      return { code_sent: true, resend_after_s: state.resendS };
    }
    if (action === 'verify_code') {
      if (hold.tries <= 0) return error('TOO_MANY_CODES');
      if (body.code !== state.code) { hold.tries -= 1; return error('CODE_WRONG', { tries_left: hold.tries }); }
      state.booked.add(hold.start);
      return { status: 'requested', manage_url: '#manage' };
    }
    return error('VALIDATION', { field: 'action' });
  }

  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/everyspace/')) p = p.slice('/everyspace'.length); // the site is also published under this sub-path
    if (p === '/functions/v1/booking' && req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; if (raw.length > 20000) req.destroy(); });
      req.on('end', () => {
        let body;
        try { body = JSON.parse(raw); } catch { res.writeHead(400); res.end(); return; }
        // a broken gateway, for the network-error screens (a dropped socket would be retried by the browser itself)
        if (state.fail > 0 && body.action !== 'track') { state.fail -= 1; res.writeHead(502); res.end('bad gateway'); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(handle(body)));
      });
      return;
    }
    let file = path.join(ROOT, p);
    if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403); res.end(); return; }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', ...(csp(p) ? { 'content-security-policy': CSP } : {}) });
    fs.createReadStream(file).pipe(res);
  });
  return { server, state, reset };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4230;
  createMock({ csp: (p) => p.startsWith('/booking/') }).server.listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/booking/demo.html  (code 123456)`));
}
