// @ts-check
// Per-source knowledge the registry does not hold: how to ask for a small sample (and for a second place), how to read the
// answer, and what values are believable. Ranges are wide on purpose: they catch wrong units, not unusual buildings.

/** [minLon, minLat, maxLon, maxLat] */
const US = [-180, 17, -64, 72];
const CA = [-124.6, 32.4, -114.0, 42.1];
const LA = [-118.95, 32.75, -117.64, 34.83];
const SF = [-122.6, 37.6, -122.3, 37.9];

const list = (/** @type {any} */ v) => (Array.isArray(v) ? v : null);

/** Response shape readers: a list of flat records, or null when the shape is not the one we know. */
export const READERS = {
  arcgis: (/** @type {any} */ j) => list(j?.features)?.map((f) => f.attributes ?? f.properties ?? {}) ?? null,
  socrata: list,
  cams: (/** @type {any} */ j) => list(j?.candidates)?.map((c) => ({ address: c.address, lat: c.location?.y, lon: c.location?.x })) ?? null,
  census: (/** @type {any} */ j) => list(j?.result?.addressMatches)?.map((m) => ({ address: m.matchedAddress, lat: m.coordinates?.y, lon: m.coordinates?.x })) ?? null,
  fcc: (/** @type {any} */ j) => list(j?.results)?.map((r) => ({ block: r.block_fips, county: r.county_name })) ?? null,
  photon: (/** @type {any} */ j) => list(j?.features)?.map((f) => ({ id: f.properties?.osm_id, lat: f.geometry?.coordinates?.[1], lon: f.geometry?.coordinates?.[0] })) ?? null,
  nominatim: (/** @type {any} */ j) => list(j)?.map((r) => ({ id: r.place_id, lat: r.lat, lon: r.lon })) ?? null,
  overpass: (/** @type {any} */ j) => list(j?.elements)?.map((e) => ({ id: e.id, lat: e.lat, lon: e.lon })) ?? null,
  stacCatalog: (/** @type {any} */ j) => list(j?.links)?.filter((l) => l.rel === 'child').map((l) => ({ href: l.href })) ?? null,
  stacSearch: (/** @type {any} */ j) => list(j?.features)?.map((f) => ({ id: f.id, date: f.properties?.datetime })) ?? null,
  imageServer: (/** @type {any} */ j) => (j?.extent && j?.name ? [{ name: j.name }] : null),
};

const around = (/** @type {number} */ lon, /** @type {number} */ lat, /** @type {number} */ d) =>
  [lon - d, lat - d, lon + d, lat + d].map((n) => n.toFixed(4)).join(',');
/** ArcGIS "everything that touches this box". */
const box = (/** @type {string} */ geometry) => ({ where: '1=1', geometry, geometryType: 'esriGeometryEnvelope', inSR: 4326, spatialRel: 'esriSpatialRelIntersects' });
// geometry is never downloaded: a profile's own sample params are added to these, not put in their place
const arc = (/** @type {any} */ extra) => ({ reader: 'arcgis', fieldList: true, ...extra, sample: { resultRecordCount: 5, returnGeometry: false, ...extra.sample } });
const soda = (/** @type {any} */ extra) => ({ reader: 'socrata', fieldList: true, ...extra });

/**
 * sample: params added to the query_example. places: two param sets for two different places, each with the box its
 * coordinates must fall in. ranges: believable min/max per field. money: the same for dollar amounts.
 * @type {Record<string, any>}
 */
export const PROFILES = {
  'la-county-assessor': arc({
    places: [{ params: box(around(-118.289, 34.061, 0.001)) }, { params: box(around(-118.141, 34.149, 0.001)) }],
    idField: 'AIN', ranges: { SQFTmain1: { min: 0, max: 5e6 }, Units1: { min: 0, max: 5000 }, Bedrooms1: { min: 0, max: 5000 }, YearBuilt1: { min: 1700, max: 2100 } },
    zeroIsMissing: ['YearBuilt1'],
  }),
  'la-cams-address': { reader: 'cams', sample: { outSR: 4326 }, places: [
    { params: { 'Single Line Input': '200 N Spring St, Los Angeles' }, bbox: LA },
    { params: { 'Single Line Input': '1685 Main St, Santa Monica' }, bbox: LA }] },
  'lariac-buildings': arc({
    places: [{ params: box(around(-118.289, 34.061, 0.001)) }, { params: box(around(-118.141, 34.149, 0.001)) }],
    idField: 'BLD_ID', ranges: { HEIGHT: { min: 0, max: 1500 }, AREA: { min: 0, max: 5e7 } },
  }),
  'census-geocoder': { reader: 'census', places: [
    { params: { address: '200 N Spring St, Los Angeles, CA' }, bbox: LA },
    { params: { address: '1 Dr Carlton B Goodlett Pl, San Francisco, CA' }, bbox: SF }] },
  'census-tigerweb-county': arc({ places: [{ params: { geometry: '-118.243,34.054' } }, { params: { geometry: '-122.419,37.775' } }] }),
  'fcc-census-area': { reader: 'fcc', places: [{ params: { lat: 34.0537, lon: -118.2427 } }, { params: { lat: 37.7793, lon: -122.4193 } }] },
  photon: { reader: 'photon', sample: { limit: 3 }, places: [
    { params: { q: '200 spring street los angeles' }, bbox: LA }, { params: { q: 'city hall san francisco' }, bbox: CA }] },
  nominatim: { reader: 'nominatim', places: [
    { params: { q: '200 N Spring St, Los Angeles' }, bbox: LA }, { params: { q: 'City Hall, San Francisco' }, bbox: CA }] },
  overpass: { reader: 'overpass', places: [
    { params: { data: '[out:json];node(34.053,-118.244,34.054,-118.243);out 3;' }, bbox: LA },
    { params: { data: '[out:json];node(37.779,-122.420,37.780,-122.419);out 3;' }, bbox: SF }] },
  'overture-buildings': { reader: 'stacCatalog', date: { from: (/** @type {any} */ j) => j?.latest } },
  'overture-roads': { reader: 'stacCatalog', date: { from: (/** @type {any} */ j) => j?.latest } },
  'naip-planetary': { reader: 'stacSearch', idField: 'id', sample: { limit: 3 }, date: { field: 'date' }, places: [
    { params: { bbox: '-118.244,34.053,-118.243,34.054' } }, { params: { bbox: '-122.420,37.779,-122.419,37.780' } }] },
  'usgs-naipplus': { reader: 'imageServer' },
  'la-county-str': arc({ sample: { resultRecordCount: 25 } }),
  'la-county-solar-permits': arc({
    sample: { resultRecordCount: 25, where: "MODULENAME='PermitManagement' AND APPLY_DATE IS NOT NULL AND APPLY_DATE <= CURRENT_TIMESTAMP", orderByFields: 'APPLY_DATE DESC' },
    date: { field: 'APPLY_DATE' }, idField: 'CASENUMBER',
  }),
  'la-county-parking-lots': arc({
    places: [{ params: box(around(-118.289, 34.061, 0.005)) }, { params: box(around(-118.141, 34.149, 0.005)) }],
    ranges: { Shape__Area: { min: 0, max: 1e8 } },
  }),
  'la-city-solar-permits': soda({
    sample: { $limit: 50, $where: 'issue_date IS NOT NULL', $order: 'issue_date DESC' }, date: { field: 'issue_date' }, idField: 'permit_nbr',
    bbox: LA,
  }),
  'la-city-metered-parking': soda({ sample: { $limit: 50 }, idField: 'spaceid', money: { raterange: { min: 0, max: 100 } } }),
  'la-city-parking-businesses': soda({ sample: { $limit: 50, $where: "naics='812930'" }, idField: 'location_account' }),
  'la-city-parking-lots': arc({
    places: [{ params: box(around(-118.25, 34.05, 0.05)) }, { params: box(around(-118.45, 34.18, 0.08)) }],
    bbox: LA, ranges: { Spaces: { min: 0, max: 20000 } }, textMeansMissing: ['Spaces'],
  }),
  'caltrans-park-and-ride': arc({
    places: [{ params: box('-118.7,33.7,-117.7,34.4') }, { params: box('-122.6,37.2,-121.7,38.1') }],
    bbox: CA, ranges: { F__OF_SPACES: { min: 0, max: 20000 } },
  }),
  // The registry has no URL for this one (131 services): two of them are sampled. See checkSource.
  'county-parcel-registry': { reader: 'arcgis', sampleServices: true, bbox: US },
};
