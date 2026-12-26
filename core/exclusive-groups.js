// @ts-check
// Opportunities that cannot run at the same time, named. At most one option of each group goes into any combined figure.
// The optimizer enforces them (they are added to conflictsWith); the page says which option each group used.
// These add to the pairwise conflicts and shared resources in core/data/categories.js; they never remove one.

/** @typedef {import('./types.js').Opportunity} Opportunity */
/** @typedef {{id:string, label:string, members:string[]}} ExclusiveGroup */

const BASE_LIVING = Object.freeze(['entire_home', 'apartment_unit', 'adu', 'private_room']);

/**
 * Is the garage possibly the parking space itself? True when a garage is on file and no separate driveway is.
 * @param {import('./types.js').PropertyProfile} profile
 */
function garageMayBeTheParking(profile) {
  const a = /** @type {any} */ (profile?.attributes ?? {});
  const drive = a.driveway_area_sqft;
  return a.garage_present?.value === true && !(drive && drive.tag !== 'unavailable' && Number(drive.value) > 0);
}

/**
 * The groups that have at least two of their options among `opps`.
 * @param {Opportunity[]} opps @param {import('./types.js').PropertyProfile} profile
 * @returns {ExclusiveGroup[]}
 */
export function exclusiveGroups(opps, profile) {
  const ids = (/** @type {(o:Opportunity)=>boolean} */ f) => opps.filter(f).map((o) => o.id);
  const of = (/** @type {string[]} */ ...keys) => ids((o) => keys.includes(o.categoryKey));
  /** @type {ExclusiveGroup[]} */
  const groups = [];
  const add = (/** @type {string} */ id, /** @type {string} */ label, /** @type {string[]} */ members) => { if (members.length > 1) groups.push({ id, label, members }); };
  const both = (/** @type {string} */ a, /** @type {string} */ b) => (of(a).length && of(b).length ? of(a, b) : []);
  add('home_or_rooms', 'The whole home, or rooms in it', both('entire_home', 'private_room'));
  add('home_or_units', 'The whole home, or its units', both('entire_home', 'apartment_unit'));
  for (const key of BASE_LIVING) {
    const members = of(key);
    const base = opps.find((o) => o.categoryKey === key);
    add(`stay_${key}`, `${String(base?.label ?? key).split(':')[0]}: short stays, 30+ day furnished, or a 12-month lease`, members);
  }
  if (garageMayBeTheParking(profile)) add('garage', 'The garage: parking or storage (no separate driveway is on file)', both('parking_spot', 'garage_storage'));
  add('yard', 'The yard: one use at a time', ids((o) => Boolean(o.resourceUse?.yard)));
  return groups;
}

/**
 * The options with every group written into conflictsWith.
 * @param {Opportunity[]} opps @param {import('./types.js').PropertyProfile} profile
 * @returns {Opportunity[]}
 */
export function applyExclusiveGroups(opps, profile) {
  const groups = exclusiveGroups(opps, profile);
  return opps.map((o) => {
    const rivals = groups.filter((g) => g.members.includes(o.id)).flatMap((g) => g.members).filter((id) => id !== o.id);
    return rivals.length ? { ...o, conflictsWith: [...new Set([...(o.conflictsWith ?? []), ...rivals])].sort() } : o;
  });
}

/**
 * Each group with the one option a combined figure counted (null: none of them).
 * @param {Opportunity[]} opps @param {import('./types.js').PropertyProfile} profile @param {string[]} selected
 * @returns {Array<ExclusiveGroup & {used:string|null}>}
 */
export function groupsUsed(opps, profile, selected) {
  return exclusiveGroups(opps, profile).map((g) => ({ ...g, used: g.members.find((id) => selected.includes(id)) ?? null }));
}
