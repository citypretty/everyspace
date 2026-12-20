// Synthetic parcel, house and driveway for the two add-property browser tests.
import { measureFromGeometry } from '../../core/measure.js';
import { createProfile, setAttribute } from '../../core/profile.js';
import { sourced } from '../../core/provenance.js';
import { summarizeScanProfile } from '../../estimate/quick-scan.js';
import { RULE_PLACES } from '../../core/legal-income.js';
import { askingInputs, loadAskingLib as loadReal } from '../../core/asking-inputs.js';

// the fictional table: the real aggregates are not in the repository
export const loadAskingLib = () => loadReal('./tests/fixtures/asking-prices-fictional.js', './tests/fixtures/feature-values-fictional.js');
export { summarizeScanProfile };
export const MAP_ADDRESS = '4321 Example Ave, Los Angeles, CA 90099';
export const PHOTO_REQUEST = /^https:\/\/imagery\.nationalmap\.gov\/arcgis\/rest\/services\/USGSNAIPPlus\/ImageServer\/exportImage\?/;
const NOW = '2026-11-29T12:00:00Z';
const point = (x, y) => [-118.3 + x / 92290, 34 + y / 110540];
const rectangle = (x, y, u, v) => ({ type: 'Polygon', coordinates: [[point(x, y), point(u, y), point(u, v), point(x, v), point(x, y)]] });
const areaKeys = ['lot_area_sqft', 'roof_area_sqft', 'front_yard_sqft', 'usable_front_yard_sqft', 'back_yard_sqft', 'usable_yard_sqft', 'yard_area_sqft', 'driveway_area_sqft'];

const geometry = {
  parcel: rectangle(0, 0, 24, 32),
  buildings: [{ polygon: rectangle(7, 9, 18, 20), main: true }],
  driveway: { polygon: rectangle(1, 0, 6, 17) },
  frontEdge: { coordinates: [point(0, -3), point(24, -3)] },
  roof: { yearBuilt: 1954, propertyType: 'single_family', stories: 1, state: 'CA' },
};

/** `rules`: the lookup found the City of Los Angeles (so the verified rules apply); otherwise it found no place of rules. */
// `lib` (from loadAskingLib): the parcel is placed at a neighbourhood centre of the listed-price table, so its stay options are priced
// from listed asking prices (review #10)
export function mapScan(address = MAP_ADDRESS, { rules = false, residence = null, lib = null } = {}) {
  let profile = createProfile();
  const measured = measureFromGeometry({ ...geometry, driveway: geometry.driveway.polygon }, { now: NOW });
  const values = { property_type: 'single_family', bedrooms: 3, living_area_sqft: 1480, year_built: 1954 };
  for (const key of areaKeys) values[key] = measured[key];
  for (const [key, value] of Object.entries(values)) {
    profile = setAttribute(profile, key, sourced(value, { tag: 'measured', source: 'Synthetic fixture', confidence: 1, retrievedAt: NOW }));
  }
  let asking = null;
  if (lib) {
    profile = setAttribute(profile, 'location', sourced({ lat: lib.centres.Hollywood.lat, lng: lib.centres.Hollywood.lng }, { tag: 'measured', source: 'Synthetic fixture', confidence: 1, retrievedAt: NOW }));
    asking = askingInputs(profile, { view: 'house' }, lib).asking;
  }
  if (rules) profile = setAttribute(profile, 'jurisdiction', sourced({ ...RULE_PLACES[0].jurisdiction }, { tag: 'measured', source: 'Synthetic fixture', confidence: 1, retrievedAt: NOW }));
  return { ok: true, needsUnit: null, address, parts: { street: '4321 Example Ave', city: 'Los Angeles', state: 'CA', zip: '90099' }, type: 'house',
    ...summarizeScanProfile({ ...profile, geometry, ...(asking ? { asking } : {}) }, { type: 'house', now: NOW, residence }) };
}

/** A deterministic image response for the exact existing photo route. */
export function mockPhoto(route, { missing = false } = {}) {
  if (missing) return route.fulfill({ contentType: 'image/png', body: 'no photo' });
  const url = new URL(route.request().url());
  const [w, s, e, n] = url.searchParams.get('bbox').split(',').map(Number);
  const px = (x) => (x - w) * 800 / (e - w);
  const py = (y) => (n - y) * 600 / (n - s);
  const tile = (x, y, a, b, fill) => {
    const [l, d] = point(x, y), [r, t] = point(a, b);
    return '<rect x="' + px(l) + '" y="' + py(t) + '" width="' + (px(r) - px(l)) + '" height="' + (py(d) - py(t)) + '" fill="' + fill + '"/>';
  };
  const body = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">' +
    '<rect width="800" height="600" fill="#788963"/>' +
    tile(-24, -10, 50, -2, '#787975') +
    tile(-24, -2, 50, 0, '#b6b5a3') +
    tile(1, 0, 6, 17, '#c5c2ab') +
    tile(7, 9, 18, 20, '#8e7564') +
    tile(6.6, 8.5, 18.5, 9, '#57544a') +
    tile(-14, 6, -4, 22, '#a49075') +
    tile(29, 5, 44, 19, '#a7968a') +
    tile(2, 26, 4, 30, '#576f4a') +
    '</svg>';
  return route.fulfill({ contentType: 'image/svg+xml', body });
}

export const tileValues = (page) => page.locator('[data-ap=fact]').evaluateAll((nodes) =>
  Object.fromEntries(nodes.map((node) => [node.dataset.fact, node.querySelector('.ap-fact-text').textContent])));

export async function dragCorner(page, area, dx, dy, { duringDrag } = {}) {
  const map = page.locator('[data-ap=photo]');
  const edit = map.locator('[data-edit="' + area + '"]').first();
  if (!await edit.isVisible() && await map.getByRole('button', { name: 'Bigger' }).isVisible()) await map.getByRole('button', { name: 'Bigger' }).click();
  await edit.click();
  const handles = map.locator('.lm-h[data-shape="' + area + '"]');
  await handles.first().waitFor();
  const frame = map.locator('.lm-frame');
  await frame.scrollIntoViewIfNeeded();
  // The camera glides when the editor opens. Sample the final handle positions.
  await frame.evaluate((el) => new Promise((resolve) => {
    let previous = '', stable = 0;
    function sample() {
      const view = el.dataset.view;
      stable = view === previous ? stable + 1 : 0;
      previous = view;
      if (stable >= 5) resolve();
      else requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  }));
  const { x, y } = await handles.evaluateAll((nodes) => {
    const top = nodes.reduce((a, b) => +b.dataset.y < +a.dataset.y ? b : a);
    const frame = top.closest('.lm-frame').getBoundingClientRect();
    return { x: frame.left + 1 + Number(top.dataset.x), y: frame.top + 1 + Number(top.dataset.y) };
  });
  await page.keyboard.down('Alt');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
  if (duringDrag) await duringDrag();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
}

/** Wait until the picture has stopped gliding to its view. */
export const viewSettled = (frame) => frame.evaluate((el) => new Promise((resolve) => {
  let previous = '', stable = 0;
  function sample() {
    const view = el.dataset.view + '|' + el.dataset.size;
    stable = view === previous ? stable + 1 : 0;
    previous = view;
    if (stable >= 5) resolve();
    else requestAnimationFrame(sample);
  }
  requestAnimationFrame(sample);
}));

/** Where a longitude and latitude are on the page now, and the ground the picture shows as [west, south, east, north]. */
export const pictureNow = (frame, lng = 0, lat = 0) => frame.evaluate((el, [lng, lat]) => {
  const [cx, cy, sc] = el.dataset.view.split(',').map(Number);
  const [w, h] = el.dataset.size.split('x').map(Number);
  const [ww, hh] = el.dataset.world.split(',').map(Number);
  const b = el.dataset.bbox.split(',').map(Number);
  const r = el.getBoundingClientRect();
  const toLng = (x) => b[0] + x / ww * (b[2] - b[0]), toLat = (y) => b[3] - y / hh * (b[3] - b[1]);
  return {
    x: r.left + 1 + ((lng - b[0]) / (b[2] - b[0]) * ww - cx) * sc + w / 2,
    y: r.top + 1 + ((b[3] - lat) / (b[3] - b[1]) * hh - cy) * sc + h / 2,
    ground: [toLng(cx - w / 2 / sc), toLat(cy + h / 2 / sc), toLng(cx + w / 2 / sc), toLat(cy - h / 2 / sc)],
    view: [cx, cy, sc], zoom: el.dataset.zoom, moved: el.dataset.moved,
  };
}, [lng, lat]);

export async function measuredOnPhoto(page) {
  const m = JSON.parse(await page.locator('[data-ap=photo] .lm-frame').getAttribute('data-model'));
  return measureFromGeometry({
    ...geometry,
    parcel: { type: 'Polygon', coordinates: [[...m.lot, m.lot[0]]] },
    buildings: m.blds.map((b) => ({ polygon: b.geo, main: b.main, kind: b.what })),
    driveway: m.drv,
    yards: m.yards,
  }, { now: NOW });
}
