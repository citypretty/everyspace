// @ts-check
// What the City of Los Angeles building permits (CC BY 4.0) say about one lot: a permitted ADU, and a garage. Issued 2020 on: the table's own
// ADU column says it. The two older tables have no such column and no size; what their text says is only a label (`aduOlder`), never a home to
// price. Description text never changes a price: only a later finished permit that lowers the City's own ADU count undoes an ADU permit (`aduGone`);
// one whose text suggests the ADU was taken out or changed is a note beside it (`maybeGone`).
// Only asked for a parcel inside the city.
import { callJson, qs } from './util.js';
import { POOL_PERMIT_TABLES } from './la-city-pool-permits.js';

export const PERMITS_URL = 'https://data.lacity.org/resource/pi9x-tg5x.json';
const OLDER_TABLES = POOL_PERMIT_TABLES.slice(1), OLDER_LIMIT = 200, NEW_LIMIT = 50;
const DEAD = /expired|revoke|refund|cancel|withdrawn/i, DONE = /cofo (issued|corrected)|finaled/i;

// ---- an ADU named in a description: the ADU must be the thing built, or what a garage becomes. Anything else says nothing, never "no ADU".
const ADU = '(?:ADU|ACCESSORY DWELLING(?: UNIT)?)', SIZE = '(?:(?:0|A|THE|NEW|EXISTING|DETACHED|ATTACHED|STORY|CAR|SQ|SF|FT|X) )*';
const BUILT = new RegExp(`^(?:PROPOSED )?(?:(?:NEW|CONSTRUCT|BUILD) ${SIZE}|(?:CONVERT|CONVERSION OF) ${SIZE}GARAGE (?:TO|INTO) ${SIZE})${ADU}(?=$| (?:AT|IN|ON|ABOVE|OVER|PER|WITH|AND|REAR|0)(?: |$))`);
const NOT_BUILT = /DEMO|REMOV|SEPARATE|REVERT|VOID|CANCEL|\bNOT?\b/;
const wordsOf = (/** @type {any} */ t) => String(t ?? '').toUpperCase().replace(/\(N\)/g, ' NEW ').replace(/\(E\)/g, ' EXISTING ').replace(/\bW ?\//g, ' WITH ').replace(/[^A-Z0-9]+/g, ' ').replace(/\b\d+\b/g, '0').trim();
/** Does a description say an ADU is built, or made from a garage? @param {any} text */
export const saysAdu = (text) => { const t = wordsOf(text); return BUILT.test(t) && !NOT_BUILT.test(t); };

// ---- for a note and a label only, never a price. A description that suggests the ADU was taken away: the ADU itself made into something else (not work inside it, and not a change into another ADU), or
// the ADU, the main house or every structure named as the thing demolished or removed (not a part of it, and not an ADU that is said to stay)
const FILL = '(?: (?:AND|GARAGE|UNIT|AT|IN|OF|REAR|YARD|LOT|BACK|CONVERTED|0|SQ|SF|FT|STORY))*';
const TURNED_TEXT = new RegExp(`^(?:PROPOSED )?(?:CONVERT|CONVERSION OF|REVERT|CHANGE(?: OF)? USE(?: OF| FROM)?|CHANGE) ${SIZE}${ADU}${FILL} (?:TO|INTO) (?!(?:0|BE|COMPLY|CODE|CURRENT|MEET|MATCH|REMAIN)\\b)(?!.*\\bJ?${ADU}\\b)`);
const KIND = '(?:(?:0|A|THE|EX|EXIST|EXISTING|DETACHED|ATTACHED|STORY|STORIES|CAR|SQ|SF|FT|X|ONE|TWO|WOOD|FRAME|FRAMED|UNPERMITTED|ILLEGAL|ENTIRE|WHOLE|MAIN|FRONT) )*';
const HOUSE = '(?:SFD|SFR|(?:SINGLE FAMILY )?(?:DWELLING|RESIDENCE|HOUSE|HOME)|DUPLEX)', ALL = 'ALL (?:0 |EXISTING |THE )*(?:STRUCTURES|BUILDINGS|BLDGS)';
const REMOVED_TEXT = new RegExp(`(?<!\\b(?:INTERIOR|PARTIAL|SELECTIVE|SOFT) )\\b(?:DEMO(?:LISH|LITION)?(?: OF)?|REMOVE|REMOVAL OF|ELIMINATE|ABANDON) (?:${KIND}(?:GARAGE|CARPORT|SHED|POOL|PATIO|PORCH|DECK|${HOUSE}) (?:AND|WITH) )*`
  + `(?:${KIND}(?:REAR )?${ADU}|${KIND}${HOUSE}|${ALL})(?=$| (?:AND|WITH|AT|IN|ON|PER|REAR(?= (?:OF|YARD)|$)|TO|FOR|0)(?: |$))(?!.* (?:ROOF|ROOFING|STUCCO|SIDING|WALLS?|WINDOWS?|PORCH)\\b)`);
const STAYS = new RegExp(`${ADU} (?:IS |SHALL )?(?:TO )?REMAIN|\\b(?:KEEP|RETAIN|EXCEPT(?: FOR)?) ${SIZE}${ADU}`);
/** Does a description suggest the ADU was made into something else or taken out, or the house or the whole lot demolished? @param {any} text */
export const suggestsAduGone = (text) => {
  const t = wordsOf(String(text ?? '').replace(/[,;&+]/g, ' and ')).replace(/\bAND(?: AND)+\b/g, 'AND');
  return !/\bNOT?\b|VOID|CANCEL|SEPARATE|NON ?STRUCTURAL/.test(t) && !STAYS.test(t) && (REMOVED_TEXT.test(t) || TURNED_TEXT.test(t));
};

const dayOf = (/** @type {any} */ r) => (/^\d{4}-\d{2}-\d{2}/.test(String(r?.issue_date ?? '')) ? String(r.issue_date).slice(0, 10) : '');
const isDone = (/** @type {any} */ r) => DONE.test(String(r.status_desc ?? ''));
const newestFirst = (/** @type {any} */ a, /** @type {any} */ b) => (dayOf(a) < dayOf(b) ? 1 : -1);
const makesAdu = (/** @type {any} */ r) => (r.table ? ['Bldg-New', 'Bldg-Alter/Repair', 'Bldg-Addition'].includes(r.permit_type) && saysAdu(r.work_desc) : Number(r.adu_changed) > 0);
/** The newest finished permit issued after this ADU's that passes a test. @param {any} adu @param {any[]} rows @param {(r:any)=>boolean} test */
const laterDone = (adu, rows, test) => (dayOf(adu) ? rows.filter((r) => r !== adu && isDone(r) && dayOf(r) > dayOf(adu) && test(r)).sort(newestFirst)[0] ?? null : null);
/** The permit that undid this ADU's: by the City's own ADU count, never by its text. @param {any} adu @param {any[]} rows */
const undoneBy = (adu, rows) => laterDone(adu, rows, (r) => Number(r.adu_changed) < 0);
/** For a finished ADU permit, the date of a later one whose text suggests the ADU was taken out or changed, unless a finished ADU permit of that day or later stands. @param {any} adu @param {any[]} rows */
const doubt = (adu, rows) => {
  const by = isDone(adu) ? laterDone(adu, rows, (r) => suggestsAduGone(r.work_desc) && !rows.some((n) => makesAdu(n) && isDone(n) && dayOf(n) >= dayOf(r))) : null;
  return by ? { maybeGone: dayOf(by) } : {};
};
/** The newest finished ADU permit that such a later permit undid, and the dates of both. @param {any[]} rows */
function undone(rows) {
  const adu = rows.filter((r) => makesAdu(r) && isDone(r)).sort(newestFirst)[0], by = adu ? undoneBy(adu, rows) : null;
  return by ? { date: dayOf(adu), by: dayOf(by) } : null;
}
/** Could the ADU be gone after this permit, finished or not? Then an older permit is not used as a label. In doubt, yes. @param {any} r */
const mayRemove = (r) => {
  const t = wordsOf(r.work_desc);
  return suggestsAduGone(r.work_desc) || r.permit_type === 'Bldg-Demolition' || /\bDEMO/.test(t) || (new RegExp(ADU).test(t) && /REMOV|REVERT|(TO|INTO) (\S+ )*GARAGE/.test(t) && !saysAdu(t))
    || (r.permit_type === 'Bldg-New' && !/ADU|ACCESSORY|GARAGE|CARPORT|SHED|PATIO|POOL/.test(t));
};
/**
 * The ADU permit of the older tables' rows, a finished one first, unless a later permit undid it or may have (the same day it only clears the
 * ground). A finished one that a later finished permit's text casts doubt on keeps its label, with the note. @param {any[]} rows every row read so far, newer tables included
 */
function olderAdu(rows) {
  const stands = (/** @type {any} */ a) => !undoneBy(a, rows) && !rows.some((r) => mayRemove(r) && (dayOf(r) || '9999') > dayOf(a) && !(isDone(a) && isDone(r) && suggestsAduGone(r.work_desc)));
  const adus = rows.filter((r) => r.table && makesAdu(r) && stands(r)).sort(newestFirst);
  return adus.find(isDone) ?? adus[0] ?? null;
}
const base = (/** @type {any} */ r) => ({ permit: r.permit_nbr, date: String(r.issue_date ?? '').slice(0, 10), source: 'City of Los Angeles building permits (CC BY 4.0)', url: `https://data.lacity.org/d/${r.table ?? 'pi9x-tg5x'}` });

/**
 * `aduPermit`: issued 2020 on. `aduOlder`: issued before that, a label only. `aduGone`: a finished ADU permit that a later one undid.
 * `maybeGone` on either: the date of a later permit whose text suggests the ADU was taken out or changed.
 * `permitsFailed`: the permits could not be read, which is not the same as none. @param {{apn?:string|null}} p @param {any} deps
 */
export async function laCityFacts(p, deps) {
  const apn = String(p.apn ?? '').replace(/-/g, '');
  const b = /^\d{10}$/.test(apn) ? await callJson(`${PERMITS_URL}?` + qs({ $select: 'permit_nbr,issue_date,status_desc,adu_changed,square_footage,work_desc,permit_type', $where: `apn='${apn}'`, $limit: String(NEW_LIMIT) }), deps) : { ok: false };
  const got = b.ok && Array.isArray(/** @type {any} */ (b).json) ? /** @type {any[]} */ (/** @type {any} */ (b).json) : null;
  const rows = (got ?? []).filter((r) => !DEAD.test(String(r.status_desc ?? ''))), text = (/** @type {any} */ r) => String(r.work_desc ?? '');
  const adus = rows.filter((r) => makesAdu(r) && !undoneBy(r, rows)), adu = adus.find(isDone) ?? adus[0] ?? null;
  const garage = rows.find((r) => /garage/i.test(text(r)) && !/demol|remov|conver|\badu\b|accessory dwelling/i.test(text(r)) && isDone(r)) ?? null;
  const gone = adu ? null : undone(rows);
  return {
    aduPermit: adu ? { ...base(adu), built: isDone(adu), sqft: Number(adu.square_footage) > 0 ? Math.round(Number(adu.square_footage)) : null, fromGarage: /garage/i.test(text(adu)) && /conver/i.test(text(adu)) && !/garage to remain/i.test(text(adu)), garageStays: /garage to remain/i.test(text(adu)), ...doubt(adu, rows) } : null,
    garagePermit: garage ? base(garage) : null,
    ...(gone ? { aduGone: gone } : !got || got.length >= NEW_LIMIT || (adu && isDone(adu)) ? {} : await fromOlder(apn, rows, deps)), // a list that was cut off could hide a removal
    ...(got ? {} : { permitsFailed: true }),
  };
}

/**
 * The two older tables, newest first, until they say something about an ADU. One that does not answer could hold a removal: then nothing is said.
 * @param {string} apn @param {any[]} newer @param {any} deps @returns {Promise<{aduOlder?:any, aduGone?:any}>}
 */
async function fromOlder(apn, newer, deps) {
  const rows = [...newer];
  for (const id of OLDER_TABLES) {
    const r = await callJson(`https://data.lacity.org/resource/${id}.json?` + qs({ $select: 'permit_nbr,issue_date,status_desc,permit_type,permit_sub_type,work_desc',
      $where: `apn='${apn}' AND (permit_type in('Bldg-Demolition','Bldg-New') OR upper(work_desc) like '%ADU%' OR upper(work_desc) like '%ACCESSORY%DWELLING%' OR upper(work_desc) like '%DEMO%' OR upper(work_desc) like '%REMOV%')`, $limit: String(OLDER_LIMIT) }), deps);
    const got = r.ok ? /** @type {any} */ (r).json : null;
    if (!Array.isArray(got) || got.length >= OLDER_LIMIT) return {};
    rows.push(...got.filter((x) => !DEAD.test(String(x.status_desc ?? ''))).map((x) => ({ ...x, table: id })));
    const adu = olderAdu(rows), gone = adu ? null : undone(rows);
    if (adu && isDone(adu)) return { aduOlder: { ...base(adu), built: true, ...doubt(adu, rows) } };
    if (gone) return { aduGone: gone };
  }
  const adu = olderAdu(rows);
  return adu ? { aduOlder: { ...base(adu), built: false } } : {};
}
