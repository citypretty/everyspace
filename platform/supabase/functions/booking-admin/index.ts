// "Book a 15-minute call", the owner's side: POST /functions/v1/booking-admin  { "action": ..., "admin_email": ... }
//
// Only the admin server may call this, with the service key; there are no CORS headers, so no web page can read an answer. The admin
// server checks who is signed in and passes admin_email; every call is written to booking_admin_log. The scheduled jobs use the
// same door (action "run_jobs", no admin_email). Contract: BOOKING-CONTRACT v1. Plain summary: docs/booking-server.md. NOT deployed.
import { sha256 } from '../_shared/booking/crypto.ts';
import { answer, ask, endOf, isServiceCall, links, readBody, removeEvent, runJobs, sendAfter, serve, settings, toError } from '../_shared/booking/core.ts';
import type { Booking, Deps } from '../_shared/booking/core.ts';
import { EMAIL_KINDS, compose } from '../_shared/booking/emails.ts';
import { iso } from '../_shared/booking/time.ts';
import { BookingError, bookingId, email, instant, invalid, key, oneOf, settingsPatch, text } from '../_shared/booking/validate.ts';
import type { Input } from '../_shared/booking/validate.ts';

type Action = (d: Deps, b: Input, admin: string) => Promise<unknown>;
const words = (b: Input) => text(b.email_text, 'email_text', 4000, { optional: true, lines: true });
const PREVIEW = { accept: 'accepted', another_time: 'another_time', decline: 'declined', cancel: 'cancelled', move: 'moved' } as const;

/** Busy at that time, leaving out one stretch that is known to be our own event. */
async function busyAt(d: Deps, start: string, own: { start: string } | null): Promise<boolean> {
  const from = Date.parse(start); const to = Date.parse(endOf(start));
  const busy = await d.calendar.freeBusy(iso(from), iso(to));
  return busy.some((x) => Date.parse(x.start) < to && Date.parse(x.end) > from
    && !(own && Date.parse(x.start) === Date.parse(own.start) && Date.parse(x.end) === Date.parse(endOf(own.start))));
}

const answerRequest = (reason: 'reschedule_offered' | 'declined', kind: 'another_time' | 'declined'): Action => async (d, b, admin) => {
  const id = bookingId(b.booking_id); const k = key(b.idempotency_key); const written = words(b);
  const x: Booking = await ask(d, 'decline', { booking_id: id, key: k, reason, by: admin });
  await removeEvent(d, x);
  const email_sent = await sendAfter(d, kind, x, x.email, { written, dedupe: `${id}:${kind}` });
  return { status: x.status, reason: x.reason, email_sent };
};

const publicSettings = ({ slot_minutes, days, window_working_days, min_notice_hours, max_per_day, hours, tz, days_off, paused, email_texts, owner_emails, contact_email, mail_cap_reached, mails_not_sent }:
  Awaited<ReturnType<typeof settings>>) => ({ slot_minutes, days, window_working_days, min_notice_hours, max_per_day, hours, tz, days_off, paused, email_texts, owner_emails, contact_email, mail_cap_reached, mails_not_sent });

const ACTIONS: Record<string, Action> = {
  async list(d, b) {
    const { bookings } = await ask(d, 'list', { tab: oneOf(b.tab, 'tab', ['new', 'upcoming', 'past']) });
    return { bookings: bookings.map((x: Booking & { account_id: string | null; last_name: string }) => ({
      booking_id: x.id, first_name: x.first_name, last_name: x.last_name, email: x.email, role: x.role, note: x.note,
      share_estimate: x.estimate_address || x.estimate_summary ? { address: x.estimate_address, summary: x.estimate_summary } : null,
      start_utc: iso(x.start_utc), visitor_tz: x.visitor_tz, requested_at: iso(x.requested_at!), status: x.status, reason: x.reason,
      meet_url: x.meet_url, private_note: x.private_note, has_account: !!x.account_id, account_id: x.account_id,
    })) };
  },

  async preview_email(d, b) {
    const kind = PREVIEW[oneOf(b.kind, 'kind', ['accept', 'another_time', 'decline', 'cancel', 'move'])];
    const x: Booking = await ask(d, 'get', { booking_id: bookingId(b.booking_id) });
    if (!x.email) throw invalid('status', 'This call has no email yet.', 409);
    // For "move", an optional start_utc shows the email with the new time in it.
    const shown = kind === 'moved' && b.start_utc !== undefined ? { ...x, start_utc: instant(b.start_utc) } : x;
    const { subject, text: body } = compose(kind, shown, await settings(d), await links(d, x));
    return { subject, text: body };
  },

  // Order matters: claim the request, look at the calendar, create the event, and only then write "accepted". If the calendar fails,
  // the request keeps waiting. The event id is fixed per booking, so trying again never sends a second invitation.
  async accept(d, b, admin) {
    const id = bookingId(b.booking_id); const k = key(b.idempotency_key); const written = words(b);
    const x: Booking & { replay?: boolean } = await ask(d, 'accept_begin', { booking_id: id, key: k });
    if (x.replay) return { status: 'accepted', meet_url: x.meet_url };
    const failed = (maybe: boolean) => ask(d, 'accept_fail', { booking_id: id, key: k, maybe });
    let busy: boolean;
    try { busy = await busyAt(d, x.start_utc, x.calendar_maybe ? { start: x.start_utc } : null); }
    catch { d.log('calendar_down'); await failed(false); throw new BookingError('GOOGLE_FAILED'); }
    if (busy) { await failed(false); throw new BookingError('SLOT_NOW_BUSY'); }
    let event: { event_id: string; meet_url: string };
    try {
      const m = compose('accepted', x, await settings(d), await links(d, x), { written });
      event = await d.calendar.createEvent({ event_id: x.event_id!, start_utc: iso(x.start_utc), end_utc: endOf(x.start_utc),
        title: `EverySpace call: ${x.first_name}`, description: m.text, attendee: x.email });
      if (!event?.event_id || !event.meet_url) throw new Error('no invitation');
    } catch { d.log('calendar_create_failed'); await failed(true); throw new BookingError('GOOGLE_FAILED'); }
    try { await ask(d, 'accept_finish', { booking_id: id, key: k, ...event, by: admin }); }
    catch (e) {
      // Cancelled by the visitor in that same second: take the invitation back.
      if (e instanceof BookingError) await removeEvent(d, await ask(d, 'calendar_orphan', { booking_id: id })).catch(() => d.log('calendar_cancel_failed'));
      throw e;
    }
    return { status: 'accepted', meet_url: event.meet_url };
  },

  another_time: answerRequest('reschedule_offered', 'another_time'),
  decline: answerRequest('declined', 'declined'),

  async move(d, b) {
    const id = bookingId(b.booking_id); const start_utc = instant(b.start_utc);
    if (Date.parse(start_utc) <= d.now() || Date.parse(start_utc) % 900_000 !== 0) throw invalid('start_utc', 'Pick a future time on a quarter hour.');
    const current: Booking = await ask(d, 'get', { booking_id: id });
    if (['requested', 'accepted'].includes(current.status) && iso(current.start_utc) === start_utc) return { status: current.status, start_utc }; // already there
    const x: Booking & { move_id: string } = await ask(d, 'move_begin', { booking_id: id, start_utc });
    const change = (to: string) => d.calendar.updateEvent(x.event_id!, { start_utc: iso(to), end_utc: endOf(to) });
    const drop = () => ask(d, 'move_abort', { move_id: x.move_id });
    try {
      if (await busyAt(d, start_utc, x.status === 'accepted' ? { start: x.start_utc } : null)) throw new BookingError('SLOT_NOW_BUSY');
      if (x.status === 'accepted') await change(start_utc); // the calendar tells the visitor
    } catch (e) { await drop(); throw e instanceof BookingError ? e : new BookingError('GOOGLE_FAILED', {}, 'The calendar did not answer, so the call was not moved. Please try again.'); }
    let moved: Booking;
    try { moved = await ask(d, 'move_finish', { booking_id: id, move_id: x.move_id }); }
    catch (e) {
      await drop().catch(() => d.log('move_not_dropped'));
      if (x.status === 'accepted') await change(x.start_utc).catch(() => d.log('calendar_move_back_failed'));
      throw e;
    }
    if (moved.status === 'requested') await sendAfter(d, 'moved', moved, moved.email, { dedupe: `${id}:moved:${x.move_id}` });
    return { status: moved.status, start_utc: iso(moved.start_utc) };
  },

  async cancel(d, b, admin) {
    const id = bookingId(b.booking_id); const written = words(b);
    const x: Booking & { was: string } = await ask(d, 'cancel', { booking_id: id, by: admin });
    await removeEvent(d, x);
    // The calendar tells the visitor about an accepted call; our own email goes when it cannot, or when the owner wrote something.
    if (x.requested_at && (x.was === 'requested' || (x.was === 'accepted' && written))) await sendAfter(d, 'cancelled', x, x.email, { written, dedupe: `${id}:cancelled` });
    return { status: x.status };
  },

  async mark(d, b, admin) {
    const outcome = oneOf(b.outcome, 'outcome', ['done', 'no_show']);
    const x: Booking = await ask(d, 'mark', { booking_id: bookingId(b.booking_id), outcome, private_note: text(b.private_note, 'private_note', 2000, { optional: true, lines: true }), key: b.idempotency_key, by: admin });
    return { status: x.status };
  },

  settings_get: async (d) => publicSettings(await settings(d)),
  async settings_set(d, b, admin) {
    const { action: _a, admin_email: _e, idempotency_key: _k, ...fields } = b;
    return publicSettings(await ask(d, 'settings_set', { patch: settingsPatch(fields, EMAIL_KINDS), by: admin }));
  },

  async google_status(d) {
    const h = await d.calendar.health().catch(() => ({ ok: false, problem: 'The calendar did not answer.' }));
    const { mail_cap_reached, mails_not_sent: lost } = await settings(d);
    const problem = h.problem ?? (mail_cap_reached ? 'The daily email limit was reached. Emails start again tomorrow.'
      : lost ? `${lost} email${lost === 1 ? '' : 's'} could not be sent in the last 7 days. Check the mailbox, then write to these visitors yourself.` : undefined);
    return { connected: h.ok, checked_at: iso(d.now()), ...(problem ? { problem } : {}) };
  },

  counts: (d) => ask(d, 'counts'),
  run_jobs: (d) => runJobs(d),
};

/** Everything that changes something. Each needs an idempotency_key: the same key gets the same answer and nothing happens twice. A
 *  refusal is not kept, so the same key can try again. */
const WRITES = ['accept', 'another_time', 'decline', 'move', 'cancel', 'mark', 'settings_set'];
async function once(d: Deps, name: string, b: Input, admin: string): Promise<unknown> {
  const k = key(b.idempotency_key);
  const { admin_email: _e, idempotency_key: _k, ...what } = b;
  const claim = await ask(d, 'admin_claim', { key: k, fingerprint: await sha256(JSON.stringify(Object.entries(what).sort(([x], [y]) => (x < y ? -1 : 1)))) });
  if (claim.answer) return claim.answer;
  let result: unknown;
  try { result = await ACTIONS[name](d, b, admin); }
  catch (e) { await ask(d, 'admin_reply', { key: k }).catch(() => d.log('reply_not_freed')); throw e; }
  await ask(d, 'admin_reply', { key: k, answer: result }).catch(() => d.log('reply_not_kept')); // the action itself is done
  return result;
}

export async function handle(req: Request, d: Deps | null): Promise<Response> {
  const log = d?.log ?? (() => {});
  try {
    if (!d) throw new BookingError('UNAVAILABLE');
    if (!isServiceCall(d, req)) throw invalid('authorization', 'Not allowed.', 401);
    if (req.method !== 'POST') throw invalid('method', 'Use POST.', 405);
    const body = await readBody(req, 64_000);
    const name = typeof body.action === 'string' && Object.hasOwn(ACTIONS, body.action) ? body.action : null;
    if (!name) throw invalid('action', 'We do not know this action.');
    const admin = name === 'run_jobs' ? 'system' : email(body.admin_email, 'admin_email');
    let outcome = 'ok';
    try { return answer(200, await (WRITES.includes(name) ? once(d, name, body, admin) : ACTIONS[name](d, body, admin))); }
    catch (e) { outcome = toError(e, log).code; throw e; }
    finally {
      const id = typeof body.booking_id === 'string' && /^[0-9a-f-]{36}$/.test(body.booking_id) ? body.booking_id : null;
      if (name !== 'run_jobs') await ask(d, 'admin_log', { admin_email: admin, action: name, booking_id: id, outcome }).catch(() => log('admin_log_failed'));
    }
  } catch (e) {
    const err = toError(e, log);
    return answer(err.status, err.body());
  }
}

serve('booking-admin', handle);
