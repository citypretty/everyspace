// The owner's real calendar: when they are busy, and the call itself with its Meet link. Google emails the invitation, the change and
// the cancellation (sendUpdates=all).
import type { CalendarPort, NewEvent } from '../ports.ts';
import type { Busy } from '../slots.ts';
import { DAY, HOUR, iso } from '../time.ts';
import { GoogleError, accessToken, api, refused } from './oauth.ts';
import type { Google, Trouble } from './oauth.ts';

const API = 'https://www.googleapis.com/calendar/v3';
const EVENTS = `${API}/calendars/primary/events`;
const TELL_GUESTS = 'conferenceDataVersion=1&sendUpdates=all';
const eventUrl = (id: string) => `${EVENTS}/${encodeURIComponent(id)}`;

/** Google shows a description as HTML. The invitation is plain text, so what looks like a tag must stay text. */
const plain = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function eventBody(e: NewEvent, guests: string[], requestId = e.event_id) {
  return {
    id: e.event_id, summary: e.title, description: plain(e.description),
    start: { dateTime: e.start_utc }, end: { dateTime: e.end_utc },
    attendees: [...new Set([e.attendee, ...guests])].map((email) => ({ email })),
    guestsCanInviteOthers: false,
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] },
    conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } } },
  };
}

// deno-lint-ignore no-explicit-any
export function meetLink(event: any): string | null {
  const video = event?.conferenceData?.entryPoints?.find((p: { entryPointType?: string }) => p.entryPointType === 'video')?.uri ?? event?.hangoutLink;
  return typeof video === 'string' && /^https:\/\/meet\.google\.com\/[a-z0-9-]+/.test(video) ? video : null;
}

const PROBLEMS: Record<Trouble, string> = {
  revoked: 'Google no longer accepts the permission. Press "Connect Google" again.',
  not_connected: 'Google is not connected yet. Press "Connect Google".',
  key: 'The saved permission cannot be opened with the current key. Press "Connect Google" again.',
  client: 'Google does not accept the client id or the client secret. Check the function secrets.',
  refused: 'Google refused the calendar check. Is the Google Calendar API switched on in the Google project?',
  down: 'Google did not answer. This often passes by itself.',
};

export function googleCalendar(g: Google): CalendarPort {
  /** Unknown is never "free": anything but a clear answer is an error. */
  async function busyBetween(from: number, to: number): Promise<Busy[]> {
    const r = await api(g, 'POST', `${API}/freeBusy`, { timeMin: iso(from), timeMax: iso(to), timeZone: 'UTC', items: [{ id: 'primary' }] });
    const [cal] = Object.values(r.body?.calendars ?? {}) as { busy?: Busy[]; errors?: unknown[] }[];
    if (r.status !== 200 || !cal || cal.errors?.length || !Array.isArray(cal.busy)) throw refused(g, 'freebusy', r);
    // Google joins neighbouring events into one stretch. Cut to what was asked, so our own event is recognised next to another call.
    return cal.busy.map((b) => ({ start: iso(Math.max(Date.parse(b.start), from)), end: iso(Math.min(Date.parse(b.end), to)) }));
  }

  /** Waits a little for the video link, which Google makes in the background. */
  async function withLink(event: any): Promise<{ event_id: string; meet_url: string }> { // deno-lint-ignore-line no-explicit-any
    for (let i = 0; ; i++) {
      const meet_url = meetLink(event);
      if (meet_url) return { event_id: event.id, meet_url };
      if (i >= 4 || event?.conferenceData?.createRequest?.status?.statusCode === 'failure') { g.log('google_no_meet_link'); throw new GoogleError('refused'); }
      await g.sleep(400 * 2 ** i);
      const r = await api(g, 'GET', eventUrl(event.id));
      if (r.status !== 200) throw refused(g, 'event_get', r);
      event = r.body;
    }
  }

  return {
    async freeBusy(from, to) {
      const out: Busy[] = []; const end = Date.parse(to);
      // A month at a time: Google refuses very long stretches, and the settings allow 60 working days.
      for (let at = Date.parse(from); at < end; at += 30 * DAY) out.push(...await busyBetween(at, Math.min(at + 30 * DAY, end)));
      return out;
    },

    async createEvent(e) {
      const made = await api(g, 'POST', `${EVENTS}?${TELL_GUESTS}`, eventBody(e, g.cfg.guests));
      if (made.status === 200) return await withLink(made.body);
      if (made.status !== 409) throw refused(g, 'event_create', made);

      // An earlier try got through. Look at that event before touching it: every change emails the guests.
      const old = await api(g, 'GET', eventUrl(e.event_id));
      if (old.status !== 200) throw refused(g, 'event_get', old);
      const noLink = !meetLink(old.body) && old.body.conferenceData?.createRequest?.status?.statusCode !== 'pending';
      const sameTime = Date.parse(old.body.start?.dateTime) === Date.parse(e.start_utc);
      if (old.body.status !== 'cancelled' && sameTime && !noLink) return await withLink(old.body);
      const { id: _id, conferenceData, ...rest } = eventBody(e, g.cfg.guests, `${e.event_id}-${g.now()}`); // a used request id is ignored
      const fixed = await api(g, 'PATCH', `${eventUrl(e.event_id)}?${TELL_GUESTS}`, { ...rest, status: 'confirmed', ...(noLink ? { conferenceData } : {}) });
      if (fixed.status !== 200) throw refused(g, 'event_change', fixed);
      return await withLink(fixed.body);
    },

    async updateEvent(event_id, change) {
      const r = await api(g, 'PATCH', `${eventUrl(event_id)}?${TELL_GUESTS}`, { start: { dateTime: change.start_utc }, end: { dateTime: change.end_utc } });
      if (r.status !== 200) throw refused(g, 'event_change', r);
    },

    async cancelEvent(event_id) {
      const r = await api(g, 'DELETE', `${eventUrl(event_id)}?sendUpdates=all`);
      if (![200, 204, 404, 410].includes(r.status)) throw refused(g, 'event_cancel', r);
    },

    /** Asks Google for a fresh token (this also keeps the permission from going stale after 6 months) and looks at the next hour. */
    async health() {
      let problem: Trouble | null = null;
      try {
        await accessToken(g, { force: true });
        await busyBetween(g.now(), g.now() + HOUR);
      } catch (e) { problem = e instanceof GoogleError ? e.code : 'down'; }
      await g.db('google_checked', { now: iso(g.now()), problem });
      return problem ? { ok: false, problem: PROBLEMS[problem] } : { ok: true };
    },
  };
}
