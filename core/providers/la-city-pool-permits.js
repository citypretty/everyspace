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
const dateOf = (/** @type {any} */ r) => (/^\d{4}-\d{2}-\d{2}/.test(String(r?.issue_date ?? '')) ? String(r.issue_date).slice(0, 10) : '');

// ---- finding a pool: the description must open by naming a pool as the thing built or worked on, in one of the forms below. Any other
// wording (a contractor's name, a plan's name, a pool mentioned in passing) matches none of them and stays unknown.
/** One plain form of the many spellings: upper case, sizes dropped, "(N)" NEW, "(E)" EXISTING, "/" and "&" AND, other marks a full stop. @param {string} raw */
const plain = (raw) => raw.toUpperCase().replace(/^(\s*EPLAN\b[\s.:]*)+(1\.)?/, '')
  .replace(/\(N\)/g, ' NEW ').replace(/\(E\)|\bEXIST(ING|G)?\b\.?|\bEX\b\.?/g, ' EXISTING ').replace(/\bW\/(?!O)/g, ' WITH ')
  .replace(/\bSWIMM?ING[\s-]*(?=POOL)/g, '').replace(/\bIN-?\s?GROUND\b/g, ' ').replace(/\bRE-(?=[A-Z])/g, 'RE').replace(/([A-Z])-(?=[A-Z])/g, '$1 ')
  .replace(/#?\d[\d.,'"\u2019\u201d-]*/g, ' ').replace(/['"\u2019\u201d#]/g, ' ')
  .replace(/\b(X|FT|FEET|SQ|SF|DIA|DIAM|DIAMETER|DEEP|MAX|DEPTH|IRR|IRREG|IRREGULAR(?:LY)?|SHAPED?|ATTACHED|A|AN|THE)\b\.?(?!\w)/g, ' ')
  .replace(/\(\s*[.,;:]*\s*\)/g, ' ').replace(/[&/+]/g, ' AND ').replace(/[^A-Z,\s]+/g, ' . ').replace(/\s+/g, ' ').replace(/^[ .,]+|[ .,]+$/g, '');
const KIND = '(?:(?:NEW|PROPOSED?|GUNITE|CONCRETE|FIBERGLASS|RESIDENTIAL|PRIVATE|LAP|INFINITY) )*';
const PLAN = 'PER (?:LA|L|CITY|ST[A-Z]*|ENG[A-Z]*|PLN|PLANS?|DETAILS?)\\b';
const PLACE = '(?:ON PILES|IN REAR|IN BACK|AT REAR|FOR SFD|FOR SINGLE FAMILY)\\b';
/** What may follow the pool: the end, a mark, its plan, its parts. "POOL COVER", "POOL HOUSE", "POOL EQUIPMENT", "POOL PLAN" are other things. */
const SPA = `${KIND}(?:SPA|JACUZZI|HOT TUB)(?= ?(?:$|[.,]|${PLAN}|${PLACE}|WITH\\b|WITHIN\\b|INSIDE\\b|AND ${KIND}(?:BAJA|WATER|AUTOMATIC|POOL COVER)\\b))`;
const PARTS = `$|[.,]|${PLAN}|WITH\\b|AND ${SPA}|AND ${KIND}(?:BAJA|WATER|AUTOMATIC|POOL COVER)\\b`;
const WORK = '(?:ADD|NEW|RELOCATE|RELOCATION|REPLACE|REPLASTER|RETILE|RESURFACE|CHANGE|REDUCE|RAISE|REPAIR|INSTALL)\\b';
const VERB = '(?:REPLASTER(?:ING)?|REMODEL(?:ING)?|REPAIR|RENOVAT(?:E|ION)|RESURFAC(?:E|ING)|REFINISH|RETILE|ALTERATION|ALTER|ENLARGE|MODIFY)';
const SAYS_POOL = [
  // "new pool and spa", "construct pool"
  `^(?=CONSTRUCT|BUILD|INSTALL|ADD|NEW|PROPOSE)(?:(?:CONSTRUCT|CONSTRUCTION OF|BUILD|INSTALL|ADD) )?${KIND}(?:SPA AND ${KIND})?POOL(?= ?(?:${PARTS}|${PLACE}|CONSTRUCTION\\b))`,
  // "14 x 30 swimming pool per standard plan", "pool and spa": with no verb, nothing but the pool, its spa, its plan. "POOL: NEW SPA" is a heading
  `^${KIND}POOL(?: AND ${KIND}(?:SPA|JACUZZI))?(?= ?(?:$|${PLAN}|${PLACE}|WITH\\b))`,
  // "replaster (existing) pool", "remodel of existing pool and spa"; "pool remodel"
  `^${VERB}(?: AND ${VERB})?(?: (?:OF|TO))? (?:EXISTING )?(?:SPA AND )?POOL(?= ?(?:${PARTS}|${PLACE}|AND ${WORK}|TO (?:ADD|REDUCE|REVISE|INCLUDE)\\b))`,
  `^(?:EXISTING )?POOL (?:AND SPA )?(?:REMODEL|REPLASTER|RESURFACING|RENOVATION|REPAIR)\\b`,
  // "add spa to (existing) pool", "add baja shelf within existing pool"
  `^(?:ADD |INSTALL |CONSTRUCT )?${KIND}(?:SPA|JACUZZI|BAJA (?:SHELF|BENCH|STEPS?)) (?:TO|WITHIN|IN|INSIDE(?: OF)?) EXISTING POOL(?= ?(?:${PARTS}|AND ${WORK}))`,
].map((x) => new RegExp(x));
/** A second lock on top of the forms: said anywhere in the description, the pool may be somewhere else, later, movable, or not there. */
const DOUBT = /\b(NO|NOT|NON|WITHOUT|NEVER|OMIT\w*|LIEU|INSTEAD|FUTURE|LATER|PHASE|PORTABLE|TEMPORARY|INFLATABLE|ABOVE[\s-]*GROUND|NEIGHBOU?R\w*|ADJOINING|PONDS?|KOI|WADING|REFLECTING|FOUNTAIN|SPA ONLY|SUPP\w*|VOID|CANCEL\w*)\b|\bW\/O\b|N['\u2019]T\b|\b(SEPARATE|OTHER|ANOTHER|DIFFERENT) (PERMIT|APPLICATION)/;
const HARMLESS = /\bNO\.?\s*#?\s*\d+|\bNO STRUCTURAL (CHANGES?|WORK)\b/g;

/** Does the description say, in so many words, that a pool is built or worked on? @param {any} text */
export function saysPool(text) {
  const raw = String(text ?? '').toUpperCase(), t = plain(raw);
  return !DOUBT.test(raw.replace(HARMLESS, ' ')) && !TAKEN_AWAY.test(raw) && SAYS_POOL.some((x) => x.test(t));
}
/** A finished permit to build or remodel a pool at a house. @param {any} r */
const showsPool = (r) => r?.permit_type === 'Swimming-Pool/Spa' && r.permit_sub_type === '1 or 2 Family Dwelling' && DONE.test(String(r.status_desc ?? '')) && Boolean(dateOf(r)) && saysPool(r.work_desc);

// ---- cancelling a pool: broad on purpose. A pool wrongly left unknown is only a question to the owner.
const TAKEN_AWAY = /FILL(ED|ING|S)?\b|\bDEMO|\bREMOV|\bCONVER[TS]|\bDE-?COMMISSION|\bCAP(S|PED|PING)?\b|\bABANDON|\bELIMINAT|\bDELET|\bDISMANTL|\bDESTROY|\bBUR(Y|IED)\b|\bCLOS(E|ED|URE)\b|\bREPLAC\w*\s+(THE\s+)?(\(E\)\s*|EXIST\w*\s+)?(SWIMMING\s+)?POOL\s+(WITH|BY)\b|\b(IN)?TO\s+(AN?\s+)?(NEW\s+)?(\(N\)\s*)?(SPA|JACUZZI|POND|PATIO|DECK|PLANTER|GARDEN|YARD|LAWN)\b/i;
const OUTBUILDING = /garage|carport|\bshed\b|patio|gazebo|trellis|pergola|cabana|accessory|\badu\b/i;
const MORE_THAN_THAT = /\bs\.?\s?f\.?\s?[drh]\b|dwelling|residen|house|home|duplex|triplex|famil|apartment|\bunits?\b|building|bldg|structure|stor(y|ies)|clear|entire|\ball\b|\blot\b|\bsite\b|\bmain\b/i;
/** Clearly nothing but a garage, a shed, a guest house or the like. @param {string} t */
const onlyOutbuilding = (t) => OUTBUILDING.test(t) && !MORE_THAN_THAT.test(t.replace(/accessory\s+(dwelling|living)(\s+units?)?|accessory\s+(structure|building|bldg)/gi, ' '));

/** A live permit after which the pool may be gone. In doubt, it counts. @param {any} r */
function mayRemovePool(r) {
  const t = String(r?.work_desc ?? '');
  if (DEAD.test(String(r?.status_desc ?? ''))) return false;
  if (/pool/i.test(t) && TAKEN_AWAY.test(t)) return true;
  return ['Bldg-Demolition', 'Bldg-New'].includes(r?.permit_type) && !onlyOutbuilding(t);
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
      $where: `apn='${apn}' AND (permit_type in('Swimming-Pool/Spa','Bldg-Demolition','Bldg-New') OR upper(work_desc) like '%POOL%')`, $limit: String(LIMIT) }), deps);
    if (!r.ok) return fail(r.reason, r.code);
    if (!Array.isArray(r.json) || r.json.length >= LIMIT) return fail('malformed or cut-off response', 'malformed_json');
    rows.push(...r.json);
    const hit = poolPermitOf(rows);
    if (hit) {
      return { ok: true, pool: sourced(true, { tag: 'estimated', source: `${SOURCE}, issued ${dateOf(hit).slice(0, 4)}`, sourceUrl: `https://data.lacity.org/d/${id}`, license: 'CC BY 4.0', retrievedAt: isoNow(deps?.now), confidence: 0.8,
        method: `finished swimming-pool permit ${String(hit.permit_nbr ?? '')} on this parcel`.replace('  ', ' '), note: 'From the city permit records (LADBS); change it if the pool is gone.' }) };
    }
  }
  return { ok: true, pool: null };
}
