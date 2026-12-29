// Saving a place from the estimate, with the database replaced by a recorder. A place the account already has must be saved exactly as commit
// 6db0d0e saved it (its saveProperty is kept word for word in fixtures/save-property-6db0d0e.txt); only a new place gets draft listings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { isSaved } from '../draft-details.js';
import * as SD from '../space-drafts.js';

const PAGE = readFileSync(new URL('../../host/index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };
const NOW = cut('async function saveProperty(', '// The address field gets the estimator'), LIVE = readFileSync(new URL('./fixtures/save-property-6db0d0e.txt', import.meta.url), 'utf8');
const runnable = (code) => code.replaceAll("import('../core/", "load('../");
const clean = (v, max) => String(v ?? '').trim().slice(0, max), copy = (x) => JSON.parse(JSON.stringify(x));

/** Runs the saves one after another, each as a fresh page over the same database; returns every write and all the host sees. */
async function run(code, seed, saves) {
  const db = { properties: [], spaces: [], channel_listings: [], calendar_feeds: [], calendar_imports: [], ...copy(seed) }, writes = [], seen = [], details = { r1: { headline: 'My own words', price: '900' } };
  let n = 0;
  const from = (t) => ({
    insert(row) { const r = { id: `new${++n}`, ...row }; writes.push(['insert', t, copy(row)]); db[t].push(r); const p = Promise.resolve({ data: r, error: null }); return Object.assign(p, { select: () => ({ single: () => p }) }); },
    upsert(row, o) { writes.push(['upsert', t, copy(row), o]); const keys = o.onConflict.split(','), was = db[t].find((x) => keys.every((k) => x[k] === row[k])); if (was) Object.assign(was, row); else db[t].push({ ...row }); return Promise.resolve({ error: null }); },
    update(row) { const w = ['update', t, copy(row), []]; writes.push(w); const q = { eq(k, v) { w[3].push([k, v]); return q; }, then: (ok) => { for (const x of db[t]) if (w[3].every(([k, v]) => x[k] === v)) Object.assign(x, row); ok({ error: null }); } }; return q; },
  });
  for (const { result, pending = { picks: '{"v":1}' } } of saves) {
    const S = { user: { id: 'host' }, properties: [], spaces: [], listings: [] };
    const loadAll = async () => { S.properties = copy(db.properties); S.spaces = copy(db.spaces); S.listings = copy(db.channel_listings); };
    await loadAll();
    const ctx = vm.createContext({ S, sb: { from }, load: (u) => import(new URL(u, new URL('./', import.meta.url)).href), loadAll, leaving: false, clean, console, ADD: {}, SESSION_ENDED: 'ended', endSession: async () => {}, isAuthError: () => false,
      must: (r) => r.data, zoneForState: () => 'America/Los_Angeles', SPACE_TYPES: { entire_home: 'Whole home', private_room: 'Private room', garage: 'Garage', pool: 'Pool', other: 'Other' }, SITES: { airbnb: 1, vrbo: 1 }, siteName: (x) => x,
      scanIdeas: (r) => r.ideas ?? [], saveIdeas: (id, x) => seen.push(['ideas', id, copy(x)]), saveAbout: (id, x) => seen.push(['about', id, x ?? null]), saveDraft: (id, d) => { details[id] = copy(d); }, readDraft: (id) => details[id] ?? {},
      dlg: () => ({ dataset: {}, open: false }), clearPending() {}, closeDialog() {}, render() {}, $: () => null, callFn: async (f, b) => { seen.push([f, copy(b)]); return {}; }, andList: (x) => x.join(', '), toast: (...a) => seen.push(['toast', ...a]) });
    vm.runInContext(`${runnable(code)};globalThis.go = saveProperty;`, ctx);
    await ctx.go(copy(result), copy(pending)); seen.push(['added', copy(S.justAdded), S.guide.placeId]);
  }
  return copy({ writes, seen, details, db }); // plain copies: the page's own objects belong to another context
}

const place = { address: '200 Example St', city: 'Los Angeles', state: 'CA', zip: '90012' }, about = { scope: 'whole' };
const P = { id: 'p1', title: 'Example', address: '200 Example Street', city: 'Los Angeles', state: 'CA', postal_code: '90012' };
const HOME = { id: 'h1', property_id: 'p1', parent_space_id: null, category: 'entire_home', title: 'Our house', quantity: 1 };
const ROOM = (i) => ({ id: `r${i}`, property_id: 'p1', parent_space_id: null, category: 'private_room', title: `Room ${i}`, quantity: 1 });
const ical = (i) => `https://www.airbnb.com/calendar/ical/${i}.ics?s=x`;
const WANT = { home: ['entire_home', 'Whole home', 1], rooms: ['private_room', 'Spare bedroom', 2], garage: ['garage', 'Back building', 1] };
/** What the panel hands over: with `drafts`, as when the place was added in another tab after these were offered. */
const adds = (ids, { drafts = false, links = [] } = {}) => ({ result: { place, about, scanned: true, ideas: [{ key: 'pool', label: 'Pool' }], links,
  spaces: ids.map((id) => { const [type, title, quantity] = WANT[id]; return { ref: id, type, title, ...(drafts ? { quantity, draft: { space: id, type, title, quantity, price: 300, unit: 'month', mark: null, basis: '', sources: [], sqft: null } } : {}) }; }) } });
const SEQUENCES = {
  'existing rooms, then the whole home and rooms': [{ properties: [P], spaces: [ROOM(1), ROOM(2)] }, (d) => [adds(['rooms', 'home'], { drafts: d })]],
  'existing whole home, then rooms': [{ properties: [P], spaces: [HOME] }, (d) => [adds(['rooms', 'garage'], { drafts: d })]],
  'existing two rooms, one with a calendar link, then another link pasted': [{ properties: [P], spaces: [ROOM(1), ROOM(2)], channel_listings: [{ id: 'l1', space_id: 'r1', channel: 'airbnb', url: 'https://www.airbnb.com/rooms/1' }], calendar_imports: [{ space_id: 'r1', channel: 'airbnb', url: ical(1) }] },
    (d) => [adds(['rooms'], { drafts: d, links: [{ channel: 'airbnb', kind: 'calendar', url: ical(2), spaceRef: 'rooms' }, { channel: 'airbnb', kind: 'listing', url: 'https://www.airbnb.com/rooms/2', spaceRef: 'rooms' }] })]],
  'existing home only, saved again': [{ properties: [P], spaces: [HOME], channel_listings: [{ id: 'l1', space_id: 'h1', channel: 'airbnb', url: null }] }, (d) => [adds(['home'], { drafts: d, links: [{ channel: 'airbnb', kind: 'calendar', url: ical(3), spaceRef: 'home' }] })]],
  'refresh and save again': [{ properties: [P], spaces: [HOME, ROOM(1)] }, (d) => [adds(['home', 'rooms', 'garage'], { drafts: d }), adds(['home', 'rooms', 'garage'], { drafts: d }), adds([], { drafts: d })]],
};
for (const [name, [seed, saves]] of Object.entries(SEQUENCES)) for (const drafts of [false, true]) {
  test(`a place the account has is saved exactly as before: ${name}${drafts ? ' (added elsewhere after the drafts were offered)' : ''}`, async () => {
    const now = await run(NOW, seed, saves(drafts)), live = await run(LIVE, seed, saves(drafts));
    assert.ok(live.writes.length > 0); assert.deepEqual(now.writes, live.writes); assert.deepEqual(now.seen, live.seen); assert.deepEqual(now.details, live.details); assert.deepEqual(now.db, live.db);
    for (const [t, rows] of Object.entries(seed)) assert.deepEqual(now.db[t].slice(0, rows.length), rows, `${t}: what the host had is untouched`);
  });
}

test('a new place gets its drafts: filled in, counted, and a room under the whole home of the same save', async () => {
  const { writes, details, db, seen } = await run(NOW, { properties: [{ ...P, address: '202 Example Street' }], spaces: [HOME] }, [adds(['rooms', 'home', 'garage'], { drafts: true })]);
  const made = db.spaces.slice(1), home = made.find((s) => s.category === 'entire_home');
  assert.deepEqual(made.map((s) => [s.category, s.parent_space_id, s.quantity]), [['entire_home', null, 1], ['private_room', home.id, 2], ['garage', null, 1]]);
  for (const s of made) assert.deepEqual([details[s.id].price, details[s.id].estimate.place], ['300', s.property_id]);
  assert.deepEqual([...new Set(writes.map((w) => w[1]))], ['properties', 'spaces'], 'put on no site');
  assert.ok(seen.some((x) => x[0] === 'toast' && x[1] === 'Property added with 3 spaces.'));
});

test('the second save of a new place is an ordinary one', async () => {
  const first = adds(['home', 'rooms'], { drafts: true }), one = await run(NOW, {}, [first]), two = await run(NOW, {}, [first, first]);
  assert.equal(Object.values(one.details).filter((d) => d.estimate).length, 2); assert.equal(Object.values(two.details).filter((d) => d.estimate).length, 2);
  assert.deepEqual(two.writes.slice(one.writes.length), (await run(LIVE, one.db, [first])).writes.map((w) => JSON.parse(JSON.stringify(w).replace(/"new(\d+)"/g, (_, i) => `"new${Number(i) + 3}"`))));
});

test('nothing is worked out from the picks for a place the account has; the scan stays as it was', async () => {
  const run1 = async (properties) => {
    const asked = [], res = { ok: true, address: '200 Example St, Los Angeles, CA 90012', parts: { street: '200 Example St', city: 'Los Angeles', state: 'CA', zip: '90012' }, profile: { attributes: {} } };
    const ctx = vm.createContext({ S: { properties }, splitAddress: () => ({}), dropPicks() {}, console, Date, URL, load: async (u) => { asked.push(u); return u.includes('space-drafts') ? SD : u.includes('draft-details') ? { isSaved } : { zipRents: async () => ({ ok: false }) }; } });
    vm.runInContext(`${runnable(cut('async function withDrafts(', '/** @param {HTMLElement} root'))};globalThis.go = withDrafts;`, ctx);
    const out = await ctx.go({ picks: '{"v":1,"picks":{"rooms":"lease"},"said":{},"owner":{}}', at: Date.now(), address: 'x' }, 'x', res, null);
    return { same: out === res, asked, out };
  };
  const saved = await run1([P]); assert.equal(saved.same, true); assert.ok(!saved.asked.some((u) => /providers/.test(u)));
  const fresh = await run1([]); assert.equal(fresh.same, false); assert.equal(fresh.out.estimate.drafts.length, 0); assert.ok(fresh.out.estimate.why);
});

test('the same place written another way is the same place; another unit, ZIP or number is not', () => {
  const row = { address: '200 Example St', city: 'Los Angeles', state: 'CA', postal_code: '90012' };
  for (const p of [P, { ...P, address: '200 EXAMPLE ST.', postal_code: '90012-1234' }, { ...P, postal_code: null }, { ...P, city: null }, { address: '200 Example St, Los Angeles, CA 90012' }]) assert.equal(isSaved([p], row), true, JSON.stringify(p));
  for (const p of [{ ...P, address: '200 Example St Unit 4' }, { ...P, postal_code: '90013' }, { ...P, address: '202 Example St' }, { ...P, address: null }]) assert.equal(isSaved([p], row), false, JSON.stringify(p));
  assert.equal(isSaved([P], { ...row, address: null }), false);
});
