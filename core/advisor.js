// @ts-check
// Advisor: deterministic, plain-language suggestions about WHAT to rent out and WHEN, from a host's own data.
// Pure: no I/O, no clock (`now` is injected), no model, no market data. Every figure in a suggestion is counted
// from the input; nothing is estimated. Dates are worked out in each property's own time zone.

/**
 * @typedef {Object} Suggestion
 * @property {string} id
 * @property {string} kind
 * @property {1|2|3} priority  1 = act now
 * @property {string|null} placeId
 * @property {string|null} spaceId
 * @property {string} title    at most 70 characters
 * @property {string} detail   one or two plain sentences
 * @property {Record<string, any>} facts
 * @property {{type: 'open-space'|'add-site'|'connect-calendar'|'add-space'|'create-listing'|'none', spaceId?: string, placeId?: string, channel?: string, ideaKey?: string, label: string}} action
 */

const DEFAULT_TZ = 'America/Los_Angeles';
const DAY_MS = 86400000;
const KIND_ORDER = ['sync-error', 'no-calendar', 'feed-not-read', 'stale-sync', 'no-site', 'no-space', 'idea-not-added',
  'open-weekend', 'mostly-booked', 'mostly-open', 'busy-day'];
const MAX_TITLE = 70;
const WEEKENDS = 4;
/** Kinds of space rented by the night. */
const STAY_CATEGORIES = new Set(['entire_home', 'private_room', 'adu']);
const MAX_IDEAS = 3;
const MIN_BOOKINGS_FOR_BUSY_DAY = 8;
const STALE_MS = 24 * 3600000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Idea key -> the space category it would be. Anything not listed never matches. */
const IDEA_CATEGORY = Object.freeze({
  entire_home: 'entire_home', adu: 'adu', private_room: 'private_room', backyard: 'backyard', yard_campsite: 'backyard',
  pool: 'pool', workspace: 'studio', parking_spot: 'parking_spot', rv_parking: 'parking_spot', lot_parking: 'parking_spot',
  garage_storage: 'garage', attic_storage: 'storage', basement_storage: 'storage', warehouse_storage: 'storage',
});

/** @param {any} v */
const arr = (v) => (Array.isArray(v) ? v : []);
/** @param {any} v */
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
/** @param {any} v @returns {number} ms, or NaN when missing or unparseable */
const ms = (v) => (typeof v === 'string' && v ? Date.parse(v) : NaN);

// ---------- time zone helpers ----------

/** @type {Map<string, Intl.DateTimeFormat>} */
const fmtCache = new Map();
/** @param {any} tz @returns {string} */
function validTz(tz) {
  if (typeof tz !== 'string' || !tz) return DEFAULT_TZ;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return DEFAULT_TZ; }
}
/** @param {string} tz */
function fmt(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    fmtCache.set(tz, f);
  }
  return f;
}
/** @param {number} t @param {string} tz @returns {Record<string, number>} */
function partsAt(t, tz) {
  /** @type {Record<string, number>} */
  const o = {};
  for (const p of fmt(tz).formatToParts(new Date(t))) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return o;
}
/** Local calendar day of an instant, as whole days since 1970-01-01 (a "day number"). */
function dayOf(t, tz) {
  const p = partsAt(t, tz);
  return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY_MS);
}
/** The instant (ms) at which a local day number begins in `tz`. */
function dayStart(dayNum, tz) {
  const guess = dayNum * DAY_MS;
  const offAt = (/** @type {number} */ t) => { const p = partsAt(t, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000; };
  const first = guess - offAt(guess);
  return guess - offAt(first);
}
/** @param {number} dayNum @returns {number} 0 = Sunday */
const weekdayOfDay = (dayNum) => new Date(dayNum * DAY_MS).getUTCDay();
/** @param {number} dayNum */
function monthDay(dayNum) { const d = new Date(dayNum * DAY_MS); return { m: MONTHS[d.getUTCMonth()], d: d.getUTCDate() }; }
/** "Dec 5–7" or "Nov 28–Dec 1" for a Friday day number (Friday through Sunday). */
function weekendLabel(fridayDay) {
  const a = monthDay(fridayDay), b = monthDay(fridayDay + 2);
  return a.m === b.m ? `${a.m} ${a.d}–${b.d}` : `${a.m} ${a.d}–${b.m} ${b.d}`;
}

// ---------- text helpers ----------

/** @param {string} s @param {number} n */
function clip(s, n) { return s.length <= n ? s : `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…`; }
/** Build a title that fits 70 characters by shortening only the name placed in it. */
function fitTitle(/** @type {(name: string) => string} */ build, /** @type {string} */ name) {
  for (let n = name.length; n >= 4; n--) { const t = build(clip(name, n)); if (t.length <= MAX_TITLE) return t; }
  return clip(build(clip(name, 4)), MAX_TITLE);
}
/** @param {number} cents */
const dollars = (cents) => {
  if (!Number.isFinite(cents)) return 'not available';
  const d = Math.round(cents / 100) || 0; // never "-0"
  return `${d < 0 ? '−' : ''}$${Math.abs(d).toLocaleString('en-US')}`;
};
/** @param {number} n @param {string} one @param {string} many */
const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * @param {Parameters<typeof advise>[0]} input
 * @param {{maxItems?: number, horizonDays?: number}} [opts]
 * @returns {Suggestion[]}
 */
export function advise(input, opts) {
  const inp = input ?? /** @type {any} */ ({});
  const nowMs = ms(inp.now);
  if (!Number.isFinite(nowMs)) return [];
  const maxItems = isNum(opts?.maxItems) && /** @type {number} */ (opts?.maxItems) >= 0 ? Math.floor(/** @type {number} */ (opts?.maxItems)) : 8;
  const horizon = isNum(opts?.horizonDays) && /** @type {number} */ (opts?.horizonDays) >= 1 ? Math.floor(/** @type {number} */ (opts?.horizonDays)) : 30;
  const siteNames = inp.siteNames && typeof inp.siteNames === 'object' ? inp.siteNames : {};
  const siteName = (/** @type {string} */ ch) => (typeof siteNames[ch] === 'string' && siteNames[ch] ? siteNames[ch] : String(ch));

  const properties = arr(inp.properties).filter((p) => p && p.id != null);
  const spaces = arr(inp.spaces).filter((s) => s && s.id != null);
  const listings = arr(inp.listings).filter((l) => l && l.space_id != null);
  const imports = arr(inp.imports).filter((i) => i && i.space_id != null);
  const feeds = arr(inp.feeds).filter((f) => f && f.space_id != null);
  const reservations = arr(inp.reservations).filter((r) => r && r.space_id != null);

  const propById = new Map(properties.map((p) => [p.id, p]));
  const spaceById = new Map(spaces.map((s) => [s.id, s]));
  const spaceTitle = (/** @type {any} */ s) => (typeof s.title === 'string' && s.title ? s.title : 'Untitled space');
  const tzOfSpace = (/** @type {any} */ s) => validTz(propById.get(s.property_id)?.timezone);
  const live = (/** @type {any} */ l) => l.status === 'pending' || l.status === 'live';

  // space -> related set: itself, its ancestors and its descendants (like related() in host/index.html)
  const childrenOf = new Map();
  for (const s of spaces) { if (s.parent_space_id != null) { if (!childrenOf.has(s.parent_space_id)) childrenOf.set(s.parent_space_id, []); childrenOf.get(s.parent_space_id).push(s.id); } }
  const relatedOf = (/** @type {any} */ id) => {
    const out = new Set([id]);
    const stack = [id];
    while (stack.length) { const c = stack.pop(); for (const k of childrenOf.get(c) ?? []) if (!out.has(k)) { out.add(k); stack.push(k); } }
    let p = spaceById.get(id)?.parent_space_id;
    for (let n = 0; p != null && n < 50 && !out.has(p); n++) { out.add(p); p = spaceById.get(p)?.parent_space_id; }
    return out;
  };

  // reservations with parsed times; unparseable rows are skipped
  const rows = [];
  for (const r of reservations) {
    const a = ms(r.starts_at), b = ms(r.ends_at);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
    rows.push({ space_id: r.space_id, kind: r.kind, a, b });
  }

  /** @type {Suggestion[]} */
  const out = [];
  /** @param {Omit<Suggestion, 'detail'|'facts'> & {detail: string, facts: Record<string, any>}} s */
  const push = (s) => { out.push(s); };

  // ----- per live listing: sync-error, no-calendar, feed-not-read, stale-sync -----
  for (const s of spaces) {
    const ls = listings.filter((l) => l.space_id === s.id && live(l));
    const name = spaceTitle(s);
    const seen = new Set();
    for (const l of ls) {
      if (seen.has(l.channel)) continue;
      seen.add(l.channel);
      if (!imports.some((i) => i.space_id === s.id && i.channel === l.channel)) {
        const site = siteName(l.channel);
        push({
          id: `no-calendar:${s.id}:${l.channel}`, kind: 'no-calendar', priority: 1, placeId: s.property_id ?? null, spaceId: s.id,
          title: fitTitle((n) => `Add ${site}'s calendar link for “${n}”`, name),
          detail: `Without it Everyspace cannot see what ${site} has booked, so the same dates could be sold twice.`,
          facts: { channel: l.channel },
          action: { type: 'connect-calendar', spaceId: s.id, channel: l.channel, label: `Add ${site}'s calendar link` },
        });
      }
    }
    for (const i of imports.filter((x) => x.space_id === s.id)) {
      const site = siteName(i.channel);
      if (i.last_status === 'error') {
        push({
          id: `sync-error:${s.id}:${i.channel}`, kind: 'sync-error', priority: 1, placeId: s.property_id ?? null, spaceId: s.id,
          title: fitTitle((n) => `Everyspace can't read ${site}'s calendar for “${n}”.`, name),
          detail: `Check that the calendar link you copied from ${site} is still correct, then add it again if it is not.`,
          facts: { channel: i.channel, ...(typeof i.last_error === 'string' && i.last_error ? { lastError: i.last_error } : {}) },
          action: { type: 'connect-calendar', spaceId: s.id, channel: i.channel, label: `Fix ${site}'s calendar link` },
        });
      } else {
        const t = ms(i.last_synced_at);
        if (Number.isFinite(t) && nowMs - t > STALE_MS) {
          const hours = Math.floor((nowMs - t) / 3600000);
          const ago = hours >= 48 ? `${Math.floor(hours / 24)} days` : `${hours} hours`;
          push({
            id: `stale-sync:${s.id}:${i.channel}`, kind: 'stale-sync', priority: 2, placeId: s.property_id ?? null, spaceId: s.id,
            title: fitTitle((n) => `${site}'s calendar for “${n}” is out of date`, name),
            detail: `Everyspace last read it ${ago} ago. Open the space to see what is holding it up.`,
            facts: { channel: i.channel, hoursSinceSync: hours, lastSyncedAt: i.last_synced_at },
            action: { type: 'open-space', spaceId: s.id, channel: i.channel, label: 'Open this space' },
          });
        }
      }
    }
    for (const f of feeds.filter((x) => x.space_id === s.id)) {
      if (f.last_fetched_at == null) {
        const site = siteName(f.for_channel);
        push({
          id: `feed-not-read:${s.id}:${f.for_channel}`, kind: 'feed-not-read', priority: 2, placeId: s.property_id ?? null, spaceId: s.id,
          title: fitTitle((n) => `${site} has not read Everyspace's link for “${n}” yet.`, name),
          detail: `Paste Everyspace's link into ${site} so it can see your other bookings.`,
          facts: { channel: f.for_channel },
          action: { type: 'connect-calendar', spaceId: s.id, channel: f.for_channel, label: `Finish setting up ${site}` },
        });
      }
    }
    if (!ls.length) {
      push({
        id: `no-site:${s.id}`, kind: 'no-site', priority: 2, placeId: s.property_id ?? null, spaceId: s.id,
        title: fitTitle((n) => `Add the sites “${n}” is listed on`, name),
        detail: 'Everyspace can only keep your dates safe on sites you tell it about.',
        facts: { liveListings: 0 },
        action: { type: 'add-site', spaceId: s.id, label: 'Add a site' },
      });
    }
  }

  // ----- places with no spaces -----
  for (const p of properties) {
    if (!spaces.some((s) => s.property_id === p.id)) {
      const pname = typeof p.title === 'string' && p.title ? p.title : 'your place';
      push({
        id: `no-space:${p.id}`, kind: 'no-space', priority: 2, placeId: p.id, spaceId: null,
        title: fitTitle((n) => `Add something to rent at ${n}`, pname),
        detail: 'A place needs at least one space, such as a room, a yard or a parking spot, before Everyspace can protect its dates.',
        facts: { spaces: 0 },
        action: { type: 'add-space', placeId: p.id, label: 'Add a space' },
      });
    }
  }

  // ----- ideas from the owner's estimate -----
  const ideas = [];
  for (const idea of arr(inp.ideas)) {
    if (!idea || typeof idea.key !== 'string' || typeof idea.label !== 'string' || !propById.has(idea.placeId)) continue;
    // a stay-length option ("entire_home--30plus", "adu--lease") is the same kind of space as its base
    const baseKey = idea.key.replace(/--[a-z0-9]{2,12}$/, '');
    const cat = Object.prototype.hasOwnProperty.call(IDEA_CATEGORY, baseKey) ? /** @type {Record<string,string>} */ (IDEA_CATEGORY)[baseKey] : null;
    if (cat && spaces.some((s) => s.property_id === idea.placeId && s.category === cat)) continue;
    // an idea with no matching kind of space (a garden bed, a beehive site) is added under its own name: a space at that place
    // with the same name means it has been added
    const label = idea.label.trim().toLowerCase();
    if (label && spaces.some((s) => s.property_id === idea.placeId && typeof s.title === 'string' && s.title.trim().toLowerCase() === label)) continue;
    ideas.push(idea);
  }
  ideas.sort((x, y) => {
    const hx = isNum(x.highCents) ? x.highCents : -Infinity, hy = isNum(y.highCents) ? y.highCents : -Infinity;
    return hy - hx || (x.label < y.label ? -1 : x.label > y.label ? 1 : 0);
  });
  let ideaCount = 0;
  const ideaIds = new Set();
  for (const idea of ideas) {
    if (ideaCount >= MAX_IDEAS) break;
    const id = `idea-not-added:${idea.placeId}:${idea.key}`;
    if (ideaIds.has(id)) continue;
    ideaIds.add(id); ideaCount++;
    const place = propById.get(idea.placeId);
    const pname = typeof place.title === 'string' && place.title ? place.title : 'your place';
    const money = isNum(idea.lowCents) && isNum(idea.highCents) && idea.lowCents <= idea.highCents; // a range, low end first
    push({
      id, kind: 'idea-not-added', priority: 2, placeId: idea.placeId, spaceId: null,
      title: fitTitle((n) => `Add “${clip(idea.label, 30)}” at ${n}`, pname),
      // a figure no verified local rule was applied to (or not known to have been) says so in the same sentence
      detail: `${money ? `Your estimate put it at about ${dollars(idea.lowCents)} to ${dollars(idea.highCents)} a year${idea.rulesApplied === true ? '' : idea.rulesCoverage === 'no_rule_on_file' ? '; no local rule is on file for this use: check before renting' : ', but local rules were NOT applied to that figure: check them before you rely on it'}. ` : ''}You have not added it as a space yet.`,
      facts: { ideaKey: idea.key, label: idea.label, ...(money ? { lowCents: idea.lowCents, highCents: idea.highCents, rulesApplied: idea.rulesApplied === true, rulesCoverage: idea.rulesApplied === true ? 'full' : idea.rulesCoverage === 'no_rule_on_file' ? 'no_rule_on_file' : 'none' } : {}) },
      action: { type: 'create-listing', placeId: idea.placeId, ideaKey: idea.key, label: `Add “${idea.label}”` },
    });
  }

  // ----- calendar-based advice (only where the calendar can be trusted) -----
  for (const s of spaces) {
    const tz = tzOfSpace(s);
    const name = spaceTitle(s);
    const hasLive = listings.some((l) => l.space_id === s.id && live(l));
    const hasOk = imports.some((i) => i.space_id === s.id && i.last_status === 'ok');
    const fam = relatedOf(s.id);
    const qty = isNum(s.quantity) && s.quantity > 1 ? Math.floor(s.quantity) : 1;
    const mine = rows.filter((r) => fam.has(r.space_id));
    const today = dayOf(nowMs, tz);
    // A stay (home, room, guest house) is booked by the night. Anything else (a pool, a yard, parking) is booked by the hour or
    // the day, and the calendar only shows that a day has a booking, not how much of it: the wording says so.
    const stay = STAY_CATEGORIES.has(s.category);
    /** @param {number} day @returns {{booked: boolean, closed: boolean}} */
    const state = (day) => {
      const a = dayStart(day, tz), b = dayStart(day + 1, tz);
      let bookings = 0, blocked = false;
      for (const r of mine) {
        if (r.a < b && r.b > a) { if (r.kind === 'booking') bookings++; else blocked = true; }
      }
      const booked = bookings >= qty;
      return { booked, closed: booked || blocked };
    };

    let gotMostlyOpen = false;
    if (hasLive && hasOk) {
      let bookedNights = 0;
      for (let i = 0; i < horizon; i++) if (state(today + i).booked) bookedNights++;
      const bookedMin = Math.ceil(horizon * 0.8), openMax = Math.floor(horizon * 0.1);
      if (bookedNights >= bookedMin) {
        push({
          id: `mostly-booked:${s.id}`, kind: 'mostly-booked', priority: 3, placeId: s.property_id ?? null, spaceId: s.id,
          title: fitTitle((n) => (stay ? `“${n}” is booked ${bookedNights} of the next ${horizon} nights.` : `“${n}” has a booking on ${bookedNights} of the next ${horizon} days.`), name),
          detail: stay ? 'That can mean there is room to charge more. Everyspace has no price data for your area, so try a small change and watch.'
            : 'It is in steady use. The calendar shows that a day has a booking, not how many hours of it are taken.',
          facts: { bookedNights, horizonDays: horizon },
          action: { type: 'open-space', spaceId: s.id, label: 'Open this space' },
        });
      } else if (bookedNights <= openMax) {
        gotMostlyOpen = true;
        push({
          id: `mostly-open:${s.id}`, kind: 'mostly-open', priority: 3, placeId: s.property_id ?? null, spaceId: s.id,
          title: fitTitle((n) => (stay ? `“${n}” has ${bookedNights} booked ${plural(bookedNights, 'night', 'nights')} in the next ${horizon}.` : `“${n}” has a booking on ${bookedNights} of the next ${horizon} days.`), name),
          detail: 'Check that the dates are open on every site it is listed on.',
          facts: { bookedNights, horizonDays: horizon },
          action: { type: 'open-space', spaceId: s.id, label: 'Open this space' },
        });
      }
      if (!gotMostlyOpen) {
        let friday = today;
        while (weekdayOfDay(friday) !== 5) friday++;
        /** @type {number[]} */
        const open = [];
        for (let w = 0; w < WEEKENDS; w++) {
          const f = friday + 7 * w;
          // a stay's weekend is Friday and Saturday night; for anything else it is Saturday and Sunday
          if (stay ? !state(f).closed && !state(f + 1).closed : !state(f + 1).closed && !state(f + 2).closed) open.push(f);
        }
        if (open.length) {
          const label = weekendLabel(open[0]);
          push({
            id: `open-weekend:${s.id}`, kind: 'open-weekend', priority: 3, placeId: s.property_id ?? null, spaceId: s.id,
            title: fitTitle((n) => (stay ? `“${n}” is open the weekend of ${label}` : `“${n}” has no bookings the weekend of ${label}`), name),
            detail: stay ? `It is open ${open.length} of the next ${WEEKENDS} weekends, counting Friday and Saturday nights.`
              : `It has no bookings on ${open.length} of the next ${WEEKENDS} weekends, counting Saturday and Sunday.`,
            facts: { nearestWeekend: label, nearestFriday: dayToIso(open[0]), openWeekends: open.length, weekendsChecked: WEEKENDS },
            action: { type: 'open-space', spaceId: s.id, label: 'Open this space' },
          });
        }
      }
    }

    // busy-day: counts only this space's own confirmed bookings
    const own = rows.filter((r) => r.space_id === s.id && r.kind === 'booking');
    if (own.length >= MIN_BOOKINGS_FOR_BUSY_DAY) {
      const counts = [0, 0, 0, 0, 0, 0, 0];
      for (const r of own) counts[weekdayOfDay(dayOf(r.a, tz))]++;
      let best = 0;
      for (let d = 1; d < 7; d++) if (counts[d] > counts[best]) best = d;
      if (counts[best] * 100 >= own.length * 40) {
        push({
          id: `busy-day:${s.id}`, kind: 'busy-day', priority: 3, placeId: s.property_id ?? null, spaceId: s.id,
          title: fitTitle((n) => `${counts[best]} of your ${own.length} bookings of “${n}” start on a ${WEEKDAYS[best]}.`, name),
          detail: `${WEEKDAYS[best]} is your most common start day. Make sure the nights before it are easy to book.`,
          facts: { weekday: WEEKDAYS[best], startsOnWeekday: counts[best], bookings: own.length },
          action: { type: 'open-space', spaceId: s.id, label: 'Open this space' },
        });
      }
    }
  }

  // ----- order, dedupe, cut -----
  const seenIds = new Set();
  const unique = out.filter((s) => (seenIds.has(s.id) ? false : (seenIds.add(s.id), true)));
  unique.sort((x, y) => x.priority - y.priority
    || KIND_ORDER.indexOf(x.kind) - KIND_ORDER.indexOf(y.kind)
    || (x.title < y.title ? -1 : x.title > y.title ? 1 : 0)
    || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return unique.slice(0, maxItems);
}

/** @param {number} dayNum @returns {string} YYYY-MM-DD */
function dayToIso(dayNum) { return new Date(dayNum * DAY_MS).toISOString().slice(0, 10); }
