// The list of open times and the time zone picker, shared by the booking window (booking.js) and the "change or cancel" page (manage.js).
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const svg = (d, cls = '') => `<svg class="bk-icon ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
const FALLBACK_ZONES = ['America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'Europe/London', 'Europe/Paris', 'Asia/Tokyo', 'Australia/Sydney', 'UTC'];

export const detectZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles'; } catch { return 'America/Los_Angeles'; } };
const zoneName = (tz) => tz.split('/').pop().replace(/_/g, ' ');
export const when = (iso, tz) => {
  const date = new Date(iso);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }).format(date);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(date).replace(/ /g, ' ');
  return `${day}, ${time} (${zoneName(tz)})`;
};

export const mail = (address) => (address ? `<p>Email us at <a href="mailto:${esc(address)}">${esc(address)}</a> and we'll find a time.</p>` : '<p>Please try again later.</p>');

export function zonePicker(tz) {
  let zones;
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { zones = FALLBACK_ZONES; }
  if (!zones.includes(tz)) zones = [tz, ...zones];
  return `<div class="bk-zone">
    <p>Times are shown in your time zone, <strong data-zone>${esc(zoneName(tz))}</strong></p>
    <label for="bk-tz" class="bk-sr">Change time zone</label>
    <select id="bk-tz">${zones.map((z) => `<option value="${esc(z)}"${z === tz ? ' selected' : ''}>${esc(z.replace(/_/g, ' '))}</option>`).join('')}</select>
  </div>`;
}

// `own(start_utc)`: this visitor holds that time, so it is not "taken" for them
export function timesList({ slots, loading, own = () => false }) {
  if (loading) return `<div class="bk-skeleton" role="status"><span class="bk-sr">Loading open times</span>${'<div class="bk-skel-row" aria-hidden="true"><i></i><i></i><i></i><i></i></div>'.repeat(4)}</div>`;
  if (!slots) return '';
  if (slots.paused || slots.unavailable) return `<div class="bk-empty" data-state="paused"><h3>Online booking is ${slots.paused ? 'paused' : 'unavailable'} right now</h3>${mail(slots.contact_email)}</div>`;
  const days = slots.days ?? [];
  if (!days.some((d) => d.times.some((t) => !t.taken || own(t.start_utc)))) return `<div class="bk-empty" data-state="full"><h3>No times left in the next two weeks</h3>${mail(slots.contact_email)}</div>`;
  const groups = [['this', 'This week'], ['next', 'Next week'], ['later', 'Later']];
  return groups.map(([key, title]) => {
    const mine = days.filter((d) => d.week === key && d.times.length);
    if (!mine.length) return '';
    return `<section class="bk-week" data-week="${key}"><h3>${title}</h3>${mine.map((d) => `
      <div class="bk-day" role="group" aria-label="${esc(d.label)}" data-date="${esc(d.date)}">
        <h4>${esc(d.label)}</h4>
        <div class="bk-times">${d.times.map((t) => (t.taken && !own(t.start_utc)
    ? `<button type="button" class="bk-time bk-taken" aria-disabled="true" data-taken><span>${esc(t.label)}</span><span class="bk-sr"> taken</span></button>`
    : `<button type="button" class="bk-time" data-bk="pick" data-start="${esc(t.start_utc)}">${esc(t.label)}</button>`)).join('')}</div>
      </div>`).join('')}</section>`;
  }).join('');
}

