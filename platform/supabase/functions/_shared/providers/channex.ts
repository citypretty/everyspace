import { localDayToUtc, utcToLocalDay } from '../ical.ts';
import type { NormalizedReservation } from './adapter.ts';

const STAGING_API = 'https://staging.channex.io/api/v1/';
const PAGE_LIMIT = 25;
const INVENTORY_DAY_LIMIT = 31;
const DAY_MS = 86_400_000;
const MAX_BYTES = 3_000_000;
const TIMEOUT_MS = 15_000;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const CHANNEL_NAMES = new Map([
  ['airbnb', 'airbnb'], ['booking.com', 'booking_com'], ['bookingcom', 'booking_com'],
  ['expedia', 'expedia'], ['vrbo', 'vrbo'], ['homeaway', 'vrbo'],
]);

type RevisionStatus = 'new' | 'modified' | 'cancelled';
type Rejection = 'revision_shape' | 'revision_duplicate' | 'channel_mismatch' | 'room_unmapped' | 'dates_invalid';
type PilotMapping = { propertyId: string; roomTypeId: string; spaceId: string; channel: string; timeZone: string };
type MappedRevision = { revisionId: string; change: RevisionStatus; spaceId: string; channel: string; reservation: NormalizedReservation };

export class ChannexPilotError extends Error {
  readonly code: 'configuration' | 'http' | 'timeout' | 'network' | 'payload' | 'scope';
  readonly status?: number;
  readonly retryAfterSeconds?: number;

  constructor(code: ChannexPilotError['code'], message: string, status?: number, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ChannexPilotError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const id = (value: unknown): string | undefined => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : undefined;
const channelFor = (value: unknown): string | undefined => typeof value === 'string' ? CHANNEL_NAMES.get(value.trim().toLowerCase()) : undefined;
const statusFor = (value: unknown): RevisionStatus | undefined => value === 'new' || value === 'modified' || value === 'cancelled' ? value : undefined;
function validTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; }
  catch { return false; }
}

function dateAtUtcMidnight(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return undefined;
  const utc = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(utc) && new Date(utc).toISOString().slice(0, 10) === value ? utc : undefined;
}

/** Reuse the calendar's local midnight convention while rejecting rollover and skipped dates. */
function midnight(value: unknown, timeZone: string): string | undefined {
  if (typeof value !== 'string' || dateAtUtcMidnight(value) === undefined) return undefined;
  const iso = localDayToUtc(value, timeZone);
  return utcToLocalDay(iso, timeZone) === value ? iso : undefined;
}

function mapRevision(entry: unknown, mapping: PilotMapping, seen: Set<string>): MappedRevision | Rejection {
  const row = object(entry);
  const a = object(row?.attributes);
  const revisionId = id(row?.id);
  const bookingId = id(a?.booking_id);
  const propertyId = id(a?.property_id);
  const change = statusFor(a?.status);
  if (row?.type !== 'booking_revision' || !a || !revisionId || id(a.id) !== revisionId || !bookingId || !change || !propertyId) return 'revision_shape';
  if (propertyId !== mapping.propertyId) throw new ChannexPilotError('scope', 'Channex returned a revision outside the configured property.');
  if (seen.has(revisionId)) return 'revision_duplicate';
  seen.add(revisionId);
  if (channelFor(a.ota_name) !== mapping.channel) return 'channel_mismatch';
  const room = Array.isArray(a.rooms) && a.rooms.length === 1 ? object(a.rooms[0]) : undefined;
  if (!room || id(room.room_type_id) !== mapping.roomTypeId) return 'room_unmapped';
  if (room.is_cancelled === true && change !== 'cancelled') return 'revision_shape';

  const start = midnight(room.checkin_date, mapping.timeZone);
  const end = midnight(room.checkout_date, mapping.timeZone);
  if (!start || !end || end <= start) return 'dates_invalid';
  return { revisionId, change, spaceId: mapping.spaceId, channel: mapping.channel, reservation: {
    external_uid: `channex:${bookingId}`, starts_at: start, ends_at: end, all_day: true, kind: 'booking',
    status: change === 'cancelled' ? 'cancelled' : 'confirmed',
  } };
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.body || Number(response.headers.get('content-length')) > MAX_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw new ChannexPilotError('payload', 'Channex returned an empty or oversized response.');
  }
  let bytes = 0;
  const bounded = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BYTES) throw new ChannexPilotError('payload', 'Channex returned an oversized response.');
      controller.enqueue(chunk);
    },
  }));
  try { return await new Response(bounded).json(); }
  catch (error) {
    if (error instanceof ChannexPilotError) throw error;
    throw new ChannexPilotError('payload', 'Channex returned unreadable JSON.');
  }
}

async function readStaging(path: string, filters: Record<string, string>, apiKey: string, doFetch: typeof fetch) {
  const url = new URL(path, STAGING_API);
  url.search = new URLSearchParams(filters).toString();
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await doFetch(url, { method: 'GET', redirect: 'error', cache: 'no-store', signal,
      headers: { accept: 'application/json', 'user-api-key': apiKey.trim() } });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const wait = response.headers.get('retry-after');
      const retryAfter = wait && /^\d+$/.test(wait) && Number.isSafeInteger(Number(wait)) ? Number(wait) : undefined;
      throw new ChannexPilotError('http', `Channex staging returned HTTP ${response.status}.`, response.status, retryAfter);
    }
    return await readJson(response);
  } catch (error) {
    if (signal.aborted) throw new ChannexPilotError('timeout', 'The Channex staging request timed out.');
    if (error instanceof ChannexPilotError) throw error;
    throw new ChannexPilotError('network', 'Could not reach the Channex staging feed.');
  }
}

/** Read a single property-scoped staging page for the one-unit pilot. Keep the response in memory. */
export async function readChannexPilot(mapping: PilotMapping, apiKey: string, doFetch: typeof fetch = fetch) {
  const { channel, timeZone } = mapping;
  const propertyId = id(mapping.propertyId), roomTypeId = id(mapping.roomTypeId), spaceId = id(mapping.spaceId);
  if (!propertyId || !roomTypeId || !spaceId || ![...CHANNEL_NAMES.values()].includes(channel) || !timeZone || !apiKey.trim()) {
    throw new ChannexPilotError('configuration', 'Set a staging API key, property, room type, Everyspace space, supported channel and time zone.');
  }
  if (!validTimeZone(timeZone)) throw new ChannexPilotError('configuration', 'Use an IANA property time zone, such as America/Los_Angeles.');

  const body = await readStaging('booking_revisions/feed', {
    'filter[property_id]': propertyId, 'order[inserted_at]': 'asc', 'pagination[page]': '1', 'pagination[limit]': String(PAGE_LIMIT),
  }, apiKey, doFetch);

  const page = object(body);
  if (!Array.isArray(page?.data) || page.data.length > PAGE_LIMIT) {
    throw new ChannexPilotError('payload', 'Channex returned an unexpected booking revision page.');
  }
  const total = object(page.meta)?.total;
  const more = typeof total === 'number' && Number.isSafeInteger(total) && total >= page.data.length ? total > page.data.length : null;
  const revisions: MappedRevision[] = [];
  const rejected: Partial<Record<Rejection, number>> = {};
  const seen = new Set<string>();
  const normalizedMapping = { propertyId, roomTypeId, spaceId, channel, timeZone };
  for (const entry of page.data) {
    const result = mapRevision(entry, normalizedMapping, seen);
    if (typeof result === 'string') rejected[result] = (rejected[result] ?? 0) + 1;
    else revisions.push(result);
  }
  return { scanned: page.data.length, more, revisions, rejected };
}

const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const bool = (v: unknown) => typeof v === 'boolean';
const nonNegative = (v: unknown) => integer(v) && v >= 0;
const positive = (v: unknown) => integer(v) && v > 0;
const currencyCode = (v: unknown) => typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? v : null;
const textValue = (v: unknown) => typeof v === 'string' && v.trim() ? v : null;

const dailyFields = {
  availability: nonNegative,
  availability_offset: integer,
  closed_to_arrival: bool,
  closed_to_departure: bool,
  max_availability: (v: unknown) => v === null || nonNegative(v),
  max_sell: (v: unknown) => v === null || nonNegative(v),
  max_stay: nonNegative,
  min_stay_arrival: positive,
  min_stay_through: positive,
  rate: (v: unknown) => typeof v === 'string' && /^\d+(\.\d+)?$/.test(v),
  stop_sell: bool,
  stop_sell_manual: bool,
};

function resource(body: unknown, type: string, expectedId: string) {
  const row = object(object(body)?.data);
  const attributes = object(row?.attributes);
  if (!row || row.type !== type || !attributes) throw new ChannexPilotError('payload', `Channex returned unexpected ${type} data.`);
  if (id(row.id) !== expectedId) throw new ChannexPilotError('scope', `Channex returned a different ${type} than requested.`);
  return { attributes, relationships: object(row.relationships) };
}

function belongsTo(relationships: Record<string, unknown> | undefined, type: string, expectedId: string) {
  const relation = object(object(relationships?.[type])?.data);
  return relation?.type === type && id(relation.id) === expectedId;
}

type InventoryMapping = { propertyId: string; roomTypeId: string; ratePlanId: string; from: string; through: string };

/** Read the mapped Channex inventory, with one row per requested local date and explicit field coverage. */
export async function readChannexInventory(mapping: InventoryMapping, apiKey: string, doFetch: typeof fetch = fetch) {
  const propertyId = id(mapping.propertyId), roomTypeId = id(mapping.roomTypeId), ratePlanId = id(mapping.ratePlanId);
  const first = dateAtUtcMidnight(mapping.from), last = dateAtUtcMidnight(mapping.through);
  if (!propertyId || !roomTypeId || !ratePlanId || !apiKey.trim() || first === undefined || last === undefined
    || last < first || (last - first) / DAY_MS >= INVENTORY_DAY_LIMIT) {
    throw new ChannexPilotError('configuration', 'Set a staging key, property, room type, rate plan and an inclusive date range of up to 31 days.');
  }

  const property = resource(await readStaging(`properties/${propertyId}`, {}, apiKey, doFetch), 'property', propertyId);
  const room = resource(await readStaging(`room_types/${roomTypeId}`, {}, apiKey, doFetch), 'room_type', roomTypeId);
  if (!belongsTo(room.relationships, 'property', propertyId)) throw new ChannexPilotError('scope', 'The room type is outside the configured property.');
  const rate = resource(await readStaging(`rate_plans/${ratePlanId}`, {}, apiKey, doFetch), 'rate_plan', ratePlanId);
  if (!belongsTo(rate.relationships, 'property', propertyId) || !belongsTo(rate.relationships, 'room_type', roomTypeId)) {
    throw new ChannexPilotError('scope', 'The rate plan is outside the configured property or room type.');
  }

  const filters = { 'filter[property_id]': propertyId, 'filter[date][gte]': mapping.from, 'filter[date][lte]': mapping.through };
  const fields = Object.entries(dailyFields);
  const availability = object(object(await readStaging('availability', filters, apiKey, doFetch))?.data);
  const restrictions = object(object(await readStaging('restrictions', {
    ...filters, 'filter[restrictions]': fields.map(([field]) => field).join(','),
  }, apiKey, doFetch))?.data);
  if (!availability || !restrictions) throw new ChannexPilotError('payload', 'Channex returned unexpected availability or rates data.');
  const units = object(availability[roomTypeId]);
  const values = object(restrictions[ratePlanId]);
  const missing: Record<string, number> = { unitsAvailable: 0, ...Object.fromEntries(fields.map(([field]) => [field, 0])) };
  const dates = [];
  for (let at = first; at <= last; at += DAY_MS) {
    const date = new Date(at).toISOString().slice(0, 10);
    const unitsAvailable = units?.[date];
    if (!integer(unitsAvailable)) missing.unitsAvailable++;
    const day = object(values?.[date]);
    const observed: Record<string, unknown> = {};
    for (const [field, valid] of fields) {
      const value = day?.[field];
      if (valid(value)) observed[field] = value;
      else missing[field]++;
    }
    dates.push({ date, unitsAvailable: integer(unitsAvailable) ? unitsAvailable : null, rateAndRestrictions: observed });
  }

  const metadata = {
    propertyTitle: textValue(property.attributes.title), propertyTimeZone: validTimeZone(property.attributes.timezone) ? property.attributes.timezone : null,
    roomTitle: textValue(room.attributes.title), roomCount: positive(room.attributes.count_of_rooms) ? room.attributes.count_of_rooms : null,
    ratePlanTitle: textValue(rate.attributes.title), currency: currencyCode(rate.attributes.currency),
  };
  const missingMetadata = Object.entries(metadata).filter(([, value]) => value === null).map(([field]) => field);
  return { source: 'channex_staging', metadata, dates, missing, missingMetadata };
}

function expectedInventory(file: unknown, mapping: InventoryMapping) {
  const bad = () => new ChannexPilotError('configuration', 'Expected inventory must identify the mapped property, room, rate plan, currency and every requested date with at least one valid value per day.');
  const json = object(file);
  const fields = ['propertyId', 'roomTypeId', 'ratePlanId', 'currency', 'dates'];
  const currency = currencyCode(json?.currency);
  if (!json || Object.keys(json).some((key) => !fields.includes(key)) || !currency || !Array.isArray(json.dates)) throw bad();

  for (const key of ['propertyId', 'roomTypeId', 'ratePlanId'] as const) {
    if (!id(json[key]) || id(json[key]) !== id(mapping[key])) throw bad();
  }
  const first = dateAtUtcMidnight(mapping.from), last = dateAtUtcMidnight(mapping.through);
  if (first === undefined || last === undefined || last < first || (last - first) / DAY_MS >= INVENTORY_DAY_LIMIT ||
    json.dates.length !== (last - first) / DAY_MS + 1) throw bad();

  const byDate = new Map<string, Record<string, unknown>>();
  for (const entry of json.dates) {
    const row = object(entry);
    const date = row?.date;
    const time = dateAtUtcMidnight(date);
    if (!row || typeof date !== 'string' || time === undefined || time < first || time > last || byDate.has(date) ||
      Object.keys(row).some((key) => !['date', 'unitsAvailable', 'rateAndRestrictions'].includes(key))) throw bad();
    const values = Object.hasOwn(row, 'rateAndRestrictions') ? object(row.rateAndRestrictions) : {};
    if (!values || Object.entries(values).some(([key, value]) => !Object.hasOwn(dailyFields, key) || !dailyFields[key as keyof typeof dailyFields](value))) throw bad();
    const checked = { ...values };
    if (Object.hasOwn(row, 'unitsAvailable')) {
      if (!integer(row.unitsAvailable)) throw bad();
      checked.unitsAvailable = row.unitsAvailable;
    }
    if (!Object.keys(checked).length) throw bad();
    byDate.set(date, checked);
  }
  return { currency, byDate };
}

/** Compare the operator's expected values to Channex readback without sending or updating them. */
export async function reconcileChannexInventory(mapping: InventoryMapping, apiKey: string, expectedFile: unknown, doFetch: typeof fetch = fetch) {
  const expected = expectedInventory(expectedFile, mapping);
  const inventory = await readChannexInventory(mapping, apiKey, doFetch);
  const differences: { date: string; field: string; state: 'missing' | 'different'; expected: unknown; observed?: unknown }[] = [];
  const moneyValue = (value: string) => {
    const [whole, fraction = ''] = value.split('.');
    return `${whole.replace(/^0+(?=\d)/, '')}.${fraction.replace(/0+$/, '')}`;
  };
  let compared = 0;
  let ratesSkipped = 0;
  const currencyMatches = inventory.metadata.currency === expected.currency;
  for (const row of inventory.dates) {
    const values = expected.byDate.get(row.date)!;
    for (const [field, wanted] of Object.entries(values)) {
      if (field === 'rate' && !currencyMatches) {
        ratesSkipped++;
        continue;
      }
      compared++;
      const observed = field === 'unitsAvailable' ? row.unitsAvailable ?? undefined : row.rateAndRestrictions[field];
      const equal = field === 'rate' && typeof wanted === 'string' && typeof observed === 'string'
        ? moneyValue(wanted) === moneyValue(observed) : wanted === observed;
      if (!equal) differences.push({ date: row.date, field, state: observed === undefined ? 'missing' : 'different', expected: wanted,
        ...(observed === undefined ? {} : { observed }) });
    }
  }
  return { source: inventory.source, currency: { expected: expected.currency, observed: inventory.metadata.currency },
    passed: currencyMatches && differences.length === 0, compared, ratesSkipped, differences };
}
