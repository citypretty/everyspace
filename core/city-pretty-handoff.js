// City Pretty's published geographic handoff v1. See docs/city-pretty-handoff.md.
export const MAX_HANDOFF_BYTES = 8192;

const RELEASE = {
  id: '3df3b3366bdbbfd0aa9d5616',
  manifest_sha256: '9efd0a2b9e02dd1c0a2112ebd80709a00789ec1d2d8539ab7ad247959670b52f',
  captured_at: '2026-12-02T03:00:34+00:00',
};
const BOUNDS = [-118.2495, 34.0523, -118.2385, 34.061];
const ID = /^[a-f0-9]{24}$/;
const PARCEL_ID = /^06037:[0-9]{10}$/;
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && [...value].length <= max;

function hasFields(value, required, optional = []) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
}

// The v1 producer sorts object keys and writes two-space UTF-8 JSON with a final newline.
// This release's coordinates are decimal numbers in the downtown LA extent.
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])]));
}

async function contentId(value) {
  const bytes = new TextEncoder().encode(`${JSON.stringify(ordered(value), null, 2)}\n`);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash, 0, 12), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Check the supported release and the file's content IDs without fetching or storing any data. */
export async function readCityPrettyHandoff(source) {
  if (typeof source !== 'string' || new TextEncoder().encode(source).length > MAX_HANDOFF_BYTES) {
    throw new Error('Choose a City Pretty handoff smaller than 8 KB.');
  }
  let file;
  try { file = JSON.parse(source); } catch { throw new Error('This file is not valid JSON.'); }
  const invalid = () => new Error('This file must be a City Pretty v1 handoff for one confirmed Everyspace parcel.');
  if (!hasFields(file, ['schema_version', 'handoff_id', 'revision', 'origin', 'destination', 'site_id', 'geometry',
    'coordinate_reference', 'parcel_match', 'source_release'], ['intervention_candidate'])) throw invalid();

  const { handoff_id, revision, origin, destination, site_id, geometry, parcel_match, source_release } = file;
  if (file.schema_version !== 1 || !text(handoff_id, 24) || !ID.test(handoff_id) || !text(revision, 24) || !ID.test(revision) ||
    !hasFields(origin, ['product', 'record_id']) || origin.product !== 'city-pretty' || !text(origin.record_id, 200) ||
    !hasFields(destination, ['product', 'purpose']) || destination.product !== 'everyspace' || destination.purpose !== 'parcel-context' ||
    !text(site_id, 200) || (Object.hasOwn(file, 'intervention_candidate') && !text(file.intervention_candidate, 200)) ||
    file.coordinate_reference !== 'OGC:CRS84' || !hasFields(geometry, ['type', 'coordinates']) || geometry.type !== 'Point' ||
    !Array.isArray(geometry.coordinates) || geometry.coordinates.length !== 2 || !geometry.coordinates.every(Number.isFinite) ||
    !hasFields(parcel_match, ['status', 'parcel_ids', 'unidentified_records']) || parcel_match.status !== 'matched' ||
    parcel_match.unidentified_records !== 0 || !Array.isArray(parcel_match.parcel_ids) || parcel_match.parcel_ids.length !== 1 ||
    !text(parcel_match.parcel_ids[0], 16) || !PARCEL_ID.test(parcel_match.parcel_ids[0])) throw invalid();

  if (!hasFields(source_release, Object.keys(RELEASE)) || Object.entries(RELEASE).some(([key, value]) => source_release[key] !== value)) {
    throw new Error('This City Pretty release is not supported by the Everyspace pilot.');
  }

  const [lng, lat] = geometry.coordinates;
  const [west, south, east, north] = BOUNDS;
  if (lng < west || lng > east || lat < south || lat > north) throw invalid();

  if (!globalThis.crypto?.subtle) throw new Error('Open the Everyspace estimator over HTTPS to verify this file.');
  const { revision: _revision, ...payload } = file;
  if (await contentId({ destination, origin, site_id }) !== handoff_id || await contentId(payload) !== revision) {
    throw new Error('The handoff file has changed since it was exported. Export a new copy from City Pretty.');
  }

  return { ain: parcel_match.parcel_ids[0].slice(6), point: { lat, lng }, siteId: site_id, releaseId: source_release.id };
}
