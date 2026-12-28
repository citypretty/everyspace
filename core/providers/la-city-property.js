// @ts-check
// What the City of Los Angeles building permits since 2020 (CC BY 4.0) say about one lot: a permitted ADU, and a garage.
// Only asked for a parcel inside the city.
import { callJson, qs } from './util.js';

export const PERMITS_URL = 'https://data.lacity.org/resource/pi9x-tg5x.json';
const DEAD = /expired|revoke|refund|cancel|withdrawn/i, DONE = /cofo (issued|corrected)|finaled/i;

/** `permitsFailed`: the permits could not be read, which is not the same as none. @param {{apn?:string|null}} p @param {any} deps */
export async function laCityFacts(p, deps) {
  const apn = String(p.apn ?? '').replace(/-/g, '');
  const b = /^\d{10}$/.test(apn) ? await callJson(`${PERMITS_URL}?` + qs({ $select: 'permit_nbr,issue_date,status_desc,adu_changed,square_footage,work_desc', $where: `apn='${apn}'`, $limit: '50' }), deps) : { ok: false };
  const failed = !b.ok || !Array.isArray(/** @type {any} */ (b).json);
  const rows = (b.ok && Array.isArray(/** @type {any} */ (b).json) ? /** @type {any[]} */ (/** @type {any} */ (b).json) : []).filter((r) => !DEAD.test(String(r.status_desc ?? '')));
  const done = (/** @type {any} */ r) => DONE.test(String(r.status_desc ?? '')), text = (/** @type {any} */ r) => String(r.work_desc ?? '');
  const adus = rows.filter((r) => Number(r.adu_changed) > 0), adu = adus.find(done) ?? adus[0] ?? null;
  const garage = rows.find((r) => /garage/i.test(text(r)) && !/demol|remov|conver|\badu\b|accessory dwelling/i.test(text(r)) && done(r)) ?? null;
  const base = (/** @type {any} */ r) => ({ permit: r.permit_nbr, date: String(r.issue_date ?? '').slice(0, 10), source: 'City of Los Angeles building permits (CC BY 4.0)', url: 'https://data.lacity.org/d/pi9x-tg5x' });
  return {
    aduPermit: adu ? { ...base(adu), built: done(adu), sqft: Number(adu.square_footage) > 0 ? Math.round(Number(adu.square_footage)) : null, fromGarage: /garage/i.test(text(adu)) && /conver/i.test(text(adu)) && !/garage to remain/i.test(text(adu)), garageStays: /garage to remain/i.test(text(adu)) } : null,
    garagePermit: garage ? base(garage) : null,
    ...(failed ? { permitsFailed: true } : {}),
  };
}
