// @ts-check
// The sourced price inputs of the estimator's options, in one place (estimate/app.js and the tests use the same wiring). Pure.
import { sourcedPrice } from './sourced-prices.js';
import { leasePrice } from './lease-prices.js';
import { commercialPrice } from './commercial-prices.js';

/**
 * @param {{profile:any, now:string, view?:string|null, asking?:{short:Record<string,any>, monthly:Record<string,any>}|null, spaces?:any}} p
 *   spaces: what "Your spaces" holds (core/lease-prices.js `leasePrice`), for the area rent beside a lease outside Los Angeles County
 */
export function priceInputs({ profile, now, view = null, asking = null, spaces = null }) {
  return {
    // a 12-month lease has NO sourced price: HUD's Fair Market Rent is a gross area rent (utilities included), shown as a benchmark only
    // until the utility split and this home's own rent are known (review #15)
    priceFor: (/** @type {any} */ o) => (o.stay === 'lease' ? null
      : asking && (o.stay === 'mid' || o.unit === 'night') ? sourcedPrice(o, (o.stay === 'mid' ? asking.monthly : asking.short)[o.categoryKey] ?? null, now)
        : commercialPrice(o, profile, now, { view })),
    benchmarkFor: (/** @type {any} */ o) => (o.stay === 'lease' ? leasePrice(o, profile, now, { view, spaces }) : null),
  };
}
