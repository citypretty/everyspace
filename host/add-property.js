// Host Console: "Add a property". One panel, three moments:
//   1. "Where is it?"  one address box and "Scan my property".
//   2. A short progress list, then "Here's what we found": facts as tiles and the easy ideas to tick.
//   3. "Already renting it somewhere?"  paste listing or calendar links; each recognised link becomes a row.
// Then one button, "Add property". The page does the saving (deps.onDone).
//
// The scan and owner values are inserted as text. Pasted links are inspected locally.
// The optional photo uses the estimator's map.

let mounts = 0;

// Built-in link recognition (used when deps.recogniseLink is absent): decided from the host name alone.
const KNOWN_HOSTS = {
  'vrbo.com': 'vrbo', 'booking.com': 'booking_com', 'expedia.com': 'expedia', 'furnishedfinder.com': 'furnished_finder',
  'swimply.com': 'swimply', 'peerspace.com': 'peerspace', 'neighbor.com': 'neighbor', 'spothero.com': 'spothero',
  'sniffspot.com': 'sniffspot', 'hipcamp.com': 'hipcamp', 'getmyboat.com': 'getmyboat', 'outdoorsy.com': 'outdoorsy',
  'rvshare.com': 'rvshare', 'craigslist.org': 'craigslist', 'facebook.com': 'facebook',
};
// airbnb.com, airbnb.co.uk, airbnb.com.au, airbnb.fr … and their subdomains
const AIRBNB_HOST = /(^|\.)airbnb\.(?:[a-z]{2,3}|(?:com|co)\.[a-z]{2})$/;
// The kind of space a site's links are usually for: only the first suggestion in "For which space?", which the owner can change.
const USUAL_KIND = {
  airbnb: 'entire_home', vrbo: 'entire_home', booking_com: 'entire_home', expedia: 'entire_home', furnished_finder: 'entire_home',
  swimply: 'pool', peerspace: 'studio', neighbor: 'storage', spothero: 'parking_spot', sniffspot: 'backyard', hipcamp: 'backyard',
};
const MAX_LINES = 40, MAX_UNITS_SHOWN = 400, MAX_STAGES = 8;

const UNKNOWN_LINK = Object.freeze({ kind: 'unknown', channel: null, url: null });

function hostChannel(host) {
  if (AIRBNB_HOST.test(host)) return 'airbnb';
  for (const [domain, channel] of Object.entries(KNOWN_HOSTS)) if (host === domain || host.endsWith(`.${domain}`)) return channel;
  return null;
}

/** @param {string} text one pasted line. Never fetches: the answer comes from the link's host name, path and scheme. */
function recogniseByHost(text) {
  let t = String(text ?? '').trim();
  if (!t || t.length > 2000 || /\s/.test(t)) return UNKNOWN_LINK;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(t) && /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#]|$)/i.test(t)) t = `https://${t}`; // "airbnb.com/rooms/1"
  const calendarScheme = /^webcal:\/\//i.test(t);
  if (calendarScheme) t = `https://${t.slice('webcal://'.length)}`;
  if (!/^https?:\/\//i.test(t)) return UNKNOWN_LINK;
  let u;
  try { u = new URL(t); } catch { return UNKNOWN_LINK; }
  const channel = hostChannel(u.hostname.toLowerCase().replace(/\.$/, ''));
  if (!channel) return UNKNOWN_LINK;
  const path = u.pathname.toLowerCase();
  const calendar = calendarScheme || path.includes('ical') || u.search.toLowerCase().includes('ical') || path.endsWith('.ics');
  return { kind: calendar ? 'calendar' : 'listing', channel, url: u.href };
}

const clean = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// a figure that is not a finite number is never shown as "$0" or "$NaN"
const dollars = (cents) => (typeof cents === 'number' && Number.isFinite(cents) ? `$${Math.round(cents / 100).toLocaleString('en-US')}` : 'not available');

/** "about $1,200 to $3,400 a year", or '' unless both ends exist and differ (a range is never shown as one number). */
/** Whether an idea can run here, in the estimator's words (its default page checks rules and fit before a figure counts). */
function feasText(idea) {
  const why = idea.feasibleWhy ? `: ${idea.feasibleWhy}` : '';
  if (idea.feasible === 'yes') return idea.inNet ? 'Can run here: counted in the realistic net' : `Can run here, not counted${why}`;
  if (idea.feasible === 'no') return `Not feasible here${why}`;
  return `Not confirmed yet${why}`;
}
/** Which parcel the scan opened, in words: the county record's key, or that it was not checked, or why nothing was opened. */
function identityText(idn, found) {
  if (!idn) return '';
  // an exact match only when the property was actually opened; otherwise the reason (review #13)
  if (idn.status === 'matched' && idn.key && found) return `One county parcel matches this address exactly (key ${idn.key}).`;
  if (found) return 'This property was found by the address search; its parcel was not checked against the county parcel record this time.';
  return idn.reason ?? '';
}
function cleanIdentity(x) {
  if (!x || typeof x !== 'object') return null;
  return { status: clean(x.status, 30), code: clean(x.code, 40), key: /^lac-ain:\d{10}$/.test(String(x.key ?? '')) ? String(x.key) : null, reason: clean(x.reason, 400) || null,
    scope: ['whole', 'unit'].includes(x.scope) ? x.scope : null };
}
function rangeText(idea) {
  const lo = idea.lowCents, hi = idea.highCents;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < 0 || hi < lo) return '';
  const a = dollars(lo), b = dollars(hi);
  return a === b ? '' : `about ${a} to ${b} a year`;
}

/** "12 Oak St, Venice, CA 90291" -> its street line, city, state and ZIP (whatever can be told apart). */
function splitAddress(text) {
  const t = clean(text, 200);
  const full = /^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\b,?\s*(\d{5})?(?:-\d{4})?\s*(?:,\s*(?:USA?|United States))?$/i.exec(t);
  if (full) return { street: full[1].trim(), city: full[2].trim(), state: full[3].toUpperCase(), zip: full[4] ?? '' };
  const two = /^(.*?),\s*([^,\d]+)$/.exec(t);
  return two ? { street: two[1].trim(), city: two[2].trim(), state: '', zip: '' } : { street: t, city: '', state: '', zip: '' };
}

/** Build an element. Strings among `kids` become text nodes, so nothing passed here is ever parsed as HTML. */
// Each site's own public search page for a place, by address text. Only a link is built here; nothing is requested.
const FIND_ON = [
  ['airbnb', (q) => `https://www.airbnb.com/s/${encodeURIComponent(q)}/homes`],
  ['vrbo', (q) => `https://www.vrbo.com/search?destination=${encodeURIComponent(q)}`],
  ['booking_com', (q) => `https://www.booking.com/searchresults.html?ss=${encodeURIComponent(q)}`],
];

function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (typeof v === 'boolean' && k in n) n[k] = v;
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
  return n;
}

/** Refresh a list in place, leaving any children already in order where they are. */
function syncChildren(parent, children) {
  const keep = new Set(children);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  let next = parent.firstElementChild;
  for (const child of children) {
    if (child === next) next = child.nextElementSibling;
    else parent.insertBefore(child, next);
  }
}

function writeText(node, text) {
  if (node.textContent === text) return false;
  node.textContent = text;
  return true;
}

const safeUrl = (u) => { try { const x = new URL(String(u)); return x.protocol === 'https:' ? x.href : ''; } catch { return ''; } };
const cleanSide = (x) => (!x || typeof x !== 'object' ? null
  : { status: clean(x.status, 20), ...(Number.isFinite(x.netCents) ? { netCents: x.netCents } : {}), ...(Number.isFinite(x.lowCents) ? { lowCents: x.lowCents } : {}), ...(Number.isFinite(x.highCents) ? { highCents: x.highCents } : {}),
    ...(x.reason ? { reason: clean(x.reason, 400), source: clean(x.source, 200), sourceUrl: safeUrl(x.sourceUrl) } : {}) });
/** The legal net-income story the scan attached to an idea (core/legal-income.js), as plain cleaned data; null when the scan gave none. */
function cleanNet(n) {
  if (!n || typeof n !== 'object' || !['estimated', 'needs_input', 'not_permitted'].includes(n.status)) return null;
  const src = (x) => ({ source: clean(x?.source, 200), sourceUrl: safeUrl(x?.sourceUrl) });
  return {
    status: n.status, rules: clean(n.rules, 30), rulesText: clean(n.rulesText, 300), confidence: clean(n.confidence, 20),
    defaults: Array.isArray(n.defaults) ? n.defaults.map((d) => clean(d, 60)).filter(Boolean) : [],
    // inputs from a source of their own (a listed asking price, a commercial comparison), named with it (review #10)
    sourced: (Array.isArray(n.sourced) ? n.sourced : []).filter((x) => x && x.what && x.source).map((x) => ({ what: clean(x.what, 60), source: clean(x.source, 200), sourceUrl: safeUrl(x.sourceUrl), note: clean(x.note, 200) })),
    grossCents: Number.isFinite(n.grossCents) ? n.grossCents : null, netCents: Number.isFinite(n.netCents) ? n.netCents : null,
    netIfTaxOnTopCents: Number.isFinite(n.netIfTaxOnTopCents) ? n.netIfTaxOnTopCents : null,
    deductions: (Array.isArray(n.deductions) ? n.deductions : []).filter((d) => d && Number.isFinite(d.cents)).map((d) => ({
      kind: clean(d.kind, 30), label: clean(d.label, 300), cents: d.cents, subtracted: d.subtracted !== false, toVerify: d.toVerify === true, planningDefault: d.planningDefault === true, ...src(d) })),
    cap: n.cap && Number.isFinite(n.cap.nights) ? { nights: n.cap.nights, uncapped: Number.isFinite(n.cap.uncapped) ? n.cap.uncapped : n.cap.nights, label: clean(n.cap.label, 300), ...src(n.cap),
      ...(Number.isInteger(n.cap.quantity) && n.cap.quantity > 1 && Number.isFinite(n.cap.perUnitNights) ? { quantity: n.cap.quantity, perUnitNights: n.cap.perUnitNights, perUnitUncapped: Number.isFinite(n.cap.perUnitUncapped) ? n.cap.perUnitUncapped : n.cap.perUnitNights } : {}) } : null,
    notIncluded: Array.isArray(n.notIncluded) ? n.notIncluded.map((t) => clean(t, 120)).filter(Boolean) : [],
    notAvailable: n.notAvailable ? clean(n.notAvailable, 200) : null,
    notPermitted: n.notPermitted ? { reason: clean(n.notPermitted.reason, 400), ...src(n.notPermitted) } : null,
    ifNotLiving: cleanSide(n.ifNotLiving),
  };
}
function cleanIncome(x) {
  if (!x || typeof x !== 'object' || x.error === true) return null;
  return { residenceMatters: x.residenceMatters === true, askPlace: x.askPlace === true, rulesApplied: x.rulesApplied === true, anyUnchecked: x.anyUnchecked === true,
    rulesCoverage: ['full', 'partial'].includes(x.rulesCoverage) ? x.rulesCoverage : 'none',
    uncovered: (Array.isArray(x.uncovered) ? x.uncovered : []).filter((u) => u && u.label).map((u) => ({ label: clean(u.label, 80), reason: clean(u.reason, 30) })),
    places: Array.isArray(x.places) ? x.places.map((p) => clean(p, 80)) : [],
    placeChoices: (Array.isArray(x.placeChoices) ? x.placeChoices : []).filter((c) => c && c.id && c.label).map((c) => ({ id: clean(c.id, 60), label: clean(c.label, 80) })) };
}

function readFindings(result) {
  const facts = Array.isArray(result?.facts) ? result.facts.filter((f) => f && (clean(f.text) || clean(f.label))) : [];
  const ideas = [];
  for (const i of Array.isArray(result?.ideas) ? result.ideas : []) {
    if (!i || typeof i.key !== 'string' || !i.key || !clean(i.label) || ideas.some((x) => x.key === i.key)) continue;
    ideas.push({ key: i.key, label: clean(i.label, 80), easy: i.easy === true, stay: i.stay === 'mid' || i.stay === 'lease' ? i.stay : null, why: clean(i.why, 240),
      lowCents: Number.isFinite(i.lowCents) ? i.lowCents : null, highCents: Number.isFinite(i.highCents) ? i.highCents : null, net: cleanNet(i.net), rulesApplied: i.rulesApplied === true,
      uncheckedReason: i.rulesApplied === true ? null : ['long_stay', 'no_rule_on_file'].includes(i.uncheckedReason) ? i.uncheckedReason : 'not_checked',
      // the estimator's feasibility check for this idea; a scan that did not give one says "not confirmed", never "feasible"
      feasible: ['yes', 'no'].includes(i.feasible) ? i.feasible : 'unknown', inNet: i.feasible === 'yes' && i.inNet === true, feasibleWhy: clean(i.feasibleWhy, 240) });
  }
  return { facts, ideas, income: cleanIncome(result?.income), identity: cleanIdentity(result?.identity) };
}

function tickIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', 'M3.5 8.5l3 3 6-7');
  svg.append(p);
  return svg;
}

/**
 * @typedef {{ok: boolean, needsUnit: null|{units: Array<{unit:string,label:string}>, unitCount:number}, address: string,
 *   parts: {street?:string, city?:string, state?:string, zip?:string}, type: 'house'|'condo'|'building'|'land'|null,
 *   facts: Array<{key:string, label:string, value:any, unit:any, text:string, tag:any, source:any}>,
 *   ideas: Array<{key:string, label:string, basis:any, easy:boolean, lowCents:number|null, highCents:number|null, why:string}>, profile?: any }} ScanResult
 * @typedef {{place: {address:string|null, city:string|null, state:string|null, zip:string|null, title:string},
 *   about: {type:string|null, bedrooms:number|null, lat:number|null, lng:number|null} | null,
 *   spaces: Array<{ref:string, type:string, title:string, fromIdea:string|null}>,
 *   links: Array<{channel:string, kind:'listing'|'calendar', url:string, spaceRef:string}>,
 *   ideas: Array<{key:string, label:string, lowCents:number, highCents:number}>}} AddResult
 */

/**
 * @param {HTMLElement} root
 * @param {{
 *   scan: (address: string, opts: {picked?: {lat:number,lng:number}|null, unit?: string|null, ownerType?: string|null, onProgress?: Function, signal?: AbortSignal}) => Promise<ScanResult>,
 *   summarizeScanProfile?: typeof import('../estimate/quick-scan.js').summarizeScanProfile,
 *   typedUnitOf?: (address: string) => string|null, oneUnit?: (text: string) => string|null,   the core's readers of a typed unit (null when several are typed)
 *   answerScan?: typeof import('../estimate/quick-scan.js').answerScan,   the open question "which part is yours?" answered from the scan already made
 *   recheck?: boolean,   // a place already saved: scan its address, ask which part is the host's when the record leaves it open, and hand back only that
 *   attachSuggest?: (input: HTMLInputElement, opts: {onChoose?: (text: string) => void}) => unknown,
 *   recogniseLink?: (text: string) => {kind: 'listing'|'calendar'|'profile'|'unknown', channel: string|null, url: string|null},
 *   siteNames: Record<string,string>,
 *   spaceTypes: Record<string,string>,
 *   ideaTypes: Record<string,string>,
 *   prefill?: { address?: string, tickedIdeaKeys?: string[], residence?: 'yes'|'no'|null, assumptions?: object|null, assumptionNotes?: string[] } | null,
 *   onDone: (result: AddResult) => Promise<void> | void,
 *   onCancel?: () => void,
 *   connectAfter?: boolean,   // true: leave out "Already renting it somewhere?"; the page connects sites after the property is added
 * }} deps
 * @returns {{ destroy(): void }}
 */
export function mountAddProperty(root, deps) {
  if (!root || !deps || typeof deps.scan !== 'function' || typeof deps.onDone !== 'function') {
    throw new TypeError('mountAddProperty needs a root element, deps.scan and deps.onDone');
  }
  const id = `ap${++mounts}`;
  const spaceTypes = deps.spaceTypes ?? {};
  const kindKeys = Object.keys(spaceTypes);
  const siteNames = deps.siteNames ?? {};
  const ideaTypes = deps.ideaTypes ?? {};
  const prefillKeys = new Set(Array.isArray(deps.prefill?.tickedIdeaKeys) ? deps.prefill.tickedIdeaKeys.map(String) : []);
  const calm = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

  const S = {
    typed: clean(deps.prefill?.address, 200),
    picked: null,                 // {lat, lng} when the suggestion list hands one over
    result: null,                 // the scan's answer when it found the property; null when the owner fills it in
    facts: [], ideas: [],
    income: null,                 // the scan's legal-income notes (does the answer to "Do you live here?" matter, is the place of rules known)
    residence: deps.prefill?.residence === 'yes' || deps.prefill?.residence === 'no' ? deps.prefill.residence : null, // "Do you live here?"
    rulePlace: typeof deps.prefill?.assumptions?.rulePlace === 'string' ? deps.prefill.assumptions.rulePlace : '', // the place of rules the owner chose when the lookup found none (first: the one chosen on the estimate)
    ownerEdits: Object.create(null), // values corrected on the photo
    carried: [],                  // ideas the host ticked that the present scan does not offer: kept, without a figure
    byHand: false,                // the host goes on with a unit that is not on file: nothing of any record is used
    openMoney: new Set(),         // idea keys whose "how this is worked out" is open
    ticked: new Set(),            // idea keys
    drafts: [], draftsOff: new Set(), // the spaces picked in the estimate, each to be saved as a draft; the ones the host unticked
    kinds: new Set(),             // standard kinds of space ticked by hand
    place: { city: '', state: '', zip: '' },
    linksText: '',
    linkChoice: new Map(),        // link id -> the space the owner pointed it at
    busy: false, done: false,
  };
  let addNow = async () => {}; // the present screen's "Add property"
  let destroyed = false, seq = 0, ctl = null, suggestHandle = null, photo = null;
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (!destroyed) fn(); }, ms); timers.add(t); };
  const wait = (ms) => new Promise((resolve) => { if (ms <= 0) resolve(); else later(resolve, ms); });

  root.classList.add('ap');
  const live = h('div', { class: 'ap-sr', role: 'status', 'aria-live': 'polite', 'data-ap': 'live' });
  const body = h('div', { class: 'ap-body' });
  root.replaceChildren(live, body);

  const say = (text) => { live.textContent = ''; later(() => { live.textContent = text; }, 60); };
  const stopPhoto = () => { photo?.destroy(); photo = null; };
  const show = (...nodes) => {
    dropSuggest();
    stopPhoto();
    body.replaceChildren(...nodes.flat().filter(Boolean));
  };
  const heading = (text, attrs = {}) => h('h2', { tabindex: '-1', 'data-ap': 'heading', ...attrs }, text);
  const focusOn = (node) => { try { node?.focus(); } catch { /* not focusable yet */ } };
  function dropSuggest() {
    try { suggestHandle?.destroy?.(); } catch { /* the list cleans up with its input */ }
    suggestHandle = null;
  }

  const typeOfIdea = (key) => { const t = ideaTypes[String(key).replace(/--(?:30plus|lease)$/, '')]; return t && t in spaceTypes ? t : 'other'; };
  const siteName = (channel) => siteNames[channel] ?? siteNames.other ?? 'Another site';

  // ---------------------------------------------------------------- moment 1: where is it?
  function renderAsk({ focus = false } = {}) {
    stopScan();
    const input = h('input', { type: 'text', id: `${id}-address`, name: 'address', autocomplete: 'street-address', maxlength: '200',
      placeholder: 'Start typing your address', enterkeyhint: 'go', spellcheck: 'false', 'aria-describedby': `${id}-address-help ${id}-address-msg` });
    input.value = S.typed;
    input.addEventListener('input', () => { S.picked = null; S.typed = clean(input.value, 200); msg.textContent = ''; });
    const msg = h('p', { class: 'ap-note', id: `${id}-address-msg`, role: 'status' });
    const form = h('form', { class: 'ap-ask', novalidate: true, 'data-ap': 'ask', onsubmit: (e) => {
      e.preventDefault();
      const v = clean(input.value, 200);
      if (!v) { msg.textContent = 'Type the address first.'; input.focus(); return; }
      S.typed = v;
      runScan();
    } },
      h('h2', { 'data-ap': 'heading' }, h('label', { for: `${id}-address` }, 'Where is it?')),
      h('p', { class: 'ap-muted', id: `${id}-address-help` }, 'Type the address and pick it from the list.'),
      h('p', { class: 'ap-muted', 'data-ap': 'sent' }, 'Scanning sends the address to Los Angeles County’s public map services (or to OpenStreetMap’s search). The property’s map location goes to OpenStreetMap and, in California, to Caltrans’ public transit-stop service, to check for a pool and transit stops. For a home in the City of Los Angeles, its parcel number goes to the city’s public building-permit records to check for a pool.'),
      h('div', { class: 'ap-entry' },
        h('div', { class: 'suggest-wrap' }, input),
        h('button', { type: 'submit', class: 'ap-btn ap-primary', 'data-ap': 'scan' }, 'Scan my property')),
      msg,
      deps.onCancel ? h('div', { class: 'ap-actions ap-actions-start' }, cancelButton()) : null,
      h('p', { class: 'ap-muted', 'data-ap': 'credit' }, 'Pool permits: City of Los Angeles (LADBS, ', h('a', { href: 'https://creativecommons.org/licenses/by/4.0/', target: '_blank', rel: 'license noopener noreferrer' }, 'CC BY 4.0'), ').')); // below the form: the address box stays the first stop
    show(form);
    if (typeof deps.attachSuggest === 'function') {
      try {
        suggestHandle = deps.attachSuggest(input, { onChoose: (text, item) => {
          S.typed = clean(text ?? input.value, 200);
          S.picked = item && Number.isFinite(item.lat) && Number.isFinite(item.lng) ? { lat: item.lat, lng: item.lng } : null;
        } });
      } catch { suggestHandle = null; } // the box still works as plain text
    }
    if (focus) { focusOn(input); try { input.select(); } catch { /* nothing to select */ } }
  }

  function cancelButton() {
    return h('button', { type: 'button', class: 'ap-btn ap-quiet', 'data-ap': 'cancel', onclick: () => { stopScan(); deps.onCancel?.(); } }, 'Cancel');
  }

  /** The address the panel is about, with the way back to the box. */
  function whereLine() {
    const text = clean(S.result?.address, 240) || S.typed;
    return h('div', { class: 'ap-where', 'data-ap': 'where' },
      h('span', { class: 'ap-where-text' }, text),
      deps.recheck ? null : h('button', { type: 'button', class: 'ap-btn ap-quiet', 'data-ap': 'change', onclick: () => { if (!S.busy) changeAddress(); } }, 'Change address'));
  }
  function changeAddress() {
    S.result = null; S.identity = null; S.facts = []; S.ideas = []; S.income = null; S.residence = null; S.rulePlace = ''; S.ownerEdits = Object.create(null); S.openMoney.clear(); S.ticked.clear(); S.kinds.clear(); S.drafts = []; S.draftsOff.clear(); S.carried = []; S.linkChoice.clear(); S.done = false;
    renderAsk({ focus: true });
  }

  // "12 Main St Unit 4B, City" or "12 Main St #4B" -> "4B" (null when the typed address names no unit, or several)
  function unitIn(text) { if (typeof deps.typedUnitOf === 'function') return deps.typedUnitOf(text); const m = /(?:\bunit|\bapt\.?|\bapartment|\bsuite|#)\s*([a-z0-9-]{1,8})\b/i.exec(String(text ?? '')); return m ? m[1].toUpperCase() : null; }

  // ---------------------------------------------------------------- moment 2a: scanning
  function stopScan() { seq++; if (ctl) { try { ctl.abort(); } catch { /* already finished */ } ctl = null; } }

  async function runScan(extra = {}) {
    stopScan();
    const mine = seq;
    ctl = new AbortController();
    const signal = ctl.signal;
    const before = tickedNow(); // the same address again with an answer: what the host ticked stays
    S.result = null; S.byHand = false;
    // The unit the owner picked (or "whole building"): kept so the saved address names the unit, not only the building.
    S.unit = extra.unit ? clean(extra.unit, 20) : null;

    const list = h('ol', { class: 'ap-stages', 'data-ap': 'stages' });
    const stages = []; // {key, label, done, row, textEl, stateEl, placeholder}
    let explicit = false, settled = false; // the scan says itself when each stage is done
    const addRow = (key, label, placeholder = false) => {
      const textEl = h('span', { class: 'ap-stage-text' }, label);
      const stateEl = h('span', { class: 'ap-sr' }, ', in progress');
      const row = h('li', { class: 'ap-stage', 'data-state': 'working' }, h('span', { class: 'ap-stage-mark', 'aria-hidden': 'true' }, tickIcon()), textEl, stateEl);
      const st = { key, label, done: false, row, textEl, stateEl, placeholder };
      stages.push(st); list.append(row);
      return st;
    };
    const finish = (st) => { if (st.done) return; st.done = true; st.row.dataset.state = 'done'; st.stateEl.textContent = ', done'; };
    // onProgress('Label') starts a stage and ticks the one before it; onProgress({key, label, done}) ticks a stage when it says so.
    const onProgress = (p, second) => {
      if (settled || destroyed || seq !== mine) return;
      let label, key, done = false;
      if (typeof p === 'string') { label = p; done = second === true || second === 'done'; if (second !== undefined) explicit = true; }
      else if (p && typeof p === 'object') {
        label = p.label ?? p.text ?? p.message ?? (typeof p.stage === 'string' ? p.stage : '');
        key = p.key ?? p.id ?? (typeof p.stage === 'string' ? p.stage : undefined);
        if ('done' in p || 'status' in p || 'state' in p) explicit = true;
        done = p.done === true || p.status === 'done' || p.state === 'done';
      } else return;
      label = clean(label, 80);
      key = key == null ? label : String(key);
      if (!key) return;
      let st = stages.find((x) => x.key === key);
      if (!st) {
        if (!label) return;
        if (stages.length === 1 && stages[0].placeholder) { st = stages[0]; st.placeholder = false; st.key = key; st.label = label; st.textEl.textContent = label; }
        else {
          if (!explicit) stages.forEach(finish);
          if (stages.length >= MAX_STAGES) return;
          st = addRow(key, label);
        }
      } else if (label && label !== st.label) { st.label = label; st.textEl.textContent = label; }
      if (done) finish(st);
    };
    addRow('', 'Looking up the address', true);

    const head = heading('Scanning your property');
    show(whereLine(), head, list, deps.onCancel ? h('div', { class: 'ap-actions ap-actions-start' }, cancelButton()) : null);
    focusOn(head);
    say('Scanning your property.');

    let res = null;
    try {
      // the parcel and scope the estimator found ride along only while the address is the one it sent (the scan checks them together)
      const same = deps.prefill && S.typed === clean(deps.prefill.address, 200);
      const handed = same ? { parcel: deps.prefill.parcel ?? null, scope: deps.prefill.scope ?? null } : {};
      // the handed-over unit goes as handUnit: the scan checks it against any unit in the address and asks when they differ (review #3)
      const handUnit = same && deps.prefill.scope === 'unit' ? clean(deps.prefill.unit, 20) || null : null;
      // the estimate's typed prices and settings belong to the address it sent: another address is scanned without them (review #6)
      S.handAssume = same ? deps.prefill?.assumptions ?? null : null;
      res = await deps.scan(S.typed, { picked: S.picked, unit: extra.unit ?? null, ...(handUnit && !extra.unit ? { handUnit } : {}), ownerType: extra.ownerType ?? null, residence: S.residence, rulePlace: S.rulePlace, assumptions: S.handAssume, onProgress, signal, ...handed });
      // a scan that does not say its scope: the handed-over unit still names the unit in the saved street (review #5)
      if (res?.ok === true && !res.needsUnit && !res.part && !S.unit && handUnit && (res.identity?.scope ?? 'unit') === 'unit') S.unit = handUnit;
    } catch { res = null; } // nothing found is not an error here: the owner adds what they rent by hand
    settled = true;
    if (destroyed || seq !== mine) return;
    stages.forEach(finish);
    await wait(calm() ? 0 : 450); // long enough to see the last tick land
    if (destroyed || seq !== mine) return;
    ctl = null;

    const ask = res && res.needsUnit && typeof res.needsUnit === 'object' ? res.needsUnit : null;
    if (ask) { renderUnits(ask); return; }
    const { facts, ideas, income } = readFindings(res?.ok === true ? res : null);
    S.identity = cleanIdentity(res?.identity);
    const found = facts.length > 0 || ideas.length > 0;
    S.result = found ? res : null;
    // measured on the photo: still theirs when they say the whole lot is; one unit does not have the lot's yard or driveway
    if (!['house', 'building'].includes(extra.ownerType)) S.ownerEdits = Object.create(null);
    S.facts = facts; S.income = income; S.openMoney.clear();
    keepTicked(ideas, before);
    setDrafts(S.result?.estimate?.drafts);
    const taken = new Set([...(S.drafts.length ? S.result.estimate.covered ?? [] : []), ...(S.result?.estimate?.saved?.types ?? [])]); // kinds the drafts speak for, or the saved place has
    for (const i of ideas) if (prefillKeys.has(i.key) && !taken.has(typeOfIdea(i.key)) && !(S.drafts.length && i.key.startsWith('apartment_unit'))) S.ticked.add(i.key); // only what the owner chose earlier; nothing else starts ticked
    if (found && Object.keys(S.ownerEdits).length) recompute();
    if (deps.recheck) { renderRecheck(); return; }
    if (!found) startByHand();
    renderFound();
  }
  function startByHand() {
    const sp = splitAddress(S.typed);
    S.place = { city: sp.city, state: sp.state, zip: sp.zip };
    for (const key of prefillKeys) { const t = typeOfIdea(key); if (t !== 'other' && t in spaceTypes) S.kinds.add(t); }
  }
  /** The estimate's picked spaces as the page worked them out again (`estimate` on the scan's answer). */
  function setDrafts(list) {
    S.drafts = (Array.isArray(list) ? list : []).filter((d) => d && typeof d.space === 'string' && d.type in spaceTypes && Number.isFinite(d.price) && d.price > 0);
  }
  const draftsNow = () => S.drafts.filter((d) => !d.saved && !S.draftsOff.has(d.space));
  const tickedNow = () => S.ideas.filter((i) => S.ticked.has(i.key));
  /** The scan's ideas, then what the host ticked before and this scan does not offer: still ticked and still added, with no figure. */
  function keepTicked(ideas, ticked) {
    const has = new Set(ideas.map((i) => i.key));
    S.carried = ticked.filter((i) => !has.has(i.key)).map((i) => ({ ...i, easy: true, why: 'You ticked this.', lowCents: null, highCents: null, net: null, rulesApplied: false, uncheckedReason: 'not_checked', feasible: 'unknown', inNet: false, feasibleWhy: 'no figure is worked out for the part that is yours' }));
    S.ideas = [...ideas, ...S.carried];
    S.ticked = new Set(ticked.map((i) => i.key));
  }

  // ---------------------------------------------------------------- the open question, answered where it is asked
  /** The host says which part is theirs: worked out from the scan already made, everything they ticked kept. */
  function answerPart(said) {
    const before = tickedNow(), next = deps.answerScan(S.result, said, { residence: S.residence, rulePlace: S.rulePlace, assumptions: S.handAssume ?? null });
    const { facts, ideas, income } = readFindings(next);
    S.result = next; S.identity = cleanIdentity(next.identity);
    if (said === 'unit') S.ownerEdits = Object.create(null); // the lot's yard and driveway are shared, not this home's
    S.facts = facts; S.income = income;
    keepTicked(ideas, before);
    if (Object.keys(S.ownerEdits).length) recompute();
  }
  const isUnsaid = () => S.result?.part?.scope === 'whole_unsaid';
  /** One tap: the whole lot, or one home on it. `then` runs once the answer is in. */
  function partQuestion(then) {
    const lot = S.result?.lot ?? {}, homes = Number(lot.homes) || 0, typed = clean(lot.typed, 20);
    const press = (said) => () => { if (S.busy) return; answerPart(said); then(); };
    return h('div', { class: 'ap-part', role: 'group', 'data-ap': 'part-ask', 'aria-labelledby': `${id}-part-h` },
      h('h3', { id: `${id}-part-h`, tabindex: '-1' }, 'Which part is yours?'),
      h('p', { class: 'ap-muted' }, `The county record shows ${homes} homes on this lot. If one home is yours, the lot's bedrooms, yard and figures are not counted as yours.`),
      h('div', { class: 'ap-actions ap-actions-start' },
        h('button', { type: 'button', class: 'ap-btn', 'data-ap': 'part-whole', onclick: press('whole') }, 'The whole lot'),
        h('button', { type: 'button', class: 'ap-btn', 'data-ap': 'part-unit', onclick: press('unit') }, typed ? `One home on it (Unit ${typed}, as you typed)` : 'One home on it')));
  }

  /** A saved place looked up again: asked only when the record leaves it open, then handed back. Nothing saved changes before that, and nothing
   *  is asked or marked unless the record found is this place's (deps.recheck.check, core/recheck.js): another parcel must never answer for it. */
  function renderRecheck() {
    const verdict = S.result ? deps.recheck.check({ identity: S.identity, profile: S.result.profile }) : { ok: false, reason: S.identity?.reason ?? null };
    if (verdict.ok && !isUnsaid()) { confirmRecheck(); return; }
    if (verdict.ok) {
      const ask = partQuestion(confirmRecheck);
      show(whereLine(), ask, h('div', { class: 'ap-actions ap-actions-start' }, cancelButton()));
      focusOn(ask.querySelector('h3')); say('Which part is yours?');
      return;
    }
    // no answer at all is not the same as no match: the first is worth trying again as it is
    const failed = !S.result && (!S.identity || ['', 'service_error', 'records_unread'].includes(S.identity.code));
    const text = failed ? 'This address could not be looked up just now — nothing was changed' : 'Could not match this address to one parcel — nothing was changed';
    const head = heading('Not checked');
    show(whereLine(), head, h('p', { 'data-ap': 'recheck-none' }, text), verdict.reason ? h('p', { class: 'ap-muted', 'data-ap': 'recheck-why' }, verdict.reason) : null,
      h('div', { class: 'ap-actions ap-actions-start' }, h('button', { type: 'button', class: 'ap-btn ap-primary', 'data-ap': 'recheck-again', onclick: () => runScan() }, 'Retry'), cancelButton()));
    focusOn(head); say(text);
  }
  /** Every saved value that saving would add, replace or remove is listed first (core/recheck.js), and none is written until the host says so. */
  function confirmRecheck() {
    const { changes, keep } = deps.recheck.changes(collect());
    if (!changes.length) { saveRecheck(); return; }
    const head = heading('This check found other values');
    show(whereLine(), head, h('p', { class: 'ap-muted' }, 'This is what was saved with this place and what “Use these values” would save instead. Your spaces, sites and bookings stay as they are.'),
      h('ul', { 'data-ap': 'recheck-changes' }, changes.map((x) => h('li', {}, clean(x.text, 600)))),
      h('p', { class: 'ap-muted', 'data-ap': 'recheck-keep-note', id: `${id}-keep-note` }, keep.note),
      keep.earlier ? h('p', { class: 'ap-muted', 'data-ap': 'recheck-earlier', id: `${id}-keep-earlier` }, keep.earlier) : null,
      h('div', { class: 'ap-actions ap-actions-start' }, h('button', { type: 'button', class: 'ap-btn ap-primary', 'data-ap': 'recheck-confirm', onclick: () => saveRecheck() }, 'Use these values'),
        keep.ok ? h('button', { type: 'button', class: 'ap-btn', 'data-ap': 'recheck-keep', 'aria-describedby': `${id}-keep-note${keep.earlier ? ` ${id}-keep-earlier` : ''}`, onclick: () => saveRecheck(true) }, 'Keep my saved values') : null, cancelButton()));
    focusOn(head); say('This check found other values. Nothing is changed yet.');
  }
  /** @param {boolean} [keep] the host keeps their saved values: only the answer is saved */
  async function saveRecheck(keep = false) {
    if (S.busy) return;
    S.busy = true;
    const head = heading('Saving'), error = h('p', { class: 'ap-error', role: 'alert', 'data-ap': 'error' });
    show(whereLine(), head, error); focusOn(head);
    try { await deps.onDone(collect(), { keep }); S.done = true; }
    catch (e) {
      if (destroyed) return;
      error.textContent = clean(e?.message, 300) || 'Not saved yet.';
      error.after(h('div', { class: 'ap-actions ap-actions-start' }, h('button', { type: 'button', class: 'ap-btn ap-primary', onclick: () => saveRecheck(keep) }, 'Save again'), deps.onCancel ? cancelButton() : null));
    } finally { S.busy = false; }
  }

  // ---------------------------------------------------------------- moment 2b: which one is yours?
  function renderUnits(ask) {
    const units = (Array.isArray(ask.units) ? ask.units : []).filter((u) => u && clean(u.unit, 40)).slice(0, MAX_UNITS_SHOWN)
      .map((u) => ({ unit: String(u.unit), label: clean(u.label, 80) || clean(u.unit, 40) }));
    const total = Number.isFinite(ask.unitCount) && ask.unitCount > units.length ? ask.unitCount : units.length;
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const list = h('ul', { class: 'ap-units', 'data-ap': 'units', 'aria-labelledby': `${id}-unit-h` });
    const count = h('p', { class: 'ap-muted', role: 'status', 'data-ap': 'unit-count' });
    const draw = (q = '') => {
      const nq = norm(q);
      const shown = nq ? units.filter((u) => norm(u.label).includes(nq) || norm(u.unit).includes(nq)) : units;
      list.replaceChildren(...shown.map((u, i) => h('li', {}, h('button', { type: 'button', class: 'ap-unit', tabindex: i === 0 ? '0' : '-1', 'data-unit': u.unit,
        onclick: () => runScan({ unit: u.unit }) }, u.label))));
      count.textContent = nq ? (shown.length ? `${shown.length} of ${units.length}` : 'No match. Check the number.') : '';
    };
    // one tab stop for the list; the arrow keys move within it
    list.addEventListener('keydown', (e) => {
      const btns = [...list.querySelectorAll('button')], at = btns.indexOf(document.activeElement);
      const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: btns.length - 1 }[e.key];
      if (to === undefined || at < 0) return;
      e.preventDefault();
      const next = btns[Math.max(0, Math.min(btns.length - 1, to))];
      btns.forEach((b) => { b.tabIndex = b === next ? 0 : -1; });
      next.focus();
    });
    draw();
    const head = heading('Which one is yours?', { id: `${id}-unit-h` });
    const filter = units.length > 8 ? h('div', { class: 'ap-field' },
      h('label', { for: `${id}-unit-filter` }, 'Find yours'),
      h('input', { type: 'text', id: `${id}-unit-filter`, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: 'Type your unit number', 'data-ap': 'unit-filter',
        oninput: (e) => draw(e.target.value) })) : null;
    // a list that is empty or cut short still lets the owner say which home is theirs
    // a unit that is not on file here: said, never swapped for the one that is; the host corrects it or goes on with their own facts
    const missed = ask.missed && clean(ask.missed.unit, 20) ? { unit: clean(ask.missed.unit, 20), address: clean(ask.missed.address, 200) } : null;
    const another = missed && units.length === 1; // the one record here is another unit's
    const missedLine = missed ? h('p', { class: 'ap-warn ap-warn-amber', 'data-ap': 'unit-missed' }, `Unit ${missed.unit} was not found at this address. ${another ? `The only record here is Unit ${units[0].unit}. Pick it if it is yours, or correct your unit.` : 'Pick yours from the list, or correct your unit.'}`) : null;
    const byHand = missed && !deps.recheck ? h('button', { type: 'button', class: 'ap-btn', 'data-ap': 'unit-by-hand', onclick: () => continueByHand(missed) }, `Continue with Unit ${missed.unit}: I will add its details`) : null;
    const typedUnit = missed || units.length === 0 || total > units.length ? h('form', { class: 'ap-entry', novalidate: true, 'data-ap': 'unit-typed', onsubmit: (e) => {
      e.preventDefault();
      const raw = clean(e.currentTarget.querySelector('input').value, 20), v = typeof deps.oneUnit === 'function' ? deps.oneUnit(raw) : raw;
      if (v) runScan({ unit: v }); else { count.textContent = 'Type one unit number.'; e.currentTarget.querySelector('input').focus(); }
    } },
      h('div', { class: 'ap-field' }, h('label', { for: `${id}-unit-typed` }, missed ? 'Correct your unit number' : units.length ? 'Not in the list? Type your unit number' : 'Your unit number'),
        h('input', { type: 'text', id: `${id}-unit-typed`, autocomplete: 'off', maxlength: '20' })),
      h('button', { type: 'submit', class: 'ap-btn' }, 'Use this unit')) : null;
    show(whereLine(), head, missedLine,
      total > 1 ? h('p', { class: 'ap-muted', 'data-ap': 'unit-intro' }, `This address has ${total.toLocaleString('en-US')} homes.`) : null,
      filter, count, units.length ? list : null, typedUnit,
      h('div', { class: 'ap-actions ap-actions-start' }, byHand,
        another ? null : h('button', { type: 'button', class: 'ap-btn', 'data-ap': 'whole', onclick: () => runScan({ ownerType: ask.whole === 'house' ? 'house' : 'building' }) }, ask.whole === 'house' ? 'I own the whole property' : 'I own the whole building'),
        deps.onCancel ? cancelButton() : null));
    focusOn(head);
    say(missed ? `Unit ${missed.unit} was not found at this address. Which one is yours?` : 'Which one is yours?');
  }
  /** The unit is not on file: the place is added as that unit, with only what the host enters. */
  function continueByHand({ unit, address }) {
    S.typed = address || S.typed; S.unit = unit; S.byHand = true;
    S.result = null; S.facts = []; S.income = null; S.ownerEdits = Object.create(null);
    keepTicked([], tickedNow());
    S.identity = { status: 'needs_confirmation', key: null, scope: 'unit', reason: `Unit ${unit} was not found on the county record, so nothing is filled in for it.` };
    startByHand(); renderFound();
  }

  /** Several homes on the lot and nothing says which part is the host's: everything below is the whole lot's, and one press answers it. */
  function lotAsk(lot) {
    const typed = clean(lot.typed, 20), listed = (Array.isArray(lot.listed) ? lot.listed : []).map((u) => clean(u, 20)).filter(Boolean);
    const homes = Number(lot.homes) || 0;
    // "One unit" means the one typed; when several were typed none of them is, so which one is asked
    const pickUnit = () => (lot.several ? renderUnits({ units: [], unitCount: homes, whole: lot.whole }) : runScan({ ownerType: 'condo', ...(typed ? { unit: typed } : {}) }));
    return h('div', { class: 'ap-part', role: 'group', 'data-ap': 'lot', 'aria-labelledby': `${id}-lot-h` },
      h('p', { class: 'ap-warn ap-warn-amber', id: `${id}-lot-h` }, h('strong', {}, `${clean(lot.label, 120)}.`)),
      typed ? h('p', { class: 'ap-muted' }, `You typed Unit ${typed}. ${listed.length ? `The county record lists Unit ${listed.join(', ')} here` : 'The county record does not list the units here'}, so these figures are still for the whole lot.`)
        : lot.several ? h('p', { class: 'ap-muted' }, 'You typed more than one unit, so these figures are still for the whole lot.') : null,
      h('p', { class: 'ap-muted' }, `The county record shows ${homes} homes on this parcel. Do you own or control the whole property, or one unit?`),
      h('div', { class: 'ap-actions ap-actions-start' },
        h('button', { type: 'button', class: 'ap-btn', 'data-ap': 'lot-whole', onclick: () => runScan({ ownerType: lot.whole === 'house' ? 'house' : 'building' }) }, 'The whole property'),
        h('button', { type: 'button', class: 'ap-btn', 'data-ap': 'lot-unit', onclick: pickUnit }, typed ? `One unit (Unit ${typed}, as you typed)` : 'One unit')));
  }

  // ---------------------------------------------------------------- moments 2c and 3: what we found, and where it is rented
  function readLinks() {
    const out = [], seen = new Set();
    for (const raw of S.linksText.split(/\r?\n/).slice(0, MAX_LINES)) {
      const line = raw.trim();
      if (!line) continue;
      let r = null;
      try { r = (typeof deps.recogniseLink === 'function' ? deps.recogniseLink : recogniseByHost)(line); } catch { r = null; }
      const ok = !!r && (r.kind === 'listing' || r.kind === 'calendar') && typeof r.url === 'string' && /^https?:\/\//i.test(r.url);
      const lid = ok ? `ok ${r.url}` : `no ${line}`;
      if (seen.has(lid)) continue;
      seen.add(lid);
      out.push(ok ? { id: lid, ok: true, kind: r.kind, channel: clean(r.channel, 40) || 'other', url: r.url }
        : { id: lid, ok: false, profile: r?.kind === 'profile', channel: clean(r?.channel, 40), text: line });
    }
    return out;
  }

  /** What a link can point at: the things ticked above, then the standard kinds as a new space. */
  function targetsNow() {
    const mine = draftsNow().map((d) => ({ value: `draft:${d.space}`, label: d.title, type: d.type }));
    for (const i of S.ideas) if (S.ticked.has(i.key)) mine.push({ value: `idea:${i.key}`, label: i.label, type: typeOfIdea(i.key) });
    for (const k of kindKeys) if (S.kinds.has(k)) mine.push({ value: `kind:${k}`, label: spaceTypes[k], type: k });
    const fresh = kindKeys.filter((k) => !S.kinds.has(k)).map((k) => ({ value: `new:${k}`, label: spaceTypes[k], type: k }));
    return { mine, fresh };
  }
  function targetFor(link, T) {
    const kept = S.linkChoice.get(link.id);
    if (kept && (T.mine.some((o) => o.value === kept) || T.fresh.some((o) => o.value === kept))) return kept;
    const usual = USUAL_KIND[link.channel];
    const guess = (usual && (T.mine.find((o) => o.type === usual) ?? T.fresh.find((o) => o.type === usual))) || T.mine[0] || T.fresh[0];
    return guess ? guess.value : null;
  }

  /** The exact thing handed to deps.onDone; the running line counts from the same answer. */
  function collect() {
    const spaces = [], refOf = new Map();
    const add = (target, type, title, fromIdea) => { const ref = `s${spaces.length + 1}`; spaces.push({ ref, type, title, fromIdea }); refOf.set(target, ref); return ref; };
    for (const d of draftsNow()) { add(`draft:${d.space}`, d.type, d.title, null); Object.assign(spaces[spaces.length - 1], { quantity: d.quantity, draft: d }); }
    for (const i of S.ideas) if (S.ticked.has(i.key)) add(`idea:${i.key}`, typeOfIdea(i.key), i.label, i.key);
    for (const k of kindKeys) if (S.kinds.has(k)) add(`kind:${k}`, k, spaceTypes[k], null);
    const T = targetsNow(), links = [];
    for (const link of readLinks()) {
      if (!link.ok) continue;
      const target = targetFor(link, T);
      if (!target) continue;
      const kind = target.slice(target.indexOf(':') + 1);
      const ref = refOf.get(target) ?? add(target, kind, spaceTypes[kind], null); // "a new space": added once, however many links point at it
      links.push({ channel: link.channel, kind: link.kind, url: link.url, spaceRef: ref });
    }
    let street, city, state, zip;
    if (S.result) {
      const p = S.result.parts && typeof S.result.parts === 'object' ? S.result.parts : {};
      const sp = splitAddress(clean(S.result.address, 240) || S.typed);
      street = clean(p.street, 200) || sp.street; city = clean(p.city, 80) || sp.city; state = clean(p.state, 2).toUpperCase() || sp.state; zip = clean(p.zip, 10) || sp.zip;
    } else {
      street = splitAddress(S.typed).street; city = clean(S.place.city, 80); state = clean(S.place.state, 2).toUpperCase(); zip = clean(S.place.zip, 10);
    }
    street = street || S.typed;
    // One home in a building: the street must carry the unit, or two units at one address would be saved as the same place.
    // Which unit, and whether any of this is theirs, is the scan's own scope (core/lot-scope.js); only without one is the typed text read here.
    const part = S.result?.part ?? null, unsaid = part?.scope === 'whole_unsaid';
    const unit = part?.scope === 'whole_said' ? null : part?.unit || S.unit || unitIn(S.typed);
    const same = (/** @type {any} */ u) => String(u ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase();
    if (unit && same(unitIn(street)) !== same(unit) && !new RegExp(`(?:\\bunit|#|\\bapt\\.?|\\bsuite)\\s*${unit.replace(/[^a-z0-9]/gi, '')}\\b`, 'i').test(street)) street = `${street} Unit ${unit}`;
    // What the scan learned about the home itself (kind, bedrooms, where it is), so the page can compare it with similar listings.
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    // While which part is theirs is unsaid, what the scan says is the whole lot's: none of it is saved as this host's,
    // and the place is marked so that no later screen takes it for one home. Once it is said, what was said is kept with the place.
    const beds = S.result ? (Array.isArray(S.result.facts) ? S.result.facts : []).find((f) => f?.key === 'bedrooms')?.value : null;
    const at = S.result?.profile?.attributes?.location?.value;
    const about = S.result ? { type: !unsaid && typeof S.result.type === 'string' ? S.result.type : null, bedrooms: unsaid ? null : num(beds), lat: num(at?.lat), lng: num(at?.lng), ...(part ? { scope: unsaid ? 'whole_unsaid' : part.scope === 'unit' ? 'unit' : 'whole', homes: num(S.result.lot?.homes) ?? num(Number(S.result.profile?.attributes?.units?.value) || null) } : {}) }
      : S.byHand ? { type: null, bedrooms: null, lat: null, lng: null, scope: 'unit', homes: null } : null;
    return {
      place: { address: street || null, city: city || null, state: state || null, zip: zip || null, title: street },
      about,
      spaces, links,
      // only figures the scan worked out here; each keeps whether local rules were applied to it, so the assistant can say so
      ideas: S.ideas.filter((i) => !unsaid && i.lowCents !== null && i.highCents !== null && (!i.net || i.net.status === 'estimated'))
        .map((i) => ({ key: i.key, label: i.label, lowCents: i.lowCents, highCents: i.highCents, rulesApplied: i.rulesApplied === true,
          rulesCoverage: i.rulesApplied === true ? 'full' : i.uncheckedReason === 'no_rule_on_file' ? 'no_rule_on_file' : 'none' })),
      scanned: Boolean(S.result),
      // the unit only when the host picked or typed it here: the record's own never goes into a saved address
      ...(deps.recheck ? { unit: part?.source === 'record' ? null : S.unit || null, source: part?.source ?? null } : {}),
    };
  }

  /**
   * Work the ideas out again from the scanned profile with the owner's answers (photo corrections, "Do you live here?", place of rules).
   * Every figure comes from deps.summarizeScanProfile: the same legal net-income pipeline as the estimator. Returns false if it cannot.
   */
  function recompute({ keepOrder = false } = {}) {
    const scan = S.result;
    if (!scan?.profile || typeof deps.summarizeScanProfile !== 'function') return false;
    const next = deps.summarizeScanProfile(scan.profile, { type: scan.type, part: scan.part, owner: S.ownerEdits, residence: S.residence, rulePlace: S.rulePlace, assumptions: S.handAssume ?? null });
    const { facts, ideas, income } = readFindings(next);
    const offered = new Set(ideas.map((i) => i.key));
    ideas.push(...S.carried.filter((i) => !offered.has(i.key)));
    S.facts = facts; S.income = income; S.profileNow = next.profile;
    if (keepOrder) { // the photo: keep the order of the ideas already on screen as their ranges change
      const byKey = new Map(ideas.map((i) => [i.key, i]));
      const kept = S.ideas.flatMap(({ key }) => { const idea = byKey.get(key); byKey.delete(key); return idea ? [idea] : []; });
      S.ideas = [...kept, ...byKey.values()];
    } else S.ideas = ideas;
    return true;
  }

  function renderFound() {
    const found = !!S.result;
    const rows = new Map(); // link id -> its row, so rows already on screen stay put while the owner types
    const summary = h('p', { class: 'ap-summary', role: 'status', 'data-ap': 'summary' });
    const error = h('p', { class: 'ap-error', role: 'alert', 'data-ap': 'error' });
    const linkList = h('ul', { class: 'ap-links', 'data-ap': 'links', 'aria-label': 'Links you pasted' });
    const addBtn = h('button', { type: 'button', class: 'ap-btn ap-primary', 'data-ap': 'add' }, 'Add property');

    function fillSelect(select, link, T) {
      const options = (list) => list.map((o) => h('option', { value: o.value }, o.label));
      select.replaceChildren(
        T.mine.length ? h('optgroup', { label: 'What you ticked' }, options(T.mine)) : null,
        T.fresh.length ? h('optgroup', { label: 'A new space' }, options(T.fresh)) : null);
      const v = targetFor(link, T);
      if (v) select.value = v;
    }
    function linkRow(link, n) {
      if (!link.ok) {
        return { node: h('li', { class: 'ap-link ap-link-off', 'data-ap': 'link', 'data-state': 'ignored' },
          h('div', { class: 'ap-link-what' },
            h('span', { class: 'ap-link-site' }, link.profile ? `${siteName(link.channel)} profile page` : 'Not recognised'),
            h('span', { class: 'ap-link-url' }, link.text.length > 90 ? `${link.text.slice(0, 90)}…` : link.text),
            link.profile ? h('span', { class: 'ap-muted' }, "Paste the listing's own link instead.") : null)) };
      }
      const sid = `${id}-for-${n}`;
      const select = h('select', { id: sid, 'data-ap': 'link-space', onchange: () => { S.linkChoice.set(link.id, select.value); sync({ rows: false }); } });
      return { select, node: h('li', { class: 'ap-link', 'data-ap': 'link', 'data-state': link.kind, 'data-channel': link.channel },
        h('div', { class: 'ap-link-what' },
          h('span', { class: 'ap-link-site' }, siteName(link.channel)),
          h('span', { class: 'ap-chip' }, link.kind === 'calendar' ? 'Calendar link' : 'Listing link'),
          h('span', { class: 'ap-link-url' }, link.url.length > 90 ? `${link.url.slice(0, 90)}…` : link.url)),
        h('div', { class: 'ap-field' }, h('label', { for: sid }, 'For which space?'), select)) };
    }
    let rowN = 0;
    /** Bring the link rows, their selects and the running line in step with what is ticked and pasted. */
    function sync({ rows: redraw = true } = {}) {
      const links = readLinks(), T = targetsNow();
      if (redraw) {
        const targets = JSON.stringify(T);
        const keys = new Set(links.map((l) => l.id));
        for (const key of rows.keys()) if (!keys.has(key)) rows.delete(key);
        for (const link of links) {
          if (!rows.has(link.id)) rows.set(link.id, linkRow(link, ++rowN));
          const row = rows.get(link.id);
          if (row.select && row.targets !== targets) {
            fillSelect(row.select, link, T);
            row.targets = targets;
          }
        }
        syncChildren(linkList, links.map((l) => rows.get(l.id).node));
        linkList.hidden = !links.length;
      }
      const r = collect();
      const sites = new Set(r.links.map((l) => l.channel)).size;
      const text = S.result?.estimate?.saved ? `This address is already in your places. ${r.spaces.length ? `${plural(r.spaces.length, 'space')} will be added to it` : 'Nothing new to add'}`
        : r.spaces.length
        ? `${plural(r.spaces.length, 'space')}${sites ? ` and ${plural(sites, 'site')}` : ''} will be added`
        : 'The property will be added on its own. Tick anything you rent to add it too.';
      writeText(summary, text);
    }

    const tiles = new Map(), ideas = new Map();
    const lot = S.result?.lot ?? null, shared = S.result?.shared ?? null;
    const factsList = h('ul', { class: 'ap-facts', 'data-ap': 'facts', 'aria-label': lot ? 'About the whole lot' : 'About your property', hidden: true });
    const groups = h('div', { class: 'ap-idea-groups' });
    const easyList = h('div', { class: 'ap-ideas' });
    const easySection = h('section', { class: 'ap-part', 'data-ap': 'easy', 'aria-labelledby': `${id}-easy-h` },
      h('h3', { id: `${id}-easy-h` }, 'Easy to add'),
      h('p', { class: 'ap-muted' }, 'Tick anything you want to rent. You can change it later.'),
      easyList);
    const moreList = h('div', { class: 'ap-ideas' }), moreSummary = h('summary');
    const moreSection = h('details', { class: 'ap-more', 'data-ap': 'more' }, moreSummary, moreList);
    moreSection.open = !S.ideas.some((i) => i.easy) || S.ideas.some((i) => !i.easy && S.ticked.has(i.key));
    const kindsSection = h('fieldset', { class: 'ap-kinds-set', 'data-ap': 'kinds' },
      h('legend', {}, 'What do you rent here?'),
      h('div', { class: 'ap-kinds' }, kindKeys.map((k) => {
        const box = h('input', { type: 'checkbox', class: 'ap-check', 'data-kind': k });
        box.checked = S.kinds.has(k);
        box.addEventListener('change', () => { if (box.checked) S.kinds.add(k); else S.kinds.delete(k); sync(); });
        return h('label', { class: 'ap-kind' }, box, h('span', {}, spaceTypes[k]));
      })));

    const draftList = h('div', { class: 'ap-ideas' });
    const draftSection = h('section', { class: 'ap-part', 'data-ap': 'drafts', 'aria-labelledby': `${id}-drafts-h` },
      h('h3', { id: `${id}-drafts-h` }, 'Drafts from your estimate'),
      h('p', { class: 'ap-muted' }, 'Each ticked space is saved as a draft with its name, size and suggested price. Nothing is published. Review each one first.'),
      draftList);
    function draftCard(d) {
      const each = `$${d.price.toLocaleString('en-US')} a month${d.quantity > 1 ? ' each' : ''}${d.mark ? ` (${d.mark})` : ''}`;
      const name = h('span', { class: 'ap-idea-name' }, d.quantity > 1 ? `${d.title} × ${d.quantity}` : d.title);
      if (d.saved) return h('div', { class: 'ap-idea', 'data-draft': d.space, 'data-saved': true }, h('span', { class: 'ap-idea-body' }, name, h('span', { class: 'ap-idea-why' }, 'Already in your listings')));
      const box = h('input', { type: 'checkbox', class: 'ap-check' });
      box.checked = !S.draftsOff.has(d.space);
      box.addEventListener('change', () => { if (box.checked) S.draftsOff.delete(d.space); else S.draftsOff.add(d.space); sync(); });
      return h('label', { class: 'ap-idea', 'data-draft': d.space }, box, h('span', { class: 'ap-idea-body' }, name,
        h('span', { class: 'ap-idea-range' }, each), d.sqft ? h('span', { class: 'ap-idea-why' }, `About ${d.sqft.toLocaleString('en-US')} sq ft${d.sizeNote ? ` (${d.sizeNote})` : ''}`) : null));
    }

    function factTile(f) {
      const label = clean(f.label, 60);
      const text = clean(f.text, 120) || clean([f.value, f.unit].filter((x) => x != null && x !== '').join(' '), 120);
      let tile = tiles.get(f.key);
      if (!tile) {
        const name = h('span', { class: 'ap-fact-label' }, label);
        const value = h('span', { class: 'ap-fact-text' }, text);
        const node = h('li', { class: 'ap-fact', 'data-ap': 'fact', 'data-fact': f.key }, name, value);
        tile = { name, value, node, animation: null };
        tiles.set(f.key, tile);
      } else {
        const labelChanged = writeText(tile.name, label);
        const valueChanged = writeText(tile.value, text);
        if ((labelChanged || valueChanged) && tile.node.isConnected && !calm()) {
          tile.animation?.cancel();
          tile.animation = tile.node.animate?.([{ backgroundColor: 'var(--accent-soft)' }, { backgroundColor: 'var(--surface-2)' }], 360);
        }
      }
      return tile.node;
    }

    let ideaN = 0;
    const link = (text, url) => (url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text) : text);
    const sourceOf = (x) => (x.source ? [' Source: ', link(x.source, x.sourceUrl), '.'] : []);
    /** What was taken off, why, and where each rule comes from (everything here is computed in /core, not here). */
    function extraNodes(idea) {
      const n = idea.net;
      if (!n) return [];
      // the rule status in plain words (the core's own note names the city; here it is one fixed sentence per case)
      const rulesWords = n.rules === 'unknown' ? (idea.stay === 'mid' || idea.stay === 'lease'
        ? 'The short-term rental rules do not apply to stays over 30 days. Rules for longer stays and leases are not on file here: check them before renting.'
        : 'Local rules are not on file for this place: check with your city before you start.') : n.rules === 'not_verified' ? 'The local rule text is not verified yet: check with your city.' : n.rulesText;
      const out = [];
      if (n.status === 'not_permitted') {
        out.push(h('p', { class: 'ap-idea-bad', 'data-ap': 'not-permitted' }, ...(/^Not permitted/i.test(n.notPermitted?.reason ?? '') ? [] : [h('strong', {}, 'Not permitted. ')]), n.notPermitted?.reason ?? n.rulesText, ...(n.notPermitted ? sourceOf(n.notPermitted) : [])));
        return out;
      }
      if (n.status === 'needs_input') {
        out.push(h('p', { class: 'ap-idea-note', 'data-ap': 'no-figure' }, n.notAvailable ? `No figure: not available. ${n.notAvailable}.`
          : `No figure yet: no sourced price is on file for this. ${n.rules === 'unknown' || n.rules === 'not_verified' ? rulesWords : ''}`.trim()));
        return out;
      }
      // a figure no verified local rule was applied to: said next to it, not only inside the details
      // a use the place's verified rules do not cover (a pool, a backyard) is not a failed check: an amber note, not the red warning
      if (!idea.rulesApplied && idea.uncheckedReason === 'no_rule_on_file') out.push(h('p', { class: 'ap-warn ap-warn-amber', 'data-ap': 'idea-no-rule-on-file' }, 'No local rule is on file for this use here: check before renting.'));
      else if (!idea.rulesApplied) out.push(h('p', { class: 'ap-warn', 'data-ap': 'idea-rules-not-applied' }, `Local rules were NOT applied to this figure. ${n.rules === 'unknown' || n.rules === 'not_verified' ? rulesWords : 'The address did not say which local rules apply: choose the place above.'}`));
      const open = S.openMoney.has(idea.key);
      const list = h('ul', { class: 'ap-money' });
      if (n.grossCents !== null) list.append(h('li', {}, `Gross ${dollars(n.grossCents)} a year`));
      if (n.cap) list.append(h('li', { 'data-ded': 'cap' }, n.cap.quantity
        ? `${n.cap.label}: ${plural(n.cap.perUnitNights, 'night')} of ${n.cap.perUnitUncapped} for each unit, ${n.cap.nights} of ${n.cap.uncapped} in all.`
        : `${n.cap.label}: ${plural(n.cap.nights, 'night')} of ${n.cap.uncapped}.`, ...sourceOf(n.cap)));
      for (const d of n.deductions) {
        list.append(h('li', { 'data-ded': d.kind },
          d.subtracted ? `−${dollars(d.cents)} ` : `${dollars(d.cents)} paid by the guest, not taken from you: `, d.label,
          ...(d.planningDefault ? [' (unverified Everyspace planning default)'] : sourceOf(d)), d.toVerify ? ' To verify.' : ''));
      }
      if (!n.deductions.length && !n.cap) list.append(h('li', {}, 'No rule on file takes anything off.'));
      for (const t of n.notIncluded) list.append(h('li', { 'data-ded': 'not-included' }, `${t}.`));
      list.append(h('li', { class: 'ap-money-net' }, h('strong', {}, `Net ${dollars(n.netCents)} a year`), ' (the range above is the cautious to the hopeful case).'));
      if (n.netIfTaxOnTopCents !== null) list.append(h('li', {}, `Or ${dollars(n.netIfTaxOnTopCents)} if the occupancy tax is added on top of your price (to verify).`));
      const det = h('details', { class: 'ap-moneyd', 'data-ap': 'how' },
        h('summary', {}, 'How this net is worked out'), list,
        h('p', { class: 'ap-idea-note' }, [rulesWords, ...n.sourced.map((x) => `${x.what.charAt(0).toUpperCase()}${x.what.slice(1)} from ${x.source}.${x.note ? ` ${x.note}` : ''}`),
          n.defaults.length ? `Default assumptions (not from local data): ${n.defaults.join(', ')}.` : ''].filter(Boolean).join(' ')));
      det.open = open;
      det.addEventListener('toggle', () => { if (det.open) S.openMoney.add(idea.key); else S.openMoney.delete(idea.key); });
      out.push(det);
      const alt = n.ifNotLiving;
      if (alt && alt.status === 'not_permitted') out.push(h('p', { class: 'ap-idea-bad', 'data-ap': 'if-not-living' }, h('strong', {}, 'If you do not live here: not permitted. '), String(alt.reason).replace(/^Not permitted because /i, 'Because '), ...(alt.source ? sourceOf(alt) : [])));
      else if (alt && alt.status === 'estimated') out.push(h('p', { class: 'ap-idea-note', 'data-ap': 'if-not-living' }, `If you do not live here: about ${dollars(alt.lowCents)} to ${dollars(alt.highCents)} a year.${idea.rulesApplied ? '' : ' Local rules were NOT applied to this figure either.'}`));
      return out;
    }
    function ideaCard(idea) {
      let row = ideas.get(idea.key);
      if (!row) {
        const n = ++ideaN;
        const nameId = `${id}-idea-${n}-n`, whyId = `${id}-idea-${n}-w`;
        const box = h('input', { type: 'checkbox', class: 'ap-check', 'aria-labelledby': nameId, 'aria-describedby': whyId, 'data-idea': idea.key });
        box.checked = S.ticked.has(idea.key);
        box.addEventListener('change', () => { if (box.checked) S.ticked.add(idea.key); else S.ticked.delete(idea.key); sync(); });
        const name = h('span', { class: 'ap-idea-name', id: nameId });
        const detail = h('span', { id: whyId, class: 'ap-idea-more' });
        const extra = h('div', { class: 'ap-idea-extra', 'data-ap': 'idea-extra' });
        const label = h('label', { class: 'ap-idea', 'data-ap': 'idea', 'data-key': idea.key }, box, h('span', { class: 'ap-idea-body' }, name, detail));
        row = { name, detail, extra, node: h('div', { class: 'ap-idea-wrap' }, label, extra) };
        ideas.set(idea.key, row);
      }
      writeText(row.name, idea.label);
      const line = (cls, text, atStart) => {
        const el = row.detail.querySelector('.' + cls);
        if (!text) el?.remove();
        else if (el) writeText(el, text);
        else row.detail.insertBefore(h('span', { class: cls }, text), atStart ? row.detail.firstChild : null);
      };
      line('ap-idea-why', S.result?.lot ? '' : idea.why, true); // "your home is …" is not true of a whole lot not yet said to be theirs
      line('ap-idea-range', rangeText(idea), false);
      line('ap-idea-feas', feasText(idea), false);
      row.extra.dataset.status = idea.net?.status ?? '';
      row.extra.replaceChildren(...extraNodes(idea));
      return row.node;
    }

    // "Do you live here?" and, when the lookup found no place, "Which local rules apply?": the same questions, words and rules as the estimator
    const incomeBox = h('section', { class: 'ap-part ap-income', 'data-ap': 'income', 'aria-labelledby': `${id}-live-h`, hidden: true });
    const liveNote = h('p', { class: 'ap-muted', id: `${id}-live-help`, 'data-ap': 'live-help' });
    const placeNote = h('p', { class: 'ap-warn', role: 'status', 'data-ap': 'rules-not-applied', hidden: true });
    const radio = (value, text) => {
      const input = h('input', { type: 'radio', name: `${id}-live`, value, class: 'ap-radio', 'data-ap': `live-${value}` });
      input.checked = (S.residence ?? 'skip') === value;
      input.addEventListener('change', () => {
        if (!input.checked) return;
        S.residence = value === 'yes' || value === 'no' ? value : null;
        if (S.result?.estimate) setDrafts(S.result.estimate.again(S.residence)); // rooms or the whole home: that answer decides
        if (recompute()) { syncFindings(); sync(); }
        say(S.residence === 'no' ? 'Showing figures for a home you do not live in.' : S.residence === 'yes' ? 'Showing figures for your primary residence.' : 'Showing both cases.');
      });
      return h('label', { class: 'ap-kind' }, input, h('span', {}, text));
    };
    const placeSelect = h('select', { id: `${id}-rules-place`, 'data-ap': 'rules-place', 'aria-describedby': `${id}-rules-place-help` });
    const placeField = h('div', { class: 'ap-field', 'data-ap': 'rules-place-field', hidden: true },
      h('label', { for: `${id}-rules-place` }, 'Which local rules apply?'), placeSelect,
      h('p', { class: 'ap-muted', id: `${id}-rules-place-help` }, 'The address did not tell us the place. Only these places have verified rules on file.'));
    placeSelect.addEventListener('change', () => {
      S.rulePlace = placeSelect.value;
      if (recompute()) { syncFindings(); sync(); }
    });
    incomeBox.append(h('h3', { id: `${id}-live-h` }, 'Do you live here?'), liveNote,
      h('div', { class: 'ap-kinds', role: 'radiogroup', 'aria-labelledby': `${id}-live-h`, 'aria-describedby': `${id}-live-help` },
        radio('yes', 'Yes, it is my primary residence'), radio('no', 'No, an investment or second home'), radio('skip', 'Skip: show both')),
      placeField, placeNote,
      // what the estimate carried over besides the answers above, so the figures here are explained, not silently different
      ...(S.handAssume && (Array.isArray(deps.prefill?.assumptionNotes) ? deps.prefill.assumptionNotes : []).length
        ? [h('p', { class: 'ap-muted', 'data-ap': 'from-estimate-settings' }, `From your estimate: ${deps.prefill.assumptionNotes.map((t) => clean(t, 600)).join('; ')}.`)] : []),
      // the estimator confirmed none of its options feasible: the ticked ones came from its upper estimate and are not checked
      ...(deps.prefill?.feas === 'unconfirmed' && prefillKeys.size
        ? [h('p', { class: 'ap-muted', 'data-ap': 'from-estimate-unconfirmed' }, 'None of the options ticked from your estimate was confirmed feasible there (for example, the rules are not on file). They are ticked because they made up its upper estimate, not because they were checked. Check each one before renting it out.')] : []));
    function syncIncome() {
      const inc = S.income;
      incomeBox.hidden = !inc;
      if (!inc) return;
      writeText(liveNote, `This decides what is legal. Where verified rules apply (City of Los Angeles: more than 6 months a year; unincorporated Los Angeles County: 275 days or more), stays of 30 days or less are allowed only in the host's own primary residence.${inc.residenceMatters ? '' : ' No verified rule on file for this place depends on your answer.'}`);
      placeField.hidden = !inc.askPlace;
      if (inc.askPlace && placeSelect.options.length !== inc.placeChoices.length + 2) {
        placeSelect.replaceChildren(h('option', { value: '' }, 'Not chosen (rules not checked)'), ...inc.placeChoices.map((c) => h('option', { value: c.id }, c.label)), h('option', { value: 'other' }, 'Somewhere else (rules not on file)'));
      }
      placeSelect.value = S.rulePlace;
      // shown whenever any figure below carries no local rules: no place chosen, "somewhere else", a place with no rules on file, a lease
      // three states: not checked (red), partly checked (amber: the place's rules applied, the uses they do not cover named), fully checked (none)
      const unchosen = inc.askPlace && S.rulePlace === '';
      const state = unchosen ? 'none' : inc.rulesCoverage === 'partial' ? 'partial' : inc.rulesCoverage === 'full' || !inc.anyUnchecked ? 'full' : 'none';
      placeNote.hidden = state === 'full';
      placeNote.dataset.coverage = state;
      placeNote.classList.toggle('ap-warn-amber', state === 'partial');
      const list = (xs) => xs.map((u) => u.label).join(', ');
      writeText(placeNote, state === 'full' ? '' : unchosen
        ? 'Local rules were NOT applied to these figures. In a place with short-term rental rules the real figure may be much lower, or not permitted. Choose the place above.'
        : state === 'partial'
          ? `Short-term rental rules for ${inc.places.join(' and ')} are applied. No local rule is on file for: ${list(inc.uncovered)} — check before renting.`
          : inc.places.length
            ? `Local rules were NOT applied to these figures: no local rule is on file for ${list(inc.uncovered)}. Check before renting.`
            : 'Local rules were NOT applied to these figures: no verified rules for this place are on file here. In a place with short-term rental rules the real figure may be much lower, or not permitted.');
    }

    function syncFindings() {
      syncIncome();
      syncChildren(factsList, S.facts.map(factTile));
      factsList.hidden = !S.facts.length;
      const easy = [], more = [];
      for (const idea of S.ideas) (idea.easy ? easy : more).push(ideaCard(idea));
      syncChildren(easyList, easy);
      syncChildren(moreList, more);
      writeText(moreSummary, 'More ideas (' + more.length + ')');
      draftList.replaceChildren(...S.drafts.map(draftCard));
      syncChildren(groups, [
        S.drafts.length ? draftSection : null,
        easy.length ? easySection : null,
        more.length ? moreSection : null,
        kindKeys.length && (!found || !S.ideas.length || S.kinds.size) ? kindsSection : null,
      ].filter(Boolean));
    }

    const head = heading(found ? "Here's what we found" : 'Add what you rent here.');
    const canShowPhoto = S.result?.profile && S.result.type !== 'condo' && !S.result.profile.geometry?.shared && typeof deps.summarizeScanProfile === 'function';
    const photoSlot = canShowPhoto ? h('div', { 'data-ap': 'photo', hidden: true }) : null;
    const idText = identityText(S.identity, found);
    const idLine = idText ? h('p', { class: 'ap-muted', 'data-ap': 'identity', 'data-identity': S.identity?.status ?? '' }, idText) : null;
    const parts = [whereLine(), head, idLine, lot ? lotAsk(lot) : null, found ? factsList : null,
      shared ? h('p', { class: 'ap-muted', 'data-ap': 'shared' }, `Yard, driveway, garage and the rest of the lot: ${clean(shared.label, 80).replace(/^S/, 's')}.`) : null, photoSlot, found && typeof deps.summarizeScanProfile === 'function' ? incomeBox : null];

    if (!found) {
      const field = (name, label, attrs) => {
        const input = h('input', { type: 'text', id: `${id}-${name}`, name, ...attrs });
        input.value = S.place[name];
        input.addEventListener('input', () => { S.place[name] = input.value; });
        return h('div', { class: 'ap-field' }, h('label', { for: `${id}-${name}` }, label), input);
      };
      parts.push(h('div', { class: 'ap-fields', 'data-ap': 'place-fields' },
        field('city', 'City', { maxlength: '80', autocomplete: 'address-level2' }),
        field('state', 'State', { maxlength: '2', autocomplete: 'address-level1', autocapitalize: 'characters', class: 'ap-upper' }),
        field('zip', 'ZIP', { maxlength: '10', inputmode: 'numeric', autocomplete: 'postal-code' })));
    }
    parts.push(groups);

    const paste = h('textarea', { id: `${id}-links`, rows: '3', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'data-ap': 'paste',
      placeholder: 'https://…' });
    paste.value = S.linksText;
    paste.addEventListener('input', () => { S.linksText = paste.value; sync(); });
    const linksHead = h('h3', { id: `${id}-links-h`, tabindex: '-1' }, 'Already renting it somewhere?');
    // "Find it": each button opens that site's own search at this address, in a new tab. The host sees the map there, taps their
    // listing and copies its link. Everyspace only builds the link: it never opens or reads the site itself.
    const where = clean((S.result && S.result.address) || S.typed, 240);
    const finder = h('div', { class: 'ap-find', 'data-ap': 'find' });
    if (where) {
      finder.append(h('p', { class: 'ap-find-help' }, 'Not sure of the link? Open the site’s map at your address, tap your listing, copy its link and paste it here.'));
      const row = h('div', { class: 'ap-find-row' });
      for (const [channel, url] of FIND_ON) {
        if (!siteNames[channel]) continue;
        row.append(h('a', { class: 'ap-find-link', href: url(where), target: '_blank', rel: 'noopener noreferrer', 'data-find': channel }, `Find it on ${siteNames[channel]}`));
      }
      const pasteBtn = h('button', { type: 'button', class: 'ap-find-paste', 'data-ap': 'paste-button' }, 'Paste a copied link');
      pasteBtn.addEventListener('click', async () => {
        let text = '';
        try { text = await Promise.race([navigator.clipboard.readText(), new Promise((_, no) => setTimeout(() => no(new Error('no answer')), 1500))]); } catch { text = ''; }
        if (typeof text === 'string' && text.trim()) {
          paste.value = `${paste.value.trim() ? `${paste.value.replace(/\s+$/, '')}\n` : ''}${text.trim().slice(0, 2000)}`;
          S.linksText = paste.value; sync();
        }
        paste.focus(); // the browser may not allow reading the clipboard: the box is ready for a normal paste either way
      });
      row.append(pasteBtn);
      finder.append(row);
    }
    // connectAfter: the page connects sites in its own step once the property exists, so only what is needed is asked here.
    if (deps.connectAfter) parts.push(h('p', { class: 'ap-after small muted', 'data-ap': 'after' }, 'Next: connect any site this is already on, starting with Airbnb. Then add photos.'));
    else parts.push(h('section', { class: 'ap-part', 'data-ap': 'renting', 'aria-labelledby': `${id}-links-h` },
      linksHead,
      finder,
      h('div', { class: 'ap-field' }, h('label', { for: `${id}-links` }, 'Paste your listing links or calendar links, one per line.'), paste),
      linkList));

    // several homes and not yet said which part is theirs: asked right here, then added with the answer. Nothing is saved before that.
    const askSlot = h('div', { 'data-ap': 'part-slot' });
    const askFirst = () => {
      if (!askSlot.firstChild) askSlot.append(partQuestion(() => { renderFound(); addNow(); }));
      addBtn.hidden = true;
      askSlot.querySelector('h3').focus(); say('Which part is yours?');
    };
    addNow = async () => {
      if (S.busy || S.done) return;
      if (isUnsaid() && typeof deps.answerScan === 'function') { askFirst(); return; }
      const result = collect();
      S.busy = true; addBtn.disabled = true; addBtn.textContent = 'Adding…'; error.textContent = '';
      try {
        await deps.onDone(result);
        if (destroyed) return;
        S.done = true; addBtn.textContent = 'Added';
      } catch (e) {
        if (destroyed) return;
        error.textContent = clean(e?.message, 300) || 'Not added yet. Press “Add property” again.';
        addBtn.disabled = false; addBtn.textContent = 'Add property';
      } finally { S.busy = false; }
    };
    addBtn.addEventListener('click', () => addNow());
    parts.push(h('div', { class: 'ap-foot' }, summary, askSlot, error,
      h('div', { class: 'ap-actions' }, deps.onCancel ? cancelButton() : null, addBtn)));

    syncFindings();
    show(parts);
    sync();
    if (photoSlot) mountPhoto(photoSlot, () => { syncFindings(); sync(); });
    focusOn(head);
    if (!found) say('Add what you rent here.');
    else if (S.facts.length) say(`Found ${plural(S.facts.length, 'thing')} about ${lot ? 'the whole lot. Which part is yours?' : 'your property.'}`);
    else say(`Found ${plural(S.ideas.length, 'idea')} for ${lot ? 'the whole lot. Which part is yours?' : 'your property.'}`);
  }

  function mountPhoto(slot, refreshFindings) {
    const scan = S.result;
    let profile = scan.profile, pending = false;
    const owner = S.ownerEdits;
    const current = () => !destroyed && S.result === scan;
    const queueRefresh = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        if (!current()) return;
        if (!recompute({ keepOrder: true })) return;
        profile = S.profileNow;
        refreshFindings();
      });
    };

    import('../estimate/lot-map.js').then(({ initLotMap, sourceFromProfile }) => {
      if (!current() || !sourceFromProfile(profile)) return;
      photo = initLotMap({
        mount: slot, title: 'Check it on the photo', idPrefix: id + '-lm', requirePhoto: true,
        getProfile: () => profile,
        applyOwnerCorrections(batch) {
          for (const [key, value] of Object.entries(batch)) owner[key] = { value, unit: key.endsWith('_sqft') ? 'sqft' : undefined };
          queueRefresh();
        },
        clearOwnerCorrections(keys) {
          for (const key of keys) delete owner[key];
          queueRefresh();
        },
      });
      photo.update();
    }).catch(() => { if (current()) { stopPhoto(); slot.hidden = true; } });
  }

  renderAsk();

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stopScan();
      dropSuggest();
      stopPhoto();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      root.replaceChildren();
      root.classList.remove('ap');
    },
  };
}
