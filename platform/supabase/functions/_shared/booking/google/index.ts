// Puts the Google pieces together. Used when BOOKING_BACKEND=google, and by the connect function at any time.
import { escapeHtml } from '../emails.ts';
import type { CalendarPort, Db, MailPort } from '../ports.ts';
import { iso } from '../time.ts';
import { email } from '../validate.ts';
import { googleCalendar } from './calendar.ts';
import { readKeys } from './crypto.ts';
import { googleMail, sendLastWords } from './gmail.ts';
import type { Google } from './oauth.ts';

export type GoogleBackend = { google: Google; calendar: CalendarPort; mail: MailPort };

const ALERT = {
  subject: 'EverySpace calls: please connect Google again',
  text: 'Hello,\n\nGoogle no longer lets EverySpace use your calendar and send emails. Until this is fixed, visitors cannot book a call; they see your contact address instead.\n\n'
    + 'What to do: open the admin page, go to Calls, then Settings, and press "Connect Google".\n\nIf you already did, you can ignore this email.',
};

/** Tells the owners once. The mailbox lost its permission too, so this only leaves if an access token is still good for some minutes;
 *  if not, it stays in booking_outbox as failed. The red flag in the admin page is the sure sign. */
async function alertOwners(g: Google): Promise<void> {
  const now = iso(g.now());
  const s = await g.db('settings_get', { now });
  for (const to of s.owner_emails.length ? s.owner_emails : s.contact_email ? [s.contact_email] : []) {
    const row = await g.db('mail_reserve', { now, kind: 'google_alert', to, subject: ALERT.subject, body: ALERT.text });
    if (row.blocked) continue;
    let ok = true;
    try { await sendLastWords(g, { to, ...ALERT, html: `<p>${escapeHtml(ALERT.text).replace(/\n/g, '<br>\n')}</p>` }); } catch { ok = false; g.log('google_alert_not_sent'); }
    await g.db('mail_done', { now, id: row.id, ok });
  }
}

export function googleBackend(google: Google): GoogleBackend {
  google.onBroken = () => alertOwners(google);
  return { google, calendar: googleCalendar(google), mail: googleMail(google) };
}

/** Function secrets, set by the owner in the Supabase dashboard and never in a file:
 *    BOOKING_GOOGLE_CLIENT_ID, BOOKING_GOOGLE_CLIENT_SECRET   from the Google project
 *    BOOKING_GOOGLE_ACCOUNT     the one Google address that may connect
 *    BOOKING_GOOGLE_TOKEN_KEY   32 random bytes in base64 (openssl rand -base64 32); "new,old" while replacing a key
 *    BOOKING_EXTRA_GUESTS       optional: up to 5 more addresses invited to every call, separated by commas
 *  null when something is missing or malformed. */
export function googleFromEnv(env: (name: string) => string, tools: Pick<Google, 'db' | 'now' | 'log'>): GoogleBackend | null {
  try {
    const guests = env('BOOKING_EXTRA_GUESTS').split(',').map((x) => x.trim()).filter(Boolean).map((x) => email(x));
    const cfg = { clientId: env('BOOKING_GOOGLE_CLIENT_ID').trim(), clientSecret: env('BOOKING_GOOGLE_CLIENT_SECRET').trim(), account: email(env('BOOKING_GOOGLE_ACCOUNT')),
      keys: env('BOOKING_GOOGLE_TOKEN_KEY').trim(), redirectUri: `${env('SUPABASE_URL')}/functions/v1/booking-google-connect/callback`, guests };
    if (!cfg.clientId || !cfg.clientSecret || !readKeys(cfg.keys) || guests.length > 5 || !/^https:\/\//.test(cfg.redirectUri)) return null;
    return googleBackend({ ...tools, cfg, fetch: (...a) => fetch(...a), sleep: (ms) => new Promise((done) => setTimeout(done, ms)) });
  } catch { return null; }
}
