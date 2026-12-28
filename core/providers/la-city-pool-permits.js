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
/** Any type of permit whose text may name a pool (`namesPool` below decides). */
const NAMED = ['%POOL%', '%S/P%', '%S /P%', '%S/ P%', '%S / P%', '%SWMG%', '%SWIM%'].map((x) => `upper(work_desc) like '${x}'`).join(' OR ');

const DONE = /cofo (issued|corrected)|finaled/i, DEAD = /expired|revoke|refund|cancel|withdrawn|not ready|no progress/i;
const dateOf = (/** @type {any} */ r) => (/^\d{4}-\d{2}-\d{2}/.test(String(r?.issue_date ?? '')) ? String(r.issue_date).slice(0, 10) : '');

// ---- finding a pool: a closed rule. Every word of the description must be one the rule knows, and together they must be one sentence: a pool
// is the thing built or remodelled, then perhaps its spa, its cover, its place, its plan, and nothing else. A word it does not know, or a known
// one out of place, leaves the pool unknown. Add a word only when real descriptions use it and it cannot change what is said about the pool.
/** Words that say nothing about whether there is a pool, wherever they stand: numbers (all read as "0"), sizes, kinds. */
const ASIDE = new Set('0 X FT FEET SQ SF DEEP MAX DIA DIAMETER IRREGULAR IRREG IRR SHAPE SHAPED ATTACHED PRIVATE RESIDENTIAL GUNITE CONCRETE INGROUND INFINITY A THE EPLAN'.split(' '));
const DRAWN = '(?:(?:ENGINEER|ENGINEERING|ENGINEERED|ENGR|ENG)(?: DESIGN| PLANS| PLAN| DETAILS| DETAIL)?|DETAILS|DETAIL)';
const PLAN = `PER (?:(?:CITY OF )?(?:LOS ANGELES|LA) (?:CITY )?|CITY )?(?:APPROVED )?(?:(?:STANDARD )?(?:PLANS|PLAN|PLN)|${DRAWN})(?: (?:AND |AND PER |WITH |PER )?${DRAWN})*`;
const SPA = '(?:SPA|JACUZZI)';
const SENTENCE = new RegExp('^(?:(?:PROPOSED NEW|PROPOSED|NEW|(?:CONSTRUCT|BUILD|INSTALL|CONSTRUCTION OF)(?: NEW)?)'
  + `(?: ${SPA} AND(?: NEW)?)?(?: SWIMMING)? POOL(?:(?: AND| WITH)? NEW ${SPA}|(?: AND| WITH) ${SPA})?|(?:REMODEL|REPLASTER)(?: OF)?(?: EXISTING)?(?: SWIMMING)? POOL(?:(?: AND| WITH)(?: NEW)? ${SPA})?)`
  + `(?: (?:AND|WITH) (?:AUTOMATIC |AUTO )?POOL COVER)?(?: ON PILES)?(?: (?:AT|IN) REAR)?(?: (?:OF|FOR) (?:SFD|(?:SINGLE FAMILY )?DWELLING))?(?: ${PLAN})?(?: NOISE CONTROL INSPECTION(?: IS)? REQUIRED)?$`);
/** Every word the rule knows; any other makes it "not a pool". */
export const POOL_WORDS = Object.freeze([...new Set([...ASIDE, ...(SENTENCE.source.match(/[A-Z]+/g) ?? [])])]);

/** The words of a description: upper case, no punctuation, "(N)" NEW, "(E)" EXISTING, "/" and "&" AND, "STD" STANDARD. @param {any} raw */
const wordsOf = (raw) => String(raw ?? '').toUpperCase().replace(/\s+/g, ' ')
  .replace(/\(N\)/g, ' NEW ').replace(/\(E\)/g, ' EXISTING ').replace(/\bW ?\/ ?O(UT)?\b/g, ' WITHOUT ').replace(/\bW ?\//g, ' WITH ').replace(/\bSTD\b/g, 'STANDARD')
  .replace(/\bPLAN NO\.? ?#? ?(?=\d)/g, 'PLAN ').replace(/\bIN[ -]GROUND\b/g, 'INGROUND').replace(/\bL\. ?A\./g, 'LA').replace(/[ .(]\d+ OF \d+[ .)]*$/, '').replace(/ENGINEER['\u2019]?S\b/g, 'ENGINEER')
  .replace(/(\d)['"\u2018\u2019\u201d ]*X ?(?=\d)/g, '$1 X ').replace(/#( ?\d+)(BE|A)\b/g, '$1').replace(/(\d) ?\/ ?(?=\d)/g, '$1 ')
  .replace(/[/&+]/g, ' AND ').replace(/[^A-Z0-9]+/g, ' ').replace(/\b\d+\b/g, '0').trim().split(' ');
/** Does the description say, and say nothing but, that a pool is built or remodelled? @param {any} text */
export function saysPool(text) {
  const words = wordsOf(text);
  return words.every((w) => POOL_WORDS.includes(w)) && SENTENCE.test(words.filter((w) => !ASIDE.has(w)).join(' '));
}
/** A finished permit to build or remodel a pool at a house. @param {any} r */
const showsPool = (r) => r?.permit_type === 'Swimming-Pool/Spa' && r.permit_sub_type === '1 or 2 Family Dwelling' && DONE.test(String(r.status_desc ?? '')) && Boolean(dateOf(r)) && saysPool(r.work_desc);

// ---- cancelling a pool: broad on purpose. A pool wrongly left unknown is only a question to the owner.
/** The permit is about a pool, or its type or text names one ("POOL", "S/P", "SWMG", "SWIMMING"). @param {any} r */
const namesPool = (r) => /pool|\bs\s*\/\s*p\b|swmg|swim/i.test(`${r?.permit_type ?? ''} ${r?.work_desc ?? ''}`);
const OUTBUILDING = /garage|carport|\bshed\b|patio|gazebo|trellis|pergola|cabana|accessory|\badu\b/i;
const MORE_THAN_THAT = /\bs\.?\s?f\.?\s?[drh]\b|dwelling|residen|house|home|duplex|triplex|famil|apartment|\bunits?\b|building|bldg|structure|stor(y|ies)|clear|entire|\ball\b|\blot\b|\bsite\b|\bmain\b/i;
/** Clearly nothing but a garage, a shed, a guest house or the like. @param {string} t */
const onlyOutbuilding = (t) => OUTBUILDING.test(t) && !MORE_THAN_THAT.test(t.replace(/accessory\s+(dwelling|living)(\s+units?)?|accessory\s+(structure|building|bldg)/gi, ' '));

/** A live permit after which the pool may be gone: any that names a pool and does not itself show one, a demolition, a new building. In doubt, it counts. @param {any} r */
function mayRemovePool(r) {
  if (DEAD.test(String(r?.status_desc ?? '')) || showsPool(r)) return false;
  return namesPool(r) || (['Bldg-Demolition', 'Bldg-New'].includes(r?.permit_type) && !onlyOutbuilding(String(r?.work_desc ?? '')));
}
const cancelDay = (/** @type {any} */ r) => dateOf(r) || '9999';

/** The newest pool permit that no later (or same-day) permit may have undone, or null. @param {any[]} rows */
export function poolPermitOf(rows) {
  const gone = rows.filter(mayRemovePool).map(cancelDay).sort().pop() ?? '';
  return rows.filter((r) => showsPool(r) && dateOf(r) > gone).sort((a, b) => (dateOf(a) < dateOf(b) ? 1 : -1))[0] ?? null;
}
/** When no permit shows a pool, what the permits do say: later work on a pool, a later demolition or new building, only a dead permit that names a
 *  pool, or (undefined) nothing about one. @param {any[]} rows @returns {'pool-work'|'building'|'named'|undefined} */
function saidOf(rows) {
  const off = rows.filter(mayRemovePool);
  return off.some(namesPool) ? 'pool-work' : off.length ? 'building' : rows.some(namesPool) ? 'named' : undefined;
}

/**
 * @param {{apn?:any}} p the parcel number @param {any} deps {fetch, now, timeoutMs}
 * @returns {Promise<{ok:true, pool:any, said?:string}|{ok:false, reason:string, code:string, said?:string}>} `pool`: a sourced `true`, or null when no permit shows one (`said`: see saidOf).
 *   A table that does not answer ends the search unanswered: a removal could be in it.
 */
export async function poolFromPermits(p, deps) {
  const apn = String(p?.apn ?? '').replace(/[-\s]/g, '');
  if (!/^\d{10}$/.test(apn)) return fail('invalid parcel number (must be 10 digits)', 'bad_query');
  /** @type {any[]} */ const rows = [];
  for (const id of POOL_PERMIT_TABLES) {
    const r = await callJson(`${urlOf(id)}?` + qs({ $select: 'permit_nbr,issue_date,status_desc,permit_type,permit_sub_type,work_desc',
      $where: `apn='${apn}' AND (permit_type in('Swimming-Pool/Spa','Bldg-Demolition','Bldg-New') OR ${NAMED})`, $limit: String(LIMIT) }), deps);
    const bad = !r.ok ? fail(r.reason, r.code) : !Array.isArray(r.json) || r.json.length >= LIMIT ? fail('malformed or cut-off response', 'malformed_json') : null;
    if (bad) return { ...bad, said: saidOf(rows) }; // what a newer table already said still holds
    rows.push(...r.json);
    const hit = poolPermitOf(rows);
    if (hit) {
      return { ok: true, pool: sourced(true, { tag: 'estimated', source: `${SOURCE}, issued ${dateOf(hit).slice(0, 4)}`, sourceUrl: `https://data.lacity.org/d/${id}`, license: 'CC BY 4.0', retrievedAt: isoNow(deps?.now), confidence: 0.8,
        method: `finished swimming-pool permit ${String(hit.permit_nbr ?? '')} on this parcel`.replace('  ', ' '), note: 'From the city permit records (LADBS); change it if the pool is gone.' }) };
    }
  }
  const said = saidOf(rows);
  return { ok: true, pool: null, ...(said ? { said } : {}) };
}
