// Which start times are offered. Pure: settings, the current time, busy times and taken times in; days out.
//
// Rules
//  * The owner's hours are wall-clock hours in the owner's zone (settings.tz), so "12:00" stays 12:00 through daylight-saving changes.
//  * A call must END by the end of the window: 12:00-15:00 gives starts from 12:00 to 14:45.
//  * A working day is a day in settings.days that is not a day off. The window is the first N working days that still have a start
//    at least min_notice_hours away, so today counts only while it can still be booked.
//  * Days are cut and labelled in the VISITOR's zone: 2:45 PM Friday in Los Angeles is a Saturday for a visitor in Tokyo.
//  * "this" week = the Monday-to-Sunday week that holds the visitor's today. The week after is "next", and anything
//    beyond is "later" (10 working days usually reach a third week).
//  * A time the calendar shows as busy is left out. A time another visitor holds, or a day with no calls left, is `taken: true`.
import { DAY, HOUR, MINUTE, addDays, dateIn, dayLabel, iso, mondayOf, timeLabel, wallToUtc, weekday } from './time.ts';

export type Settings = {
  slot_minutes: number; days: number[]; window_working_days: number; min_notice_hours: number; max_per_day: number;
  hours: { start: string; end: string }[]; tz: string; days_off: string[]; paused: boolean;
  email_texts: Record<string, { subject?: string; body?: string }>; owner_emails: string[]; contact_email: string | null;
  mail_cap_reached: boolean;
  /** Emails the jobs have given up on (3 failures, or a day old). */
  mails_not_sent?: number;
};
export type Busy = { start: string; end: string };
export type Slot = { start: number; taken: boolean };
export type SlotDay = { date: string; label: string; week: 'this' | 'next' | 'later'; times: { start_utc: string; label: string; taken: boolean }[] };

const toMinutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const toHm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Every start the rules allow, before looking at who is busy. */
export function candidateStarts(s: Settings, now: number): number[] {
  const out: number[] = [];
  const earliest = now + s.min_notice_hours * HOUR;
  let date = dateIn(now, s.tz);
  for (let found = 0, i = 0; found < s.window_working_days && i < 400; i++, date = addDays(date, 1)) {
    if (!s.days.includes(weekday(date)) || s.days_off.includes(date)) continue;
    const starts = new Set<number>();
    for (const h of s.hours) {
      for (let m = toMinutes(h.start); m + s.slot_minutes <= toMinutes(h.end); m += s.slot_minutes) {
        const t = wallToUtc(date, toHm(m), s.tz);
        if (t !== null && t >= earliest) starts.add(t);
      }
    }
    if (starts.size) { found++; out.push(...[...starts].sort((a, b) => a - b)); }
  }
  return out;
}

export const overlaps = (start: number, end: number, busy: Busy[]) => busy.some((b) => Date.parse(b.start) < end && Date.parse(b.end) > start);

export function openSlots(s: Settings, now: number, busy: Busy[], takenStarts: string[]): Slot[] {
  const taken = new Set(takenStarts.map((t) => Date.parse(t)));
  const perDay = new Map<string, number>();
  for (const t of taken) { const d = dateIn(t, s.tz); perDay.set(d, (perDay.get(d) ?? 0) + 1); }
  return candidateStarts(s, now)
    .filter((t) => !overlaps(t, t + s.slot_minutes * MINUTE, busy))
    .map((t) => ({ start: t, taken: taken.has(t) || (perDay.get(dateIn(t, s.tz)) ?? 0) >= s.max_per_day }));
}

export function groupForVisitor(slots: Slot[], now: number, tz: string): SlotDay[] {
  const thisWeek = mondayOf(dateIn(now, tz)); const nextWeek = addDays(thisWeek, 7);
  const weekOf = (date: string) => { const m = mondayOf(date); return m === thisWeek ? 'this' : m === nextWeek ? 'next' : 'later'; };
  const days = new Map<string, SlotDay>();
  for (const { start, taken } of slots) {
    const date = dateIn(start, tz);
    let day = days.get(date);
    if (!day) days.set(date, day = { date, label: dayLabel(start, tz), week: weekOf(date), times: [] });
    day.times.push({ start_utc: iso(start), label: timeLabel(start, tz), taken });
  }
  return [...days.values()];
}

/** The stretch of time to ask the calendar about; null when nothing is offered. */
export function searchRange(s: Settings, now: number): { from: string; to: string } | null {
  const all = candidateStarts(s, now);
  return all.length ? { from: iso(all[0]), to: iso(Math.min(all[all.length - 1] + s.slot_minutes * MINUTE, now + 400 * DAY)) } : null;
}
