// What both booking functions share: the dependencies, sending an email once, removing a calendar event, and the scheduled jobs.
import { hmac, manageToken, sameText } from './crypto.ts';
import { compose, toHtml } from './emails.ts';
import type { EmailKind, Links, Person } from './emails.ts';
import { googleFromEnv } from './google/index.ts';
import type { GoogleBackend } from './google/index.ts';
import { fakeCalendar, fakeMail } from './ports.ts';
import type { CalendarPort, Db, MailPort } from './ports.ts';
import { groupForVisitor, openSlots, searchRange } from './slots.ts';
import type { Settings, Slot } from './slots.ts';
import type { Status } from './state.ts';
import { MINUTE, iso } from './time.ts';
import { BookingError, invalid } from './validate.ts';
import type { Input } from './validate.ts';

export type Booking = Person & {
  id: string; status: Status; reason: string | null; manage_id: string; hold_expires_at: string | null; requested_at: string | null;
  event_id: string | null; meet_url: string | null; calendar_maybe: boolean; calendar_cancel_pending: boolean; private_note: string | null; rebooked: boolean;
};
export type Deps = {
  db: Db; calendar: CalendarPort; mail: MailPort;
  now(): number;
  /** Signs links and hashes codes. At least 32 characters. */
  secret: string;
  /** The key only the admin server has. */
  serviceKey: string;
  /** The page behind "Change or cancel". The key goes after #, so it never reaches a web server's logs. */
  managePage: string;
  /** Extra allowed site (the future Vercel address), or ''. */
  extraOrigin?: string;
  /** Shown to visitors when the settings have no contact address or cannot be read. */
  contactEmail?: string;
  /** The Google connection when its secrets are set, also while the pretend backend is used, so the owner can connect before the switch. */
  google?: GoogleBackend | null;
  /** Where the owner's browser goes after connecting Google; '' shows a plain message instead. */
  adminPage?: string;
  /** Short codes only, never visitor data. */
  log(code: string): void;
};

export const CALL_MS = 15 * MINUTE;
export const endOf = (start: string) => iso(Date.parse(start) + CALL_MS);

// ---------------------------------------------------------------- database answers
const REFUSALS: Record<string, () => BookingError> = {
  KEY_REUSED: () => invalid('idempotency_key', 'This key was already used for something else.', 409),
  TOO_MANY_MOVES: () => new BookingError('TOO_MANY_REQUESTS', {}, 'This call was already moved several times. You can still cancel it and book a new one.'),
  DAY_LIMIT: () => new BookingError('TOO_MANY_REQUESTS', {}, 'That is enough changes for one day. Please try again tomorrow.'),
  ILLEGAL: () => invalid('status', 'This call can no longer be changed this way.', 409),
  IN_PROGRESS: () => new BookingError('UNAVAILABLE', {}, 'Someone is answering this request right now. Please try again in a minute.', 409),
};
/** Calls the database with the current time; turns its refusals into errors. */
export async function ask(d: Deps, op: string, args: Input = {}): Promise<any> { // deno-lint-ignore-line no-explicit-any
  const r = await d.db(op, { now: iso(d.now()), ...args });
  // deno-lint-ignore no-explicit-any
  if (r?.error) throw REFUSALS[r.error]?.() ?? new BookingError(r.error as any);
  return r;
}
export const settings = (d: Deps): Promise<Settings> => ask(d, 'settings_get');

// ---------------------------------------------------------------- times
/** What the asker would give up by picking a time: their own hold, or the call they are moving. It does not count against them. */
export type Own = { holder?: string; browser?: string | null; manage_id?: string };
export async function currentSlots(d: Deps, s: Settings, own: Own = {}): Promise<Slot[]> {
  const range = searchRange(s, d.now());
  if (!range) return [];
  const [busy, taken] = await Promise.all([
    d.calendar.freeBusy(range.from, range.to).catch(() => { d.log('calendar_down'); throw new BookingError('UNAVAILABLE'); }),
    ask(d, 'taken', { ...range, ...own }),
  ]);
  return openSlots(s, d.now(), busy, taken.starts);
}
export const slotDays = async (d: Deps, s: Settings, tz: string) => groupForVisitor(await currentSlots(d, s), d.now(), tz);

/** Is this one of the times on offer? The database still decides between two people who both got a yes here. */
export async function mustBeOnOffer(d: Deps, start: string, own: Own = {}): Promise<void> {
  const s = await settings(d);
  if (s.paused) throw new BookingError('PAUSED');
  const slot = (await currentSlots(d, s, own)).find((x) => x.start === Date.parse(start));
  if (!slot || slot.taken) throw new BookingError('SLOT_TAKEN');
}

// ---------------------------------------------------------------- emails
export async function links(d: Deps, b: { manage_id: string }): Promise<Links> {
  const manage_url = `${d.managePage}#manage=${await manageToken(d.secret, b.manage_id)}`;
  return { manage_url, rebook_url: `${manage_url}&rebook=1` };
}

type SendOptions = { code?: string; written?: string | null; dedupe?: string; settings?: Settings };
/** Sends one email, at most once per dedupe key. Returns false when it did not leave (limit reached, or the mailbox failed);
 *  the job tries again later. A code is never kept readable once a real mailbox is used. */
export async function sendMail(d: Deps, kind: EmailKind, b: Booking, to: string, opts: SendOptions = {}): Promise<boolean> {
  const s = opts.settings ?? await settings(d);
  const m = compose(kind, b, s, await links(d, b), opts);
  const hide = kind === 'code' && !d.mail.fake;
  const row = await ask(d, 'mail_reserve', { booking_id: b.id, kind, to, subject: hide ? '(code)' : m.subject, body: hide ? '(code)' : m.text, dedupe: opts.dedupe ?? null });
  if (row.duplicate) return row.sent;
  if (row.blocked) { d.log('mail_limit_reached'); return false; }
  return await deliver(d, row.id, { to, ...m });
}
async function deliver(d: Deps, id: string, mail: { to: string; subject: string; text: string; html: string }): Promise<boolean> {
  let ok = true;
  try { await d.mail.send(mail); } catch { ok = false; d.log('mail_failed'); }
  await ask(d, 'mail_done', { id, ok });
  return ok;
}
/** For emails that follow something already done: a problem is logged, never shown as if the action had failed. */
export const sendAfter = (d: Deps, kind: EmailKind, b: Booking, to: string, opts: SendOptions = {}) =>
  sendMail(d, kind, b, to, opts).catch(() => { d.log('mail_not_recorded'); return false; });

export async function tellOwners(d: Deps, kind: 'new_request' | 'reminder', b: Booking): Promise<void> {
  const s = await settings(d);
  const to = s.owner_emails.length ? s.owner_emails : s.contact_email ? [s.contact_email] : [];
  if (!to.length) d.log('no_owner_email');
  for (const address of to) await sendAfter(d, kind, b, address, { settings: s, dedupe: `${b.id}:${kind}:${address}` });
}
export async function announceRequest(d: Deps, b: Booking): Promise<void> {
  await sendAfter(d, 'request_received', b, b.email, { dedupe: `${b.id}:request_received` });
  await tellOwners(d, 'new_request', b).catch(() => d.log('mail_not_recorded'));
}

// ---------------------------------------------------------------- calendar clean-up
/** Removes the event of a cancelled call. If the calendar does not answer, the booking stays marked and the job tries again. */
export async function removeEvent(d: Deps, b: Booking): Promise<void> {
  if (!b.calendar_cancel_pending || !b.event_id) return;
  try { await d.calendar.cancelEvent(b.event_id); } catch { d.log('calendar_cancel_failed'); return; }
  await ask(d, 'calendar_cancelled', { booking_id: b.id }).catch(() => d.log('calendar_cancel_not_recorded'));
}

// ---------------------------------------------------------------- scheduled jobs
export async function runJobs(d: Deps) {
  const holds = await ask(d, 'expire_holds');
  const expired: Booking[] = (await ask(d, 'expire_requests')).bookings;
  for (const b of expired) await sendAfter(d, 'expired', b, b.email, { dedupe: `${b.id}:expired` });
  const due: Booking[] = (await ask(d, 'due_reminders')).bookings;
  for (const b of due) await tellOwners(d, 'reminder', b);
  for (const b of (await ask(d, 'calendar_cancel_list')).bookings as Booking[]) await removeEvent(d, b);
  const again = (await ask(d, 'mail_retry')).mails as { id: string; to_email: string; subject: string; body: string }[];
  for (const m of again) await deliver(d, m.id, { to: m.to_email, subject: m.subject, text: m.body, html: toHtml(m.body, d.managePage) });
  return { holds_freed: holds.n, expired: expired.length, reminders: due.length, emails_retried: again.length };
}

// ---------------------------------------------------------------- requests and answers
export async function readBody(req: Request, max: number): Promise<Input> {
  if (Number(req.headers.get('content-length')) > max) throw invalid('body', 'The request is too large.', 413);
  const raw = await req.text();
  if (new TextEncoder().encode(raw).length > max) throw invalid('body', 'The request is too large.', 413);
  let v: unknown;
  try { v = JSON.parse(raw); } catch { throw invalid('body', 'Send valid JSON.'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalid('body', 'Send valid JSON.');
  return v as Input;
}
export const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'content-type': 'application/json', 'cache-control': 'no-store' } });
/** Known problems get their short message; anything else becomes a plain "not available", with no detail in the answer. */
export function toError(e: unknown, log: (code: string) => void): BookingError {
  if (e instanceof BookingError) return e;
  log('unexpected_error');
  return new BookingError('UNAVAILABLE');
}

/** Everyone whose network address we cannot read shares this one name, and its limits. */
export const NO_ADDRESS = 'no-address';
/** An IPv4 address, or the /64 an IPv6 address is in (one home has at least that many, so it counts as one visitor). Else null. */
export function addressBucket(raw: string): string | null {
  const ip = raw.trim();
  if (/^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/.test(ip)) return ip;
  if (!/^[0-9a-f:.]+$/i.test(ip) || !URL.canParse(`http://[${ip}]/`)) return null;
  const [left, right] = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split('::').map((x) => (x ? x.split(':') : []));
  const g = right ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  if (g.slice(0, 5).every((x) => x === '0') && g[5] === 'ffff') { // an IPv4 address written as IPv6
    return g.slice(6).map((x) => parseInt(x, 16)).flatMap((n) => [n >> 8, n & 255]).join('.');
  }
  return `${g.slice(0, 4).join(':')}::/64`;
}
/** A salted hash that changes every day: enough to count tries, useless to find someone.
 *  TO VERIFY ON STAGING: which header Supabase sets. We expect cf-connecting-ip (Cloudflare overwrites what a visitor sends). Without
 *  it we take the LAST entry of x-forwarded-for, the one added closest to us; the first ones can be typed by the visitor. */
export async function visitorKey(d: Deps, req: Request): Promise<string> {
  const ip = addressBucket(req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',').at(-1) ?? '');
  return ip ? (await hmac(d.secret, `ip:${iso(d.now()).slice(0, 10)}:${ip}`)).slice(0, 32) : NO_ADDRESS;
}
export const isServiceCall = (d: Deps, req: Request) => {
  const sent = /^Bearer (\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1] ?? '';
  return d.serviceKey.length >= 20 && sameText(sent, d.serviceKey);
};

// ---------------------------------------------------------------- production wiring (Deno only)
//
// Settings, set per project and never in a file:
//   BOOKING_BACKEND      'fake' (nothing leaves) or 'google' (the real calendar and mailbox; needs the secrets listed in
//                        google/index.ts). Anything else, or nothing: booking answers "not available".
//   BOOKING_SECRET       at least 32 random characters. Changing it breaks the links in emails already sent.
//   BOOKING_MANAGE_PAGE  the full https address of the "Change or cancel" page.
//   BOOKING_CONTACT_EMAIL  optional: the address visitors see when the settings have none.
//   BOOKING_SITE_ORIGIN  optional: one more site allowed to call the public function.
//   BOOKING_ADMIN_PAGE   optional: the https address of Calls > Settings, where the owner lands after connecting Google.
// Supabase provides SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
export function productionDeps(name: string): Deps | null {
  // deno-lint-ignore no-explicit-any
  const env = (k: string): string => (globalThis as any).Deno.env.get(k) ?? '';
  const log = (code: string) => console.error(JSON.stringify({ fn: name, code }));
  const secret = env('BOOKING_SECRET'); const managePage = env('BOOKING_MANAGE_PAGE');
  const backend = env('BOOKING_BACKEND'); const adminPage = env('BOOKING_ADMIN_PAGE');
  if (!['fake', 'google'].includes(backend) || (adminPage && !/^https:\/\/[^\s]+$/.test(adminPage)) || secret.length < 32 || !/^https:\/\/[^#\s]+$/.test(managePage)) { log('not_configured'); return null; }
  // deno-lint-ignore no-explicit-any
  let client: Promise<any> | null = null;
  const db: Db = async (op, args = {}) => {
    client ??= import('npm:@supabase/supabase-js@2.45.4').then(({ createClient }) =>
      createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } }));
    const { data, error } = await (await client).rpc('call_booking_rpc', { p_op: op, p_args: args });
    if (error) { log(`db_${op}_${error.code ?? 'error'}`); throw new Error('database'); }
    return data;
  };
  const now = () => Date.now();
  const google = googleFromEnv(env, { db, now, log });
  if (backend === 'google' && !google) { log('google_not_configured'); return null; }
  const { calendar, mail } = backend === 'google' ? google! : { calendar: fakeCalendar(db, now), mail: fakeMail() };
  return { db, now, log, secret, managePage, adminPage, google, calendar, mail, serviceKey: env('SUPABASE_SERVICE_ROLE_KEY'), extraOrigin: env('BOOKING_SITE_ORIGIN'), contactEmail: env('BOOKING_CONTACT_EMAIL') };
}
/** Starts the function under Deno; does nothing when a test imports the file. */
export function serve(name: string, handle: (req: Request, d: Deps | null) => Promise<Response>): void {
  const deno = (globalThis as { Deno?: { serve?: (h: (r: Request) => Promise<Response>) => unknown } }).Deno;
  if (typeof deno?.serve !== 'function') return;
  const deps = productionDeps(name);
  deno.serve((req) => handle(req, deps));
}
