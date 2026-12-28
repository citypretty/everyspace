// @ts-check
// A pool from the City of Los Angeles building permits (LADBS, CC BY 4.0): a finished swimming-pool permit on the parcel. The city publishes
// the permits in three tables by issue date; they are read newest first, one at a time, and reading stops at the first pool found.
// The answer is only ever "a pool, with its permit's year" or null: no permit never means no pool (the tables start in the late 1990s, and
// many pools are older). Asked only for a home inside the city whose county use code does not already show a pool (estimate/county-path.js).
import { callJson, qs, fail, isoNow, sourced } from './util.js';

/** Newest first: issued 2020 to present, 2010 to 2019, before 2010. */
export const POOL_PERMIT_TABLES = Object.freeze(['pi9x-tg5x', 'dyxf-7hc4', 'e67z-kt2n']);
export const SOURCE = 'City of Los Angeles building permit';
const urlOf = (/** @type {string} */ id) => `https://data.lacity.org/resource/${id}.json`;
const LIMIT = 200;

const DONE = /cofo (issued|corrected)|finaled/i, DEAD = /expired|revoke|refund|cancel|withdrawn|not ready|no progress/i;
/** Ponds and fountains are filed under the same permit type; a supplemental permit describes a change to another one. */
const NOT_A_POOL = /\bponds?\b|\bkoi\b|\bwading\b|\breflecting\b|\bsupp|\bno (swimming )?pool\b/i;
const REMOVAL = /back ?-?fill|\b(in ?)?fill(ed|ing)?\b|demo|remov|abandon|eliminat/i;
const POOL_STAYS = /\bpool\b[^.;]{0,20}\b(to|will|shall) (remain|stay)\b(?! in)/i;
const OLD_POOL = /\(e\)|\bexist|\bex\b|\bshell\b/i, NEW_WORK = /excavat|\bnew\b|\(n\)|\bpropos/i;
const OUTBUILDING = /garage|carport|\bshed\b|patio|accessory|\badu\b/i, HOME = /\bs\.?f\.?[drh]\b|dwelling|residence|house|clear|entire|all (struct|build)/i;

/** The words of a permit without those that name something other than the pool: the city's standard plan, a cover or fence (a spa has them too), a contractor. @param {any} r */
const words = (r) => String(r?.work_desc ?? '').replace(/\bst(andar)?d\.?\s+(swimming\s+)?pool(\/spa)?\s+plan/gi, ' ')
  .replace(/\bpool\s*((\/|&|and)\s*spa\s*)?(cover|fenc|equip|eq\b|enclosure|alarm|barrier|heater|house|deck|bath|service|contractor|safety|security|area|cabana)\w*/gi, ' ');
const saysPool = (/** @type {string} */ t) => /\bpools?\b/i.test(t);
const dateOf = (/** @type {any} */ r) => (/^\d{4}-\d{2}-\d{2}/.test(String(r?.issue_date ?? '')) ? String(r.issue_date).slice(0, 10) : '');

/** A finished permit to build or remodel a pool at a house. @param {any} r */
function showsPool(r) {
  const t = words(r);
  return r?.permit_type === 'Swimming-Pool/Spa' && r.permit_sub_type === '1 or 2 Family Dwelling' && DONE.test(String(r.status_desc ?? '')) && Boolean(dateOf(r))
    && saysPool(t) && !NOT_A_POOL.test(t) && !REMOVAL.test(t);
}

/** A permit that may have taken the pool away: the old pool filled in or removed, or the home demolished. In doubt, it counts. @param {any} r */
function mayRemovePool(r) {
  const t = words(r);
  if (DEAD.test(String(r?.status_desc ?? '')) || POOL_STAYS.test(t)) return false;
  if (r?.permit_type === 'Bldg-Demolition' && (HOME.test(t) || !OUTBUILDING.test(t))) return true;
  return saysPool(t) && REMOVAL.test(t) && (OLD_POOL.test(t) || !NEW_WORK.test(t));
}

/** The newest pool permit that no later (or same-day) permit may have undone, or null. @param {any[]} rows */
export function poolPermitOf(rows) {
  const gone = rows.filter(mayRemovePool).map((r) => dateOf(r) || '9999').sort().pop() ?? '';
  return rows.filter((r) => showsPool(r) && dateOf(r) > gone).sort((a, b) => (dateOf(a) < dateOf(b) ? 1 : -1))[0] ?? null;
}

/**
 * @param {{apn?:any}} p the parcel number @param {any} deps {fetch, now, timeoutMs}
 * @returns {Promise<{ok:true, pool:any}|{ok:false, reason:string, code:string}>} `pool`: a sourced `true`, or null when no permit shows one.
 *   A table that does not answer ends the search unanswered: a removal could be in it.
 */
export async function poolFromPermits(p, deps) {
  const apn = String(p?.apn ?? '').replace(/[-\s]/g, '');
  if (!/^\d{10}$/.test(apn)) return fail('invalid parcel number (must be 10 digits)', 'bad_query');
  /** @type {any[]} */ const rows = [];
  for (const id of POOL_PERMIT_TABLES) {
    const r = await callJson(`${urlOf(id)}?` + qs({ $select: 'permit_nbr,issue_date,status_desc,permit_type,permit_sub_type,work_desc',
      $where: `apn='${apn}' AND (permit_type in('Swimming-Pool/Spa','Bldg-Demolition') OR upper(work_desc) like '%POOL%')`, $limit: String(LIMIT) }), deps);
    if (!r.ok) return fail(r.reason, r.code);
    if (!Array.isArray(r.json) || r.json.length >= LIMIT) return fail('malformed or cut-off response', 'malformed_json');
    rows.push(...r.json);
    const hit = poolPermitOf(rows);
    if (hit) {
      return { ok: true, pool: sourced(true, { tag: 'estimated', source: `${SOURCE}, ${dateOf(hit).slice(0, 4)}`, sourceUrl: `https://data.lacity.org/d/${id}`, license: 'CC BY 4.0', retrievedAt: isoNow(deps?.now), confidence: 0.8,
        method: `finished swimming-pool permit ${String(hit.permit_nbr ?? '')} on this parcel`.replace('  ', ' '), note: 'From the city permit records (LADBS); change it if the pool is gone.' }) };
    }
  }
  return { ok: true, pool: null };
}
