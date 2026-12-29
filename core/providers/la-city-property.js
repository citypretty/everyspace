// @ts-check
// What the City of Los Angeles building permits (CC BY 4.0) say about one lot: a permitted ADU, and a garage. Issued 2020 on: the table's own
// ADU column says it. Before that, two older tables read for an ADU only, by the permit's text (the fields the pool search reads there): asked
// newest first, and only while no finished ADU permit is found. Only asked for a parcel inside the city.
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
const dayOf = (/** @type {any} */ r) => (/^\d{4}-\d{2}-\d{2}/.test(String(r?.issue_date ?? '')) ? String(r.issue_date).slice(0, 10) : '');
/** May the ADU be gone after this permit? A demolition, an ADU taken out or made a garage again, a new main building. In doubt, yes. @param {any} r */
const mayRemove = (r) => {
  const t = wordsOf(r.work_desc);
  return r.permit_type === 'Bldg-Demolition' || /\bDEMO/.test(t) || (new RegExp(ADU).test(t) && /REMOV|REVERT|(TO|INTO) (\S+ )*GARAGE/.test(t) && !saysAdu(t))
    || (r.permit_type === 'Bldg-New' && !/ADU|ACCESSORY|GARAGE|CARPORT|SHED|PATIO|POOL/.test(t));
};
/** The ADU permit of the older tables' rows, a finished one first, unless a later permit may have undone it (the same day it only clears the ground). @param {any[]} rows every row read so far, newer tables included */
function olderAdu(rows) {
  const gone = rows.filter(mayRemove).map((r) => dayOf(r) || '9999').sort().pop() ?? '';
  const adus = rows.filter((r) => r.table && ['Bldg-New', 'Bldg-Alter/Repair', 'Bldg-Addition'].includes(r.permit_type) && dayOf(r) >= gone && saysAdu(r.work_desc)).sort((a, b) => (dayOf(a) < dayOf(b) ? 1 : -1));
  return adus.find((r) => DONE.test(String(r.status_desc ?? ''))) ?? adus[0] ?? null;
}

/** `permitsFailed`: the permits could not be read, which is not the same as none. @param {{apn?:string|null}} p @param {any} deps */
export async function laCityFacts(p, deps) {
  const apn = String(p.apn ?? '').replace(/-/g, '');
  const b = /^\d{10}$/.test(apn) ? await callJson(`${PERMITS_URL}?` + qs({ $select: 'permit_nbr,issue_date,status_desc,adu_changed,square_footage,work_desc,permit_type', $where: `apn='${apn}'`, $limit: String(NEW_LIMIT) }), deps) : { ok: false };
  let failed = !b.ok || !Array.isArray(/** @type {any} */ (b).json);
  const rows = (b.ok && Array.isArray(/** @type {any} */ (b).json) ? /** @type {any[]} */ (/** @type {any} */ (b).json) : []).filter((r) => !DEAD.test(String(r.status_desc ?? '')));
  const done = (/** @type {any} */ r) => DONE.test(String(r.status_desc ?? '')), text = (/** @type {any} */ r) => String(r.work_desc ?? '');
  const adus = rows.filter((r) => Number(r.adu_changed) > 0), newest = adus.find(done) ?? adus[0] ?? null;
  const older = failed || (newest && done(newest)) ? null : await fromOlder(apn, rows, /** @type {any} */ (b).json.length >= NEW_LIMIT, deps);
  if (older?.failed) failed = true;
  const adu = older?.adu && (done(older.adu) || !newest) ? older.adu : newest;
  const garage = rows.find((r) => /garage/i.test(text(r)) && !/demol|remov|conver|\badu\b|accessory dwelling/i.test(text(r)) && done(r)) ?? null;
  const base = (/** @type {any} */ r) => ({ permit: r.permit_nbr, date: String(r.issue_date ?? '').slice(0, 10), source: 'City of Los Angeles building permits (CC BY 4.0)', url: `https://data.lacity.org/d/${r.table ?? 'pi9x-tg5x'}` });
  return {
    aduPermit: adu ? { ...base(adu), built: done(adu), sqft: Number(adu.square_footage) > 0 ? Math.round(Number(adu.square_footage)) : null, fromGarage: /garage/i.test(text(adu)) && /conver/i.test(text(adu)) && !/garage to remain/i.test(text(adu)), garageStays: /garage to remain/i.test(text(adu)) } : null,
    garagePermit: garage ? base(garage) : null,
    ...(failed ? { permitsFailed: true } : {}),
  };
}

/**
 * The two older tables, newest first, until a finished ADU permit is found. One that does not answer, or a newer list that was cut off, leaves
 * the question open (`failed`): a removal could be in it. @param {string} apn @param {any[]} newer @param {boolean} cut @param {any} deps
 */
async function fromOlder(apn, newer, cut, deps) {
  const rows = [...newer];
  for (const id of OLDER_TABLES) {
    const r = cut ? { ok: false } : await callJson(`https://data.lacity.org/resource/${id}.json?` + qs({ $select: 'permit_nbr,issue_date,status_desc,permit_type,permit_sub_type,work_desc',
      $where: `apn='${apn}' AND (permit_type in('Bldg-Demolition','Bldg-New') OR upper(work_desc) like '%ADU%' OR upper(work_desc) like '%ACCESSORY%DWELLING%' OR upper(work_desc) like '%DEMO%')`, $limit: String(OLDER_LIMIT) }), deps);
    const got = r.ok ? /** @type {any} */ (r).json : null;
    if (!Array.isArray(got) || got.length >= OLDER_LIMIT) return { adu: null, failed: true };
    rows.push(...got.filter((x) => !DEAD.test(String(x.status_desc ?? ''))).map((x) => ({ ...x, table: id })));
    const adu = olderAdu(rows);
    if (adu && DONE.test(String(adu.status_desc ?? ''))) return { adu, failed: false };
  }
  return { adu: olderAdu(rows), failed: false };
}
