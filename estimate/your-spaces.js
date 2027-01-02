// "Your spaces": address in, answer out. Draws the card from core/spaces.js: the lot with its spaces, what each makes a month, the best
// set that can run together, and what to add. Not loaded with ?spaces=0. Answers live in memory and are dropped with the address.
import { buildSpaces, propertyKey, ANSWERS, NO_PRICE, MAX_HOMES, notIncluded, uncounted } from '../core/spaces.js';
import { encodePicks } from '../core/space-drafts.js';
import { knownOutsideLaCounty } from '../core/price-coverage.js';
import { zipRents } from '../core/providers/hud-safmr.js';
import { laCityFacts } from '../core/providers/la-city-property.js';
import { frameFor, frameProject, NAIP_BACKDROP } from './lot-map.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
/** A published price: cents are kept when it is under $10 (a price per kWh). */
const price = (n) => (n < 10 ? `$${n.toFixed(2)}` : usd(n));
const kUsd = (n) => (n >= 1000 ? `$${(Math.round(n / 100) / 10).toLocaleString('en-US')}k` : usd(n));
/** A use's monthly amount; from and to when it depends on which home the host lives in. */
const monthly = (u) => (u.most ? `${usd(u.monthly)} to ${usd(u.most)}` : usd(u.monthly));
/** The total for each home the host may live in: "If you live in the 3-bedroom: $2,410". Empty when it is the same for all. */
export const livesInText = (r) => (r.best.livesIn ?? []).map((x) => `If you live in ${x.home}: ${usd(x.total)}.`).join(' ');
const has = (a) => Boolean(a) && a.tag !== 'unavailable' && a.value !== null && a.value !== undefined;
const ringsOf = (g) => (g?.type === 'Polygon' ? [g.coordinates[0]] : g?.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : []);
const linkHost = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'source'; } };

const range = (low, high) => (low === high ? `about ${kUsd(low)}` : `${kUsd(low)} to ${kUsd(high)}`);
const inYear = (y) => (y ? ` (${y} dollars)` : '');
const years = (p) => (p.low === p.high ? `about ${p.low.toFixed(1)} years` : p.high < 1 ? 'under a year' : `${p.low < 10 ? p.low.toFixed(1) : Math.round(p.low)} to ${p.high < 10 ? p.high.toFixed(1) : Math.round(p.high)} years`);
/** The cost line of an addition: the figure and what kind it is, and the payback, or why there is none. */
export function costHtml(a) {
  const c = a.cost;
  if (!c) return esc(a.costGap ?? 'Cost not on file');
  const none = c.year && a.addedMonthly > 0 ? `. Payback not shown: the only cost on file is from ${c.year}` : '';
  return `Cost ${range(c.low, c.high)}${inYear(c.year)}${c.basis ? ` (${esc(c.basis)})` : ''}${a.payback ? `. Pays back in ${years(a.payback)}` : ''}${c.short ? `, ${esc(c.short)}` : ''}${none}`;
}
/** The total with additions, and by name what it leaves out for want of a cost. With nothing to count it says so, once the rents are in. */
export function withHtml(r, waiting = false) {
  const W = r.withAdditions, names = uncounted(r.additions, W), left = names.length ? `Not counted: ${esc(names.join(', '))} — cost not on file` : '';
  if (!(W.added > 0)) return waiting ? '' : `<p class="small" id="ys-not-counted" style="margin-top:6px">No total with additions. ${left || 'None of these has both added income and a cost on file'}.</p>`;
  const by = [...(r.best.livesIn ?? [])].reverse(), named = (h) => (/-bedroom$/.test(h) ? `${h} home` : h), other = by.slice(1).map((x) => `${usd(x.total + W.added)} if you live in ${named(x.home)}`).join(', ');
  const assumed = by.length ? ` if you live in ${esc(named(by[0].home))}` : '';
  const year = r.additions.find((a) => W.ids.includes(a.id) && a.cost.year)?.cost.year;
  return `<p style="margin-top:6px">Up to <strong id="ys-with">${usd(by.length ? by[0].total + W.added : W.total)} a month</strong>${assumed}${other ? ` (${esc(other)})` : ''} with ${W.ids.length === 1 ? 'one addition' : `${W.ids.length} additions that fit together`}, for ${range(W.costLow, W.costHigh)}${inYear(year)}${W.costShort ? `, ${esc(W.costShort)}` : ''}.${left ? ` <span class="small" id="ys-not-counted">${left}.</span>` : ''}</p>`;
}

/** A photo that has not come after this long is said to be unavailable (it still shows if it comes later). */
const PHOTO_LATE_MS = 30000;

/** The lot with 5 m around it: closer than the lot map's own frame. */
function closeFrame(ring) {
  const f = frameFor(ring), m = 10, b = f.bbox, bbox = [b[0] + m / f.kx, b[1] + m / f.ky, b[2] - m / f.kx, b[3] - m / f.ky];
  return { bbox, aspect: ((bbox[2] - bbox[0]) * f.kx) / ((bbox[3] - bbox[1]) * f.ky) };
}
/** Where a label sits: the inside point of a ring (pixels) farthest from its sides. */
export function labelPoint(ring) {
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0, N = 16;
  let best = [x0 + w / 2, y0 + h / 2], far = -1;
  for (let i = 1; i < N; i++) for (let j = 1; j < N; j++) {
    const x = x0 + (w * i) / N, y = y0 + (h * j) / N; let inside = false, d = Infinity;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
      const [ax, ay] = ring[a], [bx, by] = ring[b];
      if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      const L = (bx - ax) ** 2 + (by - ay) ** 2, t = L ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / L)) : 0;
      d = Math.min(d, Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)));
    }
    if (inside && d > far) { far = d; best = [x, y]; }
  }
  return best;
}

/** @param {{mount:HTMLElement, getProfile:()=>any, getZip:()=>string|null, getAddress:()=>string, fetch:any, isLoading?:()=>boolean, isPoolPending?:()=>boolean, onRentFacts?:()=>void}} o onRentFacts: rents a lease can stand beside came, or the owner changed the bedroom count they are read for; isLoading: the property record is still arriving; isPoolPending: a pool source has yet to answer */
export function initYourSpaces({ mount, getProfile, getZip, getAddress, fetch: f, isLoading = () => false, isPoolPending = () => false, onRentFacts = () => {}, wholeLotNote = (homes, keepsOne) => null }) {
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = new URL('./your-spaces.css', import.meta.url).href; document.head.append(css);
  let key = null, answers = { ...ANSWERS, use: {} }, rents = null, city = null, cityKey = '', sig = '', open = new Set(), last = null, askHome = false, told = ''; // told: the rents and count last told of; askHome: the owner tapped "change" on what the map says

  function forget() { key = null; answers = { ...ANSWERS, use: {} }; rents = null; city = null; cityKey = ''; open = new Set(); askHome = false; }
  // a rent lookup that fails or cannot start ends as "no price", never as a wait without end
  const waiting = () => Boolean(rents?.pending);
  function load(profile) {
    const at = profile.attributes, zip = getZip(), parcel = has(at.parcel_id) ? String(at.parcel_id.value) : '';
    const next = propertyKey(key, { address: getAddress() || (has(at.address) ? at.address.value : ''), parcel });
    if (!next?.kept) forget();
    key = next;
    if (!key) return;
    const deps = { fetch: f, now: new Date().toISOString(), timeoutMs: 8000 };
    const away = knownOutsideLaCounty(profile); // the same ZIP has another rent on the other side of the county line
    if (zip && ((rents?.zip !== zip && rents?.asking !== zip) || rents.away !== away)) {
      told = ''; // what was drawn from the rents before is gone: the next ones are news, even for the same ZIP
      const mine = rents = { ok: false, asking: zip, away, pending: true };
      const done = (r) => { if (rents === mine) { rents = r?.ok ? { ...r, away } : { ok: false, asking: zip, away, failed: r?.code !== 'other_area' }; paint(true); } };
      zipRents(zip, deps, profile).then(done, () => done(null));
    }
    if (parcel && at.jurisdiction?.value?.city === 'Los Angeles' && cityKey !== parcel) {
      cityKey = parcel;
      const set = (c) => { if (cityKey === parcel) { city = c; paint(true); } };
      laCityFacts({ apn: String(at.parcel_id.value) }, deps).then(set, () => set({ permitsFailed: true }));
    }
  }

  /** Say once, after the drawing under way, that usable rents came or that the owner changed the bedroom count beside them. */
  function tell() {
    const t = rents?.ok && !rents.laMetro ? `${rents.zip} ${answers.bedrooms}` : '';
    if (t !== told) { told = t; if (t) queueMicrotask(onRentFacts); }
  }

  const sourceHtml = (id, sources, basis = '') => (sources.length || basis ? `<details class="ys-src" data-ys-src="${esc(id)}"${open.has(id) ? ' open' : ''}><summary>Source</summary><ul>${sources.map((s) => `<li>${esc(s.text ?? s.publisher)} (<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(linkHost(s.url))}</a>)</li>`).join('')}${basis ? `<li>${esc(basis)}</li>` : ''}</ul></details>` : '');
  /** Beside every total: the spaces it leaves out because no price is on file. */
  const leftOut = (r, id) => { const t = notIncluded(r.best.unpriced); return t ? `<p class="small" id="${id}">${esc(t)}</p>` : ''; };
  const dateTag = (u) => tagHtml(u?.unconfirmed ? "rate's effective date not confirmed" : '');
  const tagHtml = (t) => (t ? ` <span class="ys-tag">${esc(t)}</span>` : '');
  const chip = (id, act, on, text) => `<button type="button" class="ys-chip" id="${esc(id)}" data-ys="${esc(act)}" aria-pressed="${on}">${esc(text)}</button>`;
  const step = (id, label, n, min, max) => `<span class="ys-step"><span class="small">${esc(label)}</span><button type="button" id="ys-${id}-down" data-ys="${id}:${n - 1}" aria-label="Fewer: ${esc(label)}"${n <= min ? ' disabled' : ''}>−</button><output>${n}</output><button type="button" id="ys-${id}-up" data-ys="${id}:${n + 1}" aria-label="More: ${esc(label)}"${n >= max ? ' disabled' : ''}>+</button></span>`;

  /** A use with a published figure that is not a rent for this space: what it is, never a monthly amount. */
  const benchHtml = (s, u) => `<li class="small" data-bench="${esc(u.id)}"><strong>${esc(u.label)}</strong>${u.bench && !u.bench.sentence ? `: ${u.bench.low === u.bench.high ? price(u.bench.low) : `${price(u.bench.low)} to ${price(u.bench.high)}`} ${esc(u.bench.per)}` : ''}.
    <span class="muted">${[u.bench?.what, u.rule].filter(Boolean).map((t) => `${esc(t)}.`).join(' ')} ${u.bench && !u.bench.sentence ? 'Not in the total.' : ''}</span>${sourceHtml(`b-${s.id}-${u.id}`, [...(u.bench?.sources ?? []), ...(u.ruleSource ? [u.ruleSource] : [])])}</li>`;
  function spaceHtml(s, r) {
    const one = s.id === 'one_home', pick = one ? null : r.best.picks[s.id], priced = s.uses.filter((u) => u.monthly > 0), off = !pick && !one;
    const shown = pick ?? priced[0] ?? null;
    const money = shown ? `<span class="ys-money">${tagHtml(s.tag)}${dateTag(shown)} ${monthly(shown)}<span class="small muted"> /month</span></span>` : `<span class="ys-money is-none">${s.uses.some((u) => u.bench) && s.type !== 'yard' && s.type !== 'pool' ? 'Not in the total' : s.uses.length ? NO_PRICE : s.notCounted ? 'Not in the total' : 'In use'}</span>`;
    const known = s.uses.filter((u) => u.monthly === null && (u.bench || u.barred));
    const waiting = s.uses.filter((u) => u.monthly === null && !known.includes(u)).map((u) => `${/^[A-Z]{2}/.test(u.label) ? u.label : u.label.toLowerCase()}${u.why ? ` (${u.why})` : ''}`);
    const note = s.notCounted ? s.notCounted : s.onlyIfAway ? 'If you move out. Not in the total' : off && priced.length ? 'Not in the total' : '';
    const chips = !s.onlyIfAway && !s.notCounted && !one && priced.length ? `<div class="ys-chips">${priced.map((u) => chip(`ys-use-${s.id}-${u.id}`, `use:${s.id}:${u.id}`, pick?.id === u.id, `${u.label} ${monthly(u)}`)).join('')}${chip(`ys-use-${s.id}-none`, `use:${s.id}:none`, off, 'Leave out')}</div>` : '';
    const guest = s.canBeGuest ? `<div class="ys-chips">${chip('ys-guest', `backBuilding:${answers.backBuilding === 'guest' ? 'garage' : 'guest'}`, answers.backBuilding === 'guest', 'It is a guest house')}</div>` : '';
    const F = r.facts;
    const steps = s.id === 'units' || s.id === 'one_home' || (s.id === 'second_home' && F.multi && !r.spaces.some((x) => x.id === 'units')) ? `<div class="ys-chips">${step('bedrooms', s.homes ? 'Or set every home to' : 'Bedrooms in each home', F.bedroomsEach, 0, 5)}</div>`
      : !F.multi && (s.id === 'rooms' || (s.id === 'home' && !r.spaces.some((x) => x.id === 'rooms'))) ? `<div class="ys-chips">${step('bedrooms', 'Bedrooms', F.bedrooms, 0, 9)}${F.liveHere ? step('bedroomsUsed', 'You use', Math.min(F.bedroomsUsed, F.bedrooms), 0, F.bedrooms) : ''}</div>` : '';
    const right = /^inferred/.test(s.tag ?? '') && (s.id === 'garage' || s.id === 'driveway') ? `<div class="ys-chips">${chip(`ys-yes-${s.id}`, `${s.id}:true`, false, 'Yes, I have this')}${chip(`ys-no-${s.id}`, `${s.id}:false`, false, 'I do not')}</div>` : '';
    return `<li class="ys-item${off ? ' is-off' : ''}" data-space="${esc(s.id)}"><div class="ys-row"><h3>${esc(s.label)}${shown ? '' : tagHtml(s.tag)}</h3>${money}</div>
      <p class="small muted">${esc(s.detail)}${note ? `. ${esc(note)}` : ''}</p>${steps}${right}${chips}${guest}
      ${sourceHtml(`s-${s.id}`, shown?.sources ?? [], s.basis)}
      ${known.length ? `<ul class="ys-other">${known.map((u) => benchHtml(s, u)).join('')}</ul>` : ''}
      ${waiting.length ? `<p class="small muted" style="margin-top:6px">${esc(NO_PRICE)}: ${esc(waiting.join(', '))}</p>` : ''}</li>`;
  }
  const gain = (a) => (a.low && a.high > a.low ? `+${usd(a.low)} to ${usd(a.high)}` : `+${usd(a.addedMonthly)}`);
  function addHtml(a, r) {
    const rival = r.additions.find((x) => x.id === r.withAdditions.against[a.id]);
    const why = r.withAdditions.ids.includes(a.id) ? 'In the total with additions' : !(a.addedMonthly > 0) ? '' : rival ? `Not in the total: not counted together with "${rival.label}"` : a.cost ? '' : 'Not in the total: cost not on file';
    return `<article class="ys-card" data-add="${esc(a.id)}"><div class="ys-row"><h4>${esc(a.label)}</h4>${a.addedMonthly > 0 ? `<span class="ys-money">${tagHtml(a.tag)}${dateTag(a)} ${gain(a)}<span class="small muted"> /month</span></span>` : a.addedMonthly === 0 ? '<span class="ys-money is-none">No added income</span>' : `<span class="ys-money is-none">${a.bench ? 'Not in the total' : NO_PRICE}</span>`}</div>
      <p class="small muted">${esc(a.detail)}</p>
      <p class="small" style="margin-top:8px">${costHtml(a)}</p>
      ${a.cost?.note ? `<p class="tiny muted">Cost: ${esc(a.cost.note)}</p>` : ''}${a.allowed === 'check' ? '<p class="small muted">Check with the city first</p>' : ''}${why ? `<p class="small muted">${esc(why)}</p>` : ''}
      ${a.bench ? `<ul class="ys-other">${benchHtml(a, { id: a.id, label: a.benchLabel, bench: a.bench })}</ul>${a.unpriced ? `<p class="small muted">${esc(NO_PRICE)}: ${esc(a.unpriced)}</p>` : ''}` : ''}
      ${sourceHtml(`a-${a.id}`, [...a.sources, ...(a.cost?.sources ?? [])])}</article>`;
  }

  function mapHtml(profile, r) {
    const g = profile.geometry, ring = ringsOf(g?.parcel).flat();
    if (ring.length < 3 || r.facts.condo) return '';
    const fr = closeFrame(ring), W = 600, H = Math.round(W / fr.aspect), pr = frameProject(NAIP_BACKDROP.frame, fr.bbox, W, H);
    const path = (geo) => ringsOf(geo).map((q) => `${q.map((p, i) => `${i ? 'L' : 'M'}${pr.toPx(p[0], p[1]).map((n) => n.toFixed(1)).join(' ')}`).join('')}Z`).join('');
    const area = (id, geo, cls, name, money) => {
      const ring = ringsOf(geo).sort((p, q) => q.length - p.length)[0].map((p) => pr.toPx(p[0], p[1])), [x, y] = labelPoint(ring).map((n) => n.toFixed(1));
      shapes.push(`<path data-map="${esc(id)}" class="ys-area ${cls}" d="${path(geo)}"/>`);
      return `<text x="${x}" y="${y}">${money ? `<tspan x="${x}" dy="-.55em">${esc(name)}</tspan><tspan x="${x}" dy="1.1em">${esc(money)}</tspan>` : esc(name)}</text>`;
    };
    const shapes = [];
    const parts = [], short = { guest_house: 'Guest house', second_home: 'Second home', rooms: 'Rooms', home: 'Home', units: 'Homes', garage: r.spaces.find((s) => s.id === 'garage')?.label.startsWith('Back') ? 'Back building' : 'Garage', driveway: 'Parking', shed: 'Shed' };
    for (const s of r.spaces) {
      if (s.onlyIfAway && r.spaces.some((x) => x.id === 'rooms')) continue;
      for (const w of s.where) { const p = r.best.picks[s.id]; parts.push(area(s.id, w, p ? '' : 'is-off', short[s.id] ?? s.label, p ? monthly(p) : '')); }
    }
    const adu = r.additions.find((a) => a.id === 'adu');
    if (adu?.where) parts.push(area('adu', adu.where, 'is-new', 'Add a home', adu.addedMonthly ? `+${usd(adu.addedMonthly)}` : ''));
    const pad = adu?.where ? null : r.additions.find((a) => a.id === 'parking' && a.where); // one new thing on the map: the two can overlap
    if (pad) parts.push(area('parking', pad.where, 'is-new', 'Add parking', pad.addedMonthly ? gain(pad) : ''));
    const label = `Your lot from above: ${r.spaces.filter((s) => s.where.length).map((s) => s.label.toLowerCase()).join(', ')}`;
    return `<div><div class="ys-map" style="aspect-ratio:${W}/${H}"><div class="ys-photo"></div><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}"><path class="ys-lot" d="${path(g.parcel)}"/>${shapes.join('')}${parts.join('')}</svg></div>
      <p class="small muted ys-photonote" role="status"></p>
      <p class="tiny muted" style="margin-top:4px">${esc(NAIP_BACKDROP.credit)}${adu?.where ? '. Dashed: room for a new home' : pad ? '. Dashed: room for parking' : ''}</p></div>`;
  }

  // The photo is kept across redraws: first the small picture the lookup already has, then the lot map's own photo, copied from the page once
  // it is there. No photo is asked for here, so a visit still makes one request for it.
  let photo = null, photoKey = '';
  const lotMap = document.getElementById('lot-map');
  const over = (el, b, bbox) => { const w = bbox[2] - bbox[0], h = bbox[3] - bbox[1]; Object.assign(el.style, { left: `${((b[0] - bbox[0]) / w) * 100}%`, top: `${((bbox[3] - b[3]) / h) * 100}%`, width: `${((b[2] - b[0]) / w) * 100}%`, height: `${((b[3] - b[1]) / h) * 100}%` }); };
  function copyLotPhoto() {
    const im = lotMap?.querySelector('.lm-img'), bbox = photo?.bbox;
    if (!bbox || photo.querySelector('canvas') || !im?.complete || !im.naturalWidth) return;
    let b; try { b = new URL(im.src).searchParams.get('bbox').split(',').map(Number); } catch { return; }
    if (b.length !== 4 || !b.every(Number.isFinite) || b[0] > bbox[0] || b[1] > bbox[1] || b[2] < bbox[2] || b[3] < bbox[3]) return; // another lot's photo
    const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0);
    over(c, b, bbox); photo.append(c);
  }
  /** The line under the map: the photo is on its way, or did not come. Empty once a picture is there; a late one still takes its place. */
  function photoSays() {
    const line = mount.querySelector('.ys-photonote');
    if (!line || !photo) return;
    const there = photo.querySelector('canvas, img:not([hidden])');
    line.textContent = there ? '' : photo.late || lotMap?.querySelector('.lm-frame')?.dataset.photo === 'none' ? 'Photo not available right now' : 'Loading the photo…';
  }
  lotMap?.addEventListener('load', () => { copyLotPhoto(); photoSays(); }, true);
  lotMap?.addEventListener('error', () => setTimeout(photoSays, 0), true); // after the lot map has noted it
  function placePhoto(profile) {
    const slot = mount.querySelector('.ys-photo'), ring = ringsOf(profile.geometry?.parcel).flat();
    if (!slot || ring.length < 3) return;
    const { bbox } = closeFrame(ring), small = profile.geometry.image, k = String(bbox);
    if (k !== photoKey) {
      photoKey = k; photo = document.createElement('div'); photo.className = 'ys-photo'; photo.bbox = bbox;
      const mine = photo;
      setTimeout(() => { mine.late = true; if (photo === mine) photoSays(); }, PHOTO_LATE_MS);
    }
    slot.replaceWith(photo);
    copyLotPhoto();
    // the small picture comes with a later part of the lookup; not needed once the lot map's own is there
    if (small?.url && small.bbox?.length === 4 && photo.small !== small.url && !photo.querySelector('canvas')) {
      photo.small = small.url;
      const im = new Image(); im.alt = ''; im.referrerPolicy = 'no-referrer'; im.hidden = true; over(im, small.bbox, bbox);
      im.addEventListener('load', () => { im.hidden = false; photoSays(); }); im.addEventListener('error', () => im.remove());
      im.src = small.url; photo.prepend(im);
    }
    photoSays();
  }

  function paint(force = false) {
    const profile = getProfile();
    if (profile) load(profile);
    tell();
    if (!profile || !key) { mount.hidden = true; mount.innerHTML = ''; sig = ''; last = null; return; } // no address, no answer to keep
    const r = buildSpaces({ profile, geometry: profile.geometry ?? null, rents, city, answers, askHome: askHome || isLoading() }); // the map answers only once the record had its say
    const early = r.undecided && isLoading(); // the record that says what this is has not arrived yet
    const lot = wholeLotNote(r.facts.units, r.facts.liveHere && r.facts.multi); // liveHere: the best mix leaves out the home the owner keeps
    const now = JSON.stringify([key, r, early, isPoolPending(), lot, [...open]]);
    if (!force && now === sig && !mount.hidden) return;
    sig = now; last = r;
    const F = r.facts, focus = mount.contains(document.activeElement) ? document.activeElement.id : null;
    if (r.notice) {
      mount.innerHTML = `<section class="card ys" aria-labelledby="ys-title"><h2 id="ys-title">Your spaces</h2>${early ? '<p id="ys-early" class="muted" style="margin-top:8px">Looking up the property record</p>' : `<p id="ys-notice" style="margin-top:8px">${esc(r.notice)}</p><div class="ys-chips">${chip('ys-is-home', 'isHome:true', false, 'It is a home')}${askHome && answers.isHome === null ? chip('ys-not-home', 'isHome:false', false, 'It is not a home') : ''}</div>`}</section>`;
      mount.hidden = false;
      if (focus) document.getElementById('ys-is-home')?.focus({ preventScroll: true });
      return;
    }
    const taken = r.takenAs ? `<p class="small" id="ys-taken">Taken as a house (${esc(r.takenAs.source)}) — <button type="button" class="ys-chip" id="ys-taken-change" data-ys="askHome:1" aria-label="Change: is it a home?">change</button></p>` : '';
    if (F.units > MAX_HOMES) {
      mount.innerHTML = `<section class="card ys" aria-labelledby="ys-title"><h2 id="ys-title">Your spaces</h2>${taken}
        <p class="ys-total" id="ys-total" aria-live="polite">${r.perHome ? `${usd(r.perHome)} <small>a month for one home</small>` : `<small>${waiting() ? 'Looking up rents' : NO_PRICE}</small>`}</p>
        <p class="small muted" id="ys-big">Everyspace covers homes and buildings of up to ${MAX_HOMES} homes. This one has ${F.units}${F.unitsAtLeast ? ' or more' : ''}, so only the rent of one home is shown.${rents?.failed ? ' <button type="button" class="ys-chip" id="ys-retry" data-ys="retry:1">Try again</button>' : ''}</p>
        <ul class="ys-list" id="ys-list">${r.spaces.map((s) => spaceHtml(s, r)).join('')}</ul></section>`;
      mount.hidden = false;
      if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
      return;
    }
    const more = F.condo || F.land ? '' : `<p class="small" style="margin-top:14px" id="ys-also">Something missing or wrong? Tap to change it.</p><div class="ys-chips" role="group" aria-labelledby="ys-also">
      ${[['garage', 'Garage', F.garage], ['driveway', 'Driveway', F.driveway], ['pool', 'Pool', F.pool], ['basement', 'Basement', answers.basement], ['attic', 'Attic', answers.attic]].map(([k, t, on]) => chip(`ys-has-${k}`, `${k}:${!on}`, on, t)).join('')}${F.kindKnown && answers.isHome !== true ? '' : chip('ys-is-home', 'isHome:false', true, 'It is a home')}</div>${F.poolUnchecked && !isPoolPending() ? `<p class="small muted" id="ys-pool-unchecked" style="margin-top:6px">${esc(F.poolNote)}.</p>` : ''}${F.poolAsk ? `<p class="small" id="ys-pool-ask" style="margin-top:6px">${esc(F.poolAsk)}</p><div class="ys-chips" role="group" aria-labelledby="ys-pool-ask">${chip('ys-yes-pool', 'pool:true', false, 'Yes, I have this')}${chip('ys-no-pool', 'pool:false', false, 'I do not')}</div>` : ''}`;
    const W = r.withAdditions, live = r.best.total ? r.best.livesIn ?? [] : [];
    mount.innerHTML = `<section class="card ys" aria-labelledby="ys-title"><div class="ys-top"><div><h2 id="ys-title">Your spaces</h2>${taken}
        <p class="ys-total" id="ys-total" aria-live="polite">${r.best.total ? `${live.length ? `${usd(live[0].total)} to ${usd(live.at(-1).total)}` : usd(r.best.total)} <small>a month</small>` : `<small>${waiting() ? 'Looking up rents' : NO_PRICE}</small>`}</p>
        ${live.length ? `<p class="small" id="ys-lives-in">${esc(livesInText(r))}</p>` : ''}
        ${r.best.total && lot ? `<p class="small" id="ys-whole-lot"><strong>${esc(lot)}.</strong></p>` : ''}
        ${r.best.total ? leftOut(r, 'ys-left-out') : ''}
        <p class="small muted">${r.best.total ? `The best mix you can rent at the same time${r.best.high > r.best.low ? `, ${live.length ? `up to ${usd(r.best.total - r.best.low)} less or ${usd(r.best.high - r.best.total)} more` : `${usd(r.best.low)} to ${usd(r.best.high)}`} (parking rates: ${esc(r.best.rangeFrom)})` : ''}. Before empty months, fees, upkeep and tax.${r.best.unconfirmed ? ' <strong id="ys-unconfirmed">Includes spaces marked assumed or inferred.</strong>' : ''}` : rents?.failed ? 'Rents did not load. <button type="button" class="ys-chip" id="ys-retry" data-ys="retry:1">Try again</button>' : ''}</p></div>
        <div class="ys-seg" role="group" aria-label="Do you live here?"><button type="button" id="ys-live-yes" data-ys="liveHere:true" aria-pressed="${F.liveHere}">I live here</button><button type="button" id="ys-live-no" data-ys="liveHere:false" aria-pressed="${!F.liveHere}">I don't</button></div></div>
      <div class="ys-cols">${mapHtml(profile, r)}<div><ul class="ys-list" id="ys-list">${r.spaces.map((s) => spaceHtml(s, r)).join('')}</ul>${more}</div></div>
      ${F.aduPending !== null ? `<p class="small" id="ys-adu-pending" style="margin-top:10px">ADU permit issued, not recorded as finished${F.aduPending ? ` (${esc(F.aduPending)})` : ''}. Not in the total.</p>` : ''}
      ${F.permitsFailed ? '<p class="small muted" id="ys-permits" style="margin-top:10px">Could not check permits. <button type="button" class="ys-chip" id="ys-permits-retry" data-ys="permits:1">Try again</button></p>' : ''}
      ${r.additions.length ? `<div class="ys-add"><h2 id="ys-add-title">Add to earn more</h2>${withHtml(r, waiting())}${W.added > 0 ? leftOut(r, 'ys-with-left-out') : ''}
        <p class="small muted" id="ys-add-note">Each amount is based on published prices for that kind of space, not a promise of what yours will earn. Payback is before empty months, upkeep, tax and loan interest.</p><div class="ys-grid">${r.additions.map((a) => addHtml(a, r)).join('')}</div></div>` : ''}</section>`;
    placePhoto(profile);
    mount.hidden = false;
    if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
  }

  mount.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('[data-ys]');
    if (!b || !last) return;
    const [k, a, c] = b.dataset.ys.split(':');
    if (k === 'retry') rents = null;
    else if (k === 'askHome') askHome = true;
    else if (k === 'permits') { city = null; cityKey = ''; }
    else if (k === 'use') { const use = { ...answers.use }; if (b.getAttribute('aria-pressed') === 'true') delete use[a]; else use[a] = c; answers = { ...answers, use }; }
    else if (k === 'bedrooms' || k === 'bedroomsUsed') answers = { ...answers, [k]: Number(a) };
    else if (k === 'backBuilding') answers = { ...answers, backBuilding: a };
    else answers = { ...answers, [k]: a === 'true' };
    paint(true);
  });
  mount.addEventListener('toggle', (ev) => { const id = ev.target.dataset?.ysSrc; if (id) { if (ev.target.open) open.add(id); else open.delete(id); } }, true);
  const hot = (ev, on) => { const id = ev.target.closest?.('[data-space],[data-add]'); if (id) mount.querySelectorAll(`.ys-area[data-map="${id.dataset.space ?? id.dataset.add}"]`).forEach((p) => p.classList.toggle('is-hot', on)); };
  mount.addEventListener('pointerover', (ev) => hot(ev, true)); mount.addEventListener('pointerout', (ev) => hot(ev, false));
  // the picked spaces and the answers behind them, for the Host Console link; '' while there is nothing to draft
  // rentFacts: HUD's answer for the ZIP and the bedroom count the owner set, for the area rent beside a lease (core/lease-prices.js)
  const rentFacts = () => { const p = getProfile(); if (!p) return null; load(p); return key ? { rents: rents?.ok ? rents : null, bedrooms: answers.bedrooms } : null; };
  return { update: () => paint(), rentFacts, picks: () => (last ? encodePicks(last, answers, getProfile()) : '') };
}
