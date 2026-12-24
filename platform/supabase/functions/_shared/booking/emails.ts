// Every email's words. The owner can replace a subject or a body in settings.email_texts; anything missing falls back to these.
// {placeholders} are filled in one pass, so a visitor who types "{code}" as a name just gets "{code}". Emails are plain text; the
// HTML version is that same text escaped, with only our own links made clickable.
import { fullLabel } from './time.ts';
import { oneLine } from './validate.ts';
import type { Settings } from './slots.ts';

export const EMAIL_KINDS = ['code', 'request_received', 'new_request', 'accepted', 'another_time', 'declined', 'reminder', 'expired', 'cancelled', 'moved'] as const;
export type EmailKind = typeof EMAIL_KINDS[number];
const TO_OWNER: readonly EmailKind[] = ['new_request', 'reminder'];

const DEFAULTS: Record<EmailKind, { subject: string; body: string }> = {
  // No name here: the address is not proven yet, so nothing the visitor typed may be sent to it.
  code: { subject: 'Your EverySpace code: {code}', body: 'Hello,\n\nYour code is {code}. It works for 10 minutes.\n\nIf you did not ask to book a call with EverySpace, you can ignore this email.' },
  request_received: { subject: 'We got your call request', body: 'Hi {first_name},\n\nThank you. We received your request for a 15-minute call:\n{time}\n\nWe will look at it soon. When we accept, you will get a calendar invitation with the video link.' },
  new_request: { subject: 'New call request: {full_name}', body: '{full_name} would like a 15-minute call.\n\nYour time: {owner_time}\nTheir time: {time}\nEmail: {email}\nThey are: {role}\nNote: {note}{estimate}\n\nOpen the Calls tab in the admin page to accept, offer another time or decline.' },
  accepted: { subject: 'EverySpace call: {first_name}', body: 'Hi {first_name},\n\nYour 15-minute call with EverySpace is confirmed:\n{time}\n\nThe video link is in this invitation. See you soon.' },
  another_time: { subject: 'Could we find another time for our call?', body: 'Hi {first_name},\n\nThank you for asking for a call. We cannot make this time:\n{time}\n\nWe would still love to talk. Please pick another time that suits you.' },
  declined: { subject: 'About your call request', body: 'Hi {first_name},\n\nThank you for your interest in EverySpace. We are sorry, we cannot offer you a call this time.\n\nWe wish you all the best with your space.' },
  reminder: { subject: 'Still waiting for your answer: {full_name}', body: '{full_name} asked for a call 12 hours ago and has no answer yet.\n\nYour time: {owner_time}\n\nWithout an answer, the request ends 2 hours before the call. Open the Calls tab in the admin page.' },
  expired: { subject: 'We missed your call request', body: 'Hi {first_name},\n\nWe are sorry. We did not answer in time for the call you asked for:\n{time}\n\nThat is on us. Please pick another time and we will do better.' },
  cancelled: { subject: 'Your call was cancelled', body: 'Hi {first_name},\n\nWe are sorry, we have to cancel this call:\n{time}' },
  moved: { subject: 'Your call has a new time', body: 'Hi {first_name},\n\nWe moved your 15-minute call with EverySpace. The new time is:\n{time}\n\nIf it does not suit you, you can change it with the link below.' },
};

export type Person = {
  start_utc: string; visitor_tz: string; first_name: string; last_name: string; email: string; role: string; note: string | null;
  estimate_address: string | null; estimate_summary: string | null;
};
export type Links = { manage_url: string; rebook_url: string };
export type Message = { subject: string; text: string; html: string };

const ROLES: Record<string, string> = { homeowner: 'a homeowner', property_manager: 'a property manager', host: 'a host', other: 'other' };

/** @param written the owner's own words for this one email; they replace the body as they are, with no placeholders. */
export function compose(kind: EmailKind, b: Person, s: Settings, links: Links, opts: { code?: string; written?: string | null } = {}): Message {
  const at = Date.parse(b.start_utc);
  const estimate = [b.estimate_address, b.estimate_summary].filter(Boolean).join('\n');
  const values: Record<string, string> = {
    first_name: b.first_name ?? '', full_name: `${b.first_name ?? ''} ${b.last_name ?? ''}`.trim(), email: b.email, role: ROLES[b.role] ?? b.role,
    note: b.note || '(none)', estimate: estimate ? `\nTheir estimate: ${estimate}` : '',
    time: fullLabel(at, b.visitor_tz), owner_time: fullLabel(at, s.tz), code: opts.code ?? '', contact_email: s.contact_email ?? '', ...links,
    // The code goes to an address nobody has proven yet: a link there could hand a stranger the booking.
    ...(kind === 'code' ? { manage_url: '', rebook_url: '' } : {}),
  };
  const fill = (t: string) => t.replace(/\{([a-z_]+)\}/g, (all, name) => (Object.hasOwn(values, name) ? values[name] : all));
  const own = s.email_texts?.[kind] ?? {};
  const subject = oneLine(fill(own.subject || DEFAULTS[kind].subject)).slice(0, 200);
  let text = opts.written || fill(own.body || DEFAULTS[kind].body);
  if (kind === 'code' && !text.includes(opts.code ?? '')) text += `\n\nYour code: ${opts.code}`;
  if (kind !== 'code' && !TO_OWNER.includes(kind)) { // always there, whatever the owner wrote
    if (['another_time', 'expired'].includes(kind) && !text.includes(links.rebook_url)) text += `\n\nPick another time: ${links.rebook_url}`;
    if (!text.includes(`Change or cancel: ${links.manage_url}`)) text += `\n\nChange or cancel: ${links.manage_url}`;
  }
  return { subject, text, html: toHtml(text, links.manage_url.split('#')[0]) };
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** @param managePage our own page; only links to it, with a well-formed key, become clickable. */
export function toHtml(text: string, managePage: string): string {
  const page = managePage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${page}#manage=[0-9a-f.-]{101}(?:&rebook=1)?)`));
  const body = parts.map((p, i) => (i % 2 ? `<a href="${escapeHtml(p)}">${escapeHtml(p)}</a>` : escapeHtml(p).replace(/\n/g, '<br>\n'))).join('');
  return `<!doctype html><html><body style="font-family:sans-serif;font-size:16px;line-height:1.5">${body}</body></html>`;
}
