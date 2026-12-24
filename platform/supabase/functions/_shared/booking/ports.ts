// The two doors to the outside world, and their pretend versions. Real Google versions are a later card: they implement these same
// two interfaces, and nothing else changes.
import type { Busy } from './slots.ts';

export type NewEvent = { event_id: string; start_utc: string; end_utc: string; title: string; description: string; attendee: string };
export interface CalendarPort {
  freeBusy(from: string, to: string): Promise<Busy[]>;
  /** Creates the event with a video link and invites the attendee. We choose event_id: calling twice with the same id MUST NOT invite
   *  twice, it returns the event that is already there (moved to this time if it had another one). */
  createEvent(e: NewEvent): Promise<{ event_id: string; meet_url: string }>;
  /** Moves the event; the calendar tells the attendee. */
  updateEvent(event_id: string, change: { start_utc: string; end_utc: string }): Promise<void>;
  /** Removes the event; the calendar tells the attendee. An event that does not exist (any more) is not an error. */
  cancelEvent(event_id: string): Promise<void>;
  health(): Promise<{ ok: boolean; problem?: string }>;
}
export type Mail = { to: string; subject: string; text: string; html: string };
export interface MailPort {
  /** True when nothing really leaves and the outbox may keep the full text, codes included (tests read it there). */
  readonly fake: boolean;
  send(mail: Mail): Promise<void>;
}

/** Runs one database operation (public.call_booking_rpc). Business refusals come back as { error }, real failures throw. */
// deno-lint-ignore no-explicit-any
export type Db = (op: string, args?: Record<string, unknown>) => Promise<any>;

export function fakeCalendar(db: Db, now: () => number): CalendarPort {
  const event = (what: string, args: Record<string, unknown>) => db('fake_event', { do: what, now: new Date(now()).toISOString(), ...args });
  return {
    freeBusy: async (from, to) => (await db('fake_free_busy', { from, to })).busy,
    async createEvent(e) { const r = await event('create', e); return { event_id: r.event_id, meet_url: r.meet_url }; },
    async updateEvent(event_id, change) { if (!(await event('update', { event_id, ...change })).found) throw new Error('no such event'); },
    async cancelEvent(event_id) { await event('cancel', { event_id }); },
    health: async () => ({ ok: true }),
  };
}

/** Sends nothing: every email is already written in booking_outbox before a MailPort is called. */
export const fakeMail = (): MailPort => ({ fake: true, send: async () => {} });
