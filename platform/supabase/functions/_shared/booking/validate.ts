// Input checks and the short error answers. Everything a visitor or the admin server sends goes through here first.
import { isUuid } from './crypto.ts';
import { isTimeZone, iso } from './time.ts';
import type { Settings } from './slots.ts';

const ERRORS = {
  SLOT_TAKEN: [409, 'That time was just taken. Please pick another one.', true],
  HOLD_EXPIRED: [410, 'We could only keep that time for 10 minutes. Please pick a time again.', true],
  CODE_WRONG: [400, 'That code is not right.', true],
  CODE_EXPIRED: [410, 'That code no longer works. Please ask for a new one.', true],
  TOO_MANY_CODES: [429, 'We already sent you several codes. Please use the last one, or try again later.', false],
  TOO_MANY_REQUESTS: [429, 'You already have 2 calls open. Cancel one to book another.', false],
  RATE_LIMITED: [429, 'Too many tries. Please wait a little and try again.', true],
  VALIDATION: [400, 'Please check this field.', false],
  PAUSED: [503, 'Booking is paused right now.', false],
  UNAVAILABLE: [503, 'Booking is not available right now. Please try again soon.', true],
  GOOGLE_FAILED: [502, 'The calendar did not answer, so nothing was sent. The request is still waiting. Please try again.', true],
  NOT_FOUND: [404, 'We could not find this call.', false],
  SLOT_NOW_BUSY: [409, 'Your calendar is now busy at that time. Offer another time instead.', false],
} as const;
export type ErrorCode = keyof typeof ERRORS;

export class BookingError extends Error {
  code: ErrorCode; status: number; extra: Record<string, unknown>;
  constructor(code: ErrorCode, extra: Record<string, unknown> = {}, message?: string, status?: number) {
    super(message ?? ERRORS[code][1]);
    this.code = code; this.extra = extra; this.status = status ?? ERRORS[code][0];
  }
  body() { return { error: { code: this.code, message: this.message, retryable: ERRORS[this.code][2], ...this.extra } }; }
}
export const invalid = (field: string, message?: string, status = 400) => new BookingError('VALIDATION', { field }, message, status);

// deno-lint-ignore no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
// Characters that reorder or hide text: they can make a name read as something else in the owner's inbox.
const INVISIBLE = /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
/** One plain line: no line breaks (so nothing can be slipped into an email header), no control characters. */
export const oneLine = (s: string) => s.replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/ {2,}/g, ' ').trim();
/** Plain text that may have line breaks. */
export const manyLines = (s: string) => s.replace(INVISIBLE, '').replace(/\r\n?|\u2028|\u2029/g, '\n')
  // deno-lint-ignore no-control-regex
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]+/g, ' ').trim();

export type Input = Record<string, unknown>;
export function text(v: unknown, field: string, max: number, opts: { optional?: boolean; lines?: boolean } = {}): string | null {
  if (v === undefined || v === null || v === '') { if (opts.optional) return null; throw invalid(field, 'This field is needed.'); }
  if (typeof v !== 'string') throw invalid(field);
  if (/\p{Surrogate}/u.test(v)) throw invalid(field); // half a character: the database cannot store it
  if (v.length > max) throw invalid(field, `Please keep this under ${max} characters.`);
  const clean = opts.lines ? manyLines(v) : oneLine(v);
  if (!clean) { if (opts.optional) return null; throw invalid(field, 'This field is needed.'); }
  return clean;
}
export function email(v: unknown, field = 'email'): string {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (s.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(s)) {
    throw invalid(field, 'Please check this email address.');
  }
  return s;
}
export function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw invalid(field);
  return v as T;
}
export function uuid(v: unknown, field: string): string { if (!isUuid(v)) throw invalid(field); return v; }
/** An id we cannot read is a call we do not have. */
export function bookingId(v: unknown): string {
  if (typeof v !== 'string' || !v) throw invalid('booking_id');
  if (!isUuid(v)) throw new BookingError('NOT_FOUND');
  return v;
}
export function zone(v: unknown): string { if (!isTimeZone(v)) throw invalid('tz', 'We do not know this time zone.'); return v; }
/** An exact instant such as 2026-12-29T20:15:00Z, returned in one spelling. */
export function instant(v: unknown, field = 'start_utc'): string {
  const m = typeof v === 'string' ? /^(\d{4}-\d\d-\d\d)T\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)$/.exec(v) : null;
  if (!m || !isDate(m[1]) || Number.isNaN(Date.parse(v as string))) throw invalid(field, 'This is not a valid time.');
  return iso(v as string);
}
export function isDate(v: unknown): v is string {
  return typeof v === 'string' && /^20\d\d-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
}
export const key = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9._:-]{8,100}$/.test(v)) throw invalid('idempotency_key');
  return v;
};

const int = (v: unknown, field: string, min: number, max: number) => {
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) throw invalid(field, `Use a whole number from ${min} to ${max}.`);
  return v as number;
};
const list = (v: unknown, field: string, max: number): unknown[] => { if (!Array.isArray(v) || v.length > max) throw invalid(field); return v; };

/** Only the settings that were sent, checked. Unknown fields are refused, so a typo never looks like it worked. */
export function settingsPatch(body: Input, emailKinds: readonly string[]): Partial<Settings> {
  const out: Input = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === 'slot_minutes') { if (v !== 15) throw invalid(k, 'Calls last 15 minutes.'); }
    else if (k === 'days') out.days = [...new Set(list(v, k, 7).map((d) => int(d, k, 1, 7)))].sort();
    else if (k === 'window_working_days') out[k] = int(v, k, 1, 60);
    else if (k === 'min_notice_hours') out[k] = int(v, k, 3, 336);
    else if (k === 'max_per_day') out[k] = int(v, k, 1, 50);
    else if (k === 'hours') {
      out.hours = list(v, k, 6).map((h) => {
        const { start, end } = (h ?? {}) as { start?: unknown; end?: unknown };
        // Quarter hours only: this keeps every start on one grid, so two calls can never overlap.
        if (typeof start !== 'string' || typeof end !== 'string' || !/^([01]\d|2[0-3]):(00|15|30|45)$/.test(start)
          || !/^(([01]\d|2[0-3]):(00|15|30|45)|24:00)$/.test(end) || start >= end) throw invalid(k, 'Use quarter hours, such as 12:00 to 15:00.');
        return { start, end };
      });
    } else if (k === 'tz') out.tz = zone(v);
    else if (k === 'days_off') out.days_off = [...new Set(list(v, k, 200).map((d) => { if (!isDate(d)) throw invalid(k, 'Use dates such as 2026-12-31.'); return d; }))].sort();
    else if (k === 'paused') { if (typeof v !== 'boolean') throw invalid(k); out.paused = v; }
    else if (k === 'owner_emails') out.owner_emails = [...new Set(list(v, k, 5).map((e) => email(e, k)))];
    else if (k === 'contact_email') out.contact_email = v === null || v === '' ? null : email(v, k);
    else if (k === 'email_texts') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalid(k);
      const texts: Settings['email_texts'] = {};
      for (const [kind, t] of Object.entries(v)) {
        if (!emailKinds.includes(kind) || !t || typeof t !== 'object') throw invalid(k);
        const { subject, body: words } = t as Input;
        const s = text(subject, k, 150, { optional: true }); const b = text(words, k, 4000, { optional: true, lines: true });
        texts[kind] = { ...(s ? { subject: s } : {}), ...(b ? { body: b } : {}) };
      }
      out.email_texts = texts;
    } else throw invalid(k, 'We do not know this setting.');
  }
  return out as Partial<Settings>;
}
