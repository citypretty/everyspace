import { localDayToUtc, utcToLocalDay } from '../ical.ts';
import type { NormalizedReservation } from './adapter.ts';

const STAGING_FEED = 'https://staging.channex.io/api/v1/booking_revisions/feed';
const PAGE_LIMIT = 25;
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

/** Reuse the calendar's local midnight convention while rejecting rollover and skipped dates. */
function midnight(value: unknown, timeZone: string): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return undefined;
  const utc = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== value) return undefined;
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
    throw new ChannexPilotError('payload', 'Channex returned unreadable booking revisions.');
  }
}

/** Read a single property-scoped staging page for the one-unit pilot. Keep the response in memory. */
export async function readChannexPilot(mapping: PilotMapping, apiKey: string, doFetch: typeof fetch = fetch) {
  const { channel, timeZone } = mapping;
  const propertyId = id(mapping.propertyId), roomTypeId = id(mapping.roomTypeId), spaceId = id(mapping.spaceId);
  if (!propertyId || !roomTypeId || !spaceId || ![...CHANNEL_NAMES.values()].includes(channel) || !timeZone || !apiKey.trim()) {
    throw new ChannexPilotError('configuration', 'Set a staging API key, property, room type, Everyspace space, supported channel and time zone.');
  }
  try { new Intl.DateTimeFormat('en-US', { timeZone }); }
  catch { throw new ChannexPilotError('configuration', 'Use an IANA property time zone, such as America/Los_Angeles.'); }

  const url = new URL(STAGING_FEED);
  url.searchParams.set('filter[property_id]', propertyId);
  url.searchParams.set('order[inserted_at]', 'asc');
  url.searchParams.set('pagination[page]', '1');
  url.searchParams.set('pagination[limit]', String(PAGE_LIMIT));

  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let body: unknown;
  try {
    const response = await doFetch(url, { method: 'GET', redirect: 'error', cache: 'no-store', signal,
      headers: { accept: 'application/json', 'user-api-key': apiKey.trim() } });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const wait = response.headers.get('retry-after');
      const retryAfter = wait && /^\d+$/.test(wait) && Number.isSafeInteger(Number(wait)) ? Number(wait) : undefined;
      throw new ChannexPilotError('http', `Channex staging returned HTTP ${response.status}.`, response.status, retryAfter);
    }
    body = await readJson(response);
  } catch (error) {
    if (signal.aborted) throw new ChannexPilotError('timeout', 'The Channex staging request timed out.');
    if (error instanceof ChannexPilotError) throw error;
    throw new ChannexPilotError('network', 'Could not reach the Channex staging feed.');
  }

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
