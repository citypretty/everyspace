// Clock and calendar arithmetic across time zones, with nothing but the built-in Intl (it knows every daylight-saving rule).
// A "date" is 'YYYY-MM-DD'; an instant is a number of milliseconds, always UTC.
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(tz: string, name: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${name}|${tz}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...options });
    if (formats.size > 500) formats.clear(); // zone names come from visitors: keep the cache small
    formats.set(key, f);
  }
  return f;
}
const plainSpaces = (s: string) => s.replace(/[\u202f\u00a0]/g, ' '); // newer ICU puts a narrow space before "PM"

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** What the wall clock in tz shows at this instant, written as if it were UTC. */
function wall(ms: number, tz: string): number {
  const f = format(tz, 'parts', { hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const p: Record<string, number> = {};
  for (const { type, value } of f.formatToParts(ms)) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
const offsetAt = (ms: number, tz: string) => wall(ms, tz) - Math.floor(ms / 1000) * 1000;

export const dateIn = (ms: number, tz: string) => new Date(wall(ms, tz)).toISOString().slice(0, 10);

/** The instant at which clocks in tz show this date and 'HH:MM'. A time that happens twice (autumn) gives the first one; a time
 *  that is skipped (spring) gives null. */
export function wallToUtc(date: string, hm: string, tz: string): number | null {
  const want = Date.parse(`${date}T${hm}:00Z`);
  const fits = [offsetAt(want - DAY, tz), offsetAt(want + DAY, tz)].map((o) => want - o).filter((t) => wall(t, tz) === want);
  return fits.length ? Math.min(...fits) : null;
}

export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** 1 = Monday ... 7 = Sunday */
export const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
export const mondayOf = (date: string) => addDays(date, 1 - weekday(date));

export const dayLabel = (ms: number, tz: string) => plainSpaces(format(tz, 'day', { weekday: 'long', month: 'long', day: 'numeric' }).format(ms));
export const timeLabel = (ms: number, tz: string) => plainSpaces(format(tz, 'time', { hour: 'numeric', minute: '2-digit', hour12: true }).format(ms));
/** "Tuesday, December 29 at 9:15 PM (Europe/Paris time)" */
export const fullLabel = (ms: number, tz: string) => `${dayLabel(ms, tz)} at ${timeLabel(ms, tz)} (${tz.replace(/_/g, ' ')} time)`;
export const iso = (t: number | string) => new Date(t).toISOString();
