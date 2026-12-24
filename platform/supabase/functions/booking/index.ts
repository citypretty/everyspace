// "Book a 15-minute call", the public side: POST /functions/v1/booking  { "action": "slots" | "hold" | ... }
//
// No account and no login token: config must set verify_jwt = false. What protects it: the list of allowed sites, input checks, limits
// per network address and per email, a code sent to the email, and signed links. The database makes every decision that two visitors
// could race for. Contract: BOOKING-CONTRACT v1. Plain summary: docs/booking-server.md. NOT deployed.
import { codeHash, newCode, randomHex, readManageToken, sameText, sha256 } from '../_shared/booking/crypto.ts';
import { NO_ADDRESS, announceRequest, answer, ask, links, mustBeOnOffer, readBody, removeEvent, sendMail, serve, settings, slotDays, toError, visitorKey } from '../_shared/booking/core.ts';
import type { Booking, Deps } from '../_shared/booking/core.ts';
import { canChange, canRebook } from '../_shared/booking/state.ts';
import { HOUR, iso } from '../_shared/booking/time.ts';
import { BookingError, email, instant, invalid, oneOf, text, uuid, zone } from '../_shared/booking/validate.ts';
import type { Input } from '../_shared/booking/validate.ts';

/** The only sites whose pages may call this function. The future Vercel address is added with BOOKING_SITE_ORIGIN. */
export const ALLOWED_ORIGINS = ['https://citypretty.github.io'];
const LOCAL_TESTS = /^http:\/\/localhost:42\d\d$/;
const RESEND_AFTER_S = 30;

/** How many calls one network address may make per hour. Best effort: an office shares one address, an attacker may have many. Calls
 *  with no readable address all share one allowance. How many codes, requests and moves may follow is in booking_settings. */
const PER_HOUR: Record<string, number> = { slots: 240, track: 120, hold: 20, release: 60, request_code: 10, verify_code: 30, manage_get: 60, manage_cancel: 20, manage_rebook: 20 };

type Action = (d: Deps, b: Input, who: string) => Promise<unknown>;

const holdKeys = async (b: Input) => {
  const hold_id = uuid(b.hold_id, 'hold_id');
  if (typeof b.hold_token !== 'string' || !/^[0-9a-f]{64}$/.test(b.hold_token)) throw invalid('hold_token');
  return { hold_id, token_hash: await sha256(b.hold_token) };
};
async function manageId(d: Deps, b: Input): Promise<string> {
  const id = await readManageToken(d.secret, b.manage_token);
  if (!id) throw invalid('manage_token', 'This link is not valid.');
  return id;
}
/** Runs a question about an emailed link; a call deleted since then is reported on the link. */
const byLink = async (d: Deps, op: string, args: Input) => {
  try { return await ask(d, op, args); }
  catch (e) { throw e instanceof BookingError && e.code === 'NOT_FOUND' ? invalid('manage_token', 'This link no longer works.', 404) : e; }
};

const ACTIONS: Record<string, Action> = {
  async slots(d, b) {
    const tz = zone(b.tz);
    const s = await settings(d);
    const contact = { contact_email: s.contact_email ?? (d.contactEmail || null) };
    if (s.paused) return { tz, paused: true, days: [], ...contact };
    try {
      const days = await slotDays(d, s, tz);
      const free = days.some((x) => x.times.some((t) => !t.taken));
      return { tz, paused: false, days, ...(free ? {} : contact) };
    }
    catch (e) {
      if (e instanceof BookingError && e.code === 'UNAVAILABLE') return { tz, paused: false, unavailable: true, days: [], ...contact };
      throw e;
    }
  },

  // One time per visitor: a new pick frees the one before. browser_token is optional: a random value the page makes and keeps, so a
  // visitor whose network changes still holds only one.
  async hold(d, b, who) {
    const start_utc = instant(b.start_utc); const tz = zone(b.tz);
    if (b.browser_token != null && !(typeof b.browser_token === 'string' && /^[0-9a-zA-Z-]{32,64}$/.test(b.browser_token))) throw invalid('browser_token');
    const browser = b.browser_token ? await sha256(b.browser_token as string) : null;
    await mustBeOnOffer(d, start_utc, who === NO_ADDRESS ? { browser } : { holder: who, browser });
    const hold_token = randomHex(32);
    const r = await ask(d, 'hold', { start_utc, tz, holder: who, browser, token_hash: await sha256(hold_token) });
    return { hold_id: r.id, hold_token, hold_expires_at: iso(r.hold_expires_at) };
  },

  async release(d, b) {
    const keys = await holdKeys(b).catch(() => null);
    if (keys) await ask(d, 'release', keys);
    return {};
  },

  async request_code(d, b, who) {
    const same = { code_sent: true, resend_after_s: RESEND_AFTER_S };
    if (b.website !== undefined && b.website !== '') return same; // a robot filled the hidden field: say yes, do nothing
    const keys = await holdKeys(b);
    const share = b.share_estimate;
    if (share !== undefined && share !== null && (typeof share !== 'object' || Array.isArray(share))) throw invalid('share_estimate');
    const person = {
      first_name: text(b.first_name, 'first_name', 80), last_name: text(b.last_name, 'last_name', 80), email: email(b.email),
      role: oneOf(b.role, 'role', ['homeowner', 'property_manager', 'host', 'other']), note: text(b.note, 'note', 500, { optional: true, lines: true }),
      estimate_address: text((share as Input)?.address, 'share_estimate', 300, { optional: true }),
      estimate_summary: text((share as Input)?.summary, 'share_estimate', 1000, { optional: true, lines: true }),
    };
    const code = newCode(); const salt = randomHex(16);
    const booking: Booking = await ask(d, 'issue_code', { ...keys, ...person, holder: who, salt, code_hash: await codeHash(d.secret, salt, code) });
    if (!await sendMail(d, 'code', booking, booking.email, { code })) {
      throw new BookingError('UNAVAILABLE', {}, 'We could not send the code. Please try again later.');
    }
    return same;
  },

  async verify_code(d, b, who) {
    const keys = await holdKeys(b);
    const code = typeof b.code === 'string' ? b.code.replace(/\s/g, '') : '';
    if (!/^\d{6}$/.test(code)) throw invalid('code', 'The code has 6 digits.');
    const t = await ask(d, 'code_attempt', keys);
    let booking: Booking = t.already;
    if (!booking) {
      if (!sameText(await codeHash(d.secret, t.salt, code), t.code_hash)) throw new BookingError('CODE_WRONG', { tries_left: t.tries_left });
      booking = await ask(d, 'confirm_request', { ...keys, code_id: t.code_id, holder: who });
    }
    await announceRequest(d, booking); // each email leaves once, also when this call is repeated
    return { status: 'requested', manage_url: (await links(d, booking)).manage_url };
  },

  async manage_get(d, b) {
    const x: Booking & { moves_left: number } = await byLink(d, 'get', { manage_id: await manageId(d, b) });
    const started = ['requested', 'accepted'].includes(x.status) && Date.parse(x.start_utc) <= d.now();
    return { status: x.status, start_utc: iso(x.start_utc), tz: x.visitor_tz, first_name: x.first_name, can_cancel: !started && canChange(x.status, 'cancelled'), can_rebook: !started && x.moves_left > 0 && canRebook(x) };
  },

  async manage_cancel(d, b) {
    const x: Booking = await byLink(d, 'cancel', { manage_id: await manageId(d, b), by: 'visitor' });
    await removeEvent(d, x);
    return { status: x.status };
  },

  async manage_rebook(d, b, who) {
    const manage_id = await manageId(d, b);
    const start_utc = instant(b.start_utc); const tz = zone(b.tz);
    await mustBeOnOffer(d, start_utc, { manage_id });
    const { booking, old }: { booking: Booking; old: Booking } = await byLink(d, 'rebook', { manage_id, start_utc, tz, holder: who });
    await removeEvent(d, old);
    await announceRequest(d, booking);
    return { status: booking.status, start_utc: iso(booking.start_utc), manage_url: (await links(d, booking)).manage_url };
  },

  async track(d, b) {
    await ask(d, 'track', { event: oneOf(b.event, 'event', ['button_click', 'time_picked']) });
    return {};
  },
};

export async function handle(req: Request, d: Deps | null): Promise<Response> {
  const origin = req.headers.get('origin');
  const allowed = !!origin && (ALLOWED_ORIGINS.includes(origin) || LOCAL_TESTS.test(origin) || (!!d?.extraOrigin && origin === d.extraOrigin));
  const cors: Record<string, string> = { Vary: 'Origin' };
  if (allowed) Object.assign(cors, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Max-Age': '86400' });
  const log = d?.log ?? (() => {});
  try {
    if (origin && !allowed) throw invalid('origin', 'This site is not allowed to use this service.', 403);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') throw invalid('method', 'Use POST.', 405);
    if (!d) throw new BookingError('UNAVAILABLE');
    const body = await readBody(req, 16_000);
    const name = typeof body.action === 'string' && Object.hasOwn(ACTIONS, body.action) ? body.action : null;
    if (!name) throw invalid('action', 'We do not know this action.');
    const who = await visitorKey(d, req);
    if (!(await ask(d, 'rate_hit', { key: `${name}:${who}`, limit: PER_HOUR[name], window_s: HOUR / 1000 })).ok) throw new BookingError('RATE_LIMITED');
    return answer(200, await ACTIONS[name](d, body, who), cors);
  } catch (e) {
    const err = toError(e, log);
    if (d && (err.code === 'PAUSED' || err.code === 'UNAVAILABLE')) { // tell the visitor where to write instead
      const contact = (await settings(d).catch(() => null))?.contact_email ?? d.contactEmail;
      if (contact) err.extra = { ...err.extra, contact_email: contact };
    }
    return answer(err.status, err.body(), cors);
  }
}

serve('booking', handle);
