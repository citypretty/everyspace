// @ts-check
// Prices and building costs used by the "Your spaces" view (core/spaces.js). Every number has a public source; nothing here is a guess.
// A space type with no entry here has no price, and the page says "price not available yet".

/**
 * Published monthly parking rates of city-owned garages and lots, Los Angeles County. Coordinates: US Census geocoder, from the street address.
 * dated: the only date the document gives for the rate, in its own words (adopted, in effect from, proposed); a date of adoption is not the date
 * the rate took effect. limited: set when the rate is not one the general public pays today (never used).
 * unconfirmed: set when the document does not confirm the date the rate took effect (used only when no other rate is in reach).
 */
export const PARKING_SOURCES = Object.freeze({
  la: { publisher: 'City of Los Angeles, Department of Transportation', dated: 'adopted 12 June 2025', url: 'https://docs.lms.lacity.gov/OnlineDocs/2025/25-0600-s41_rpt_dot_7-02-25.pdf' },
  sm: { publisher: 'City of Santa Monica', dated: 'in effect from 12 January 2026', url: 'https://www.santamonica.gov/media/Parking/Parking%20Prices/Approved%20Pricing%20Table%20-%20FINAL%20RATES.pdf' },
  cc: { publisher: 'City of Culver City', dated: 'read 26 December 2026; rate for local businesses', limited: 'local businesses only', url: 'https://www.culvercity.gov/Services/Parking-Streets-Transportation/Lease-Business-Parking' },
  lb: { publisher: 'City of Long Beach', dated: 'memo of 28 August 2026', unconfirmed: true, url: 'https://www.longbeach.gov/globalassets/city-manager/media-library/documents/memos-to-the-mayor-tabbed-file-list-folders/2026/august-28--2026---city-place-parking-garage-rate-change' },
  pas: { publisher: 'City of Pasadena', dated: 'fee schedule proposed June 2026', limited: 'proposed', url: 'https://ww2.cityofpasadena.net/2026%20Agendas/Jun_08_26/AR%2027.pdf' },
});
/** [source, name, address, lat, lng, dollars a month] @type {ReadonlyArray<[string,string,string,number,number,number]>} */
export const PARKING_MONTHLY = Object.freeze(/** @type {any} */ ([
  ["la", "City Lot 601", "14401 Friar St, Van Nuys", 34.18573, -118.4466, 85],
  ["la", "City Lot 609", "14521 Friar St, Van Nuys", 34.18573, -118.44955, 105],
  ["la", "City Lot 610", "14532 Gilmore St, Van Nuys", 34.18759, -118.44991, 70],
  ["la", "City Lot 620", "14607 Sylvan St, Van Nuys", 34.18471, -118.45109, 85],
  ["la", "City Lot 629", "14591 Dickens St, Sherman Oaks", 34.15045, -118.45144, 125],
  ["la", "City Lot 630", "14517 Erwin St, Van Nuys", 34.18369, -118.44946, 105],
  ["la", "City Lot 631", "14402 Gilmore St, Van Nuys", 34.18759, -118.44664, 70],
  ["la", "City Lot 690", "12225 Ventura Blvd, Studio City", 34.1433, -118.39895, 125],
  ["la", "City Lot 752", "6265 Sylmar Ave, Van Nuys", 34.18428, -118.4466, 85],
  ["la", "City Lot 670", "1718 N Cherokee Ave, Los Angeles", 34.10191, -118.33468, 205],
  ["la", "City Lot 702", "1627 Vine St, Los Angeles", 34.10063, -118.32674, 205],
  ["la", "City Lot 742", "1630 Schrader Blvd, Los Angeles", 34.10034, -118.3324, 155],
  ["la", "City Lot 745", "6801 Hollywood Blvd, Los Angeles", 34.1016, -118.33876, 250],
  ["la", "City Lot 691", "682 S Vermont Ave, Los Angeles", 34.05997, -118.29156, 105],
  ["la", "City Lot 732", "218 N Larchmont Blvd, Los Angeles", 34.07491, -118.32347, 155],
  ["la", "City Lot 753", "414 E Temple St, Los Angeles", 34.05084, -118.23785, 130],
  ["la", "City Lot 757", "900 N Broadway, Los Angeles", 34.06405, -118.23737, 155],
  ["la", "City Lot 763", "101 N Judge John Aiso St, Los Angeles", 34.05048, -118.24087, 185],
  ["la", "City Lot 680", "1036 Broxton Ave, Los Angeles", 34.06188, -118.4465, 150],
  ["la", "City Lot 689", "8876 W Pico Blvd, Los Angeles", 34.05502, -118.38535, 100],
  ["la", "City Lot 703", "123 S Robertson Blvd, Los Angeles", 34.07505, -118.38381, 200],
  ["la", "City Lot 645", "1540 Purdue Ave, Los Angeles", 34.04668, -118.45139, 125],
  ["la", "City Lot 653", "1547 Corinth Ave, Los Angeles", 34.04717, -118.45054, 125],
  ["la", "City Lot 625", "3416 W 43rd St, Los Angeles", 34.0059, -118.33264, 65],
  ["la", "City Lot 626", "3328 W 43rd St, Los Angeles", 34.00592, -118.33078, 65],
  ["la", "City Lot 683", "445 W 5th St, San Pedro", 33.7396, -118.28669, 80],
  ["la", "City Lot 684", "460 W 7th St, San Pedro", 33.7379, -118.28704, 80],
  ["la", "City Lot 713", "249 N Chicago St, Los Angeles", 34.04704, -118.21089, 65],
  ["la", "City Lot 643", "1147 Echo Park Ave, Los Angeles", 34.07526, -118.25836, 65],
  ["la", "City Lot 662", "1152 Lemoyne St, Los Angeles", 34.07619, -118.26014, 65],
  ["la", "City Lot 635", "119 N Avenue 56, Los Angeles", 34.10956, -118.19473, 65],
  ["la", "City Lot 639", "116 S Avenue 56, Los Angeles", 34.10872, -118.19383, 65],
  ["sm", "Downtown Parking Structure 9", "1136 4th St, Santa Monica", 34.01986, -118.49927, 154],
  ["sm", "Downtown Parking Structure 10", "1125 3rd St, Santa Monica", 34.01938, -118.50037, 154],
  ["cc", "Cardiff garage", "3846 Cardiff Ave, Culver City", 34.02447, -118.39556, 120],
  ["cc", "Watseka garage", "3844 Watseka Ave, Culver City", 34.02348, -118.39609, 120],
  ["lb", "City Place garages", "50 E 6th St, Long Beach", 33.77288, -118.19231, 80],
  ["pas", "De Lacey garage", "45 S De Lacey Ave, Pasadena", 34.14504, -118.15229, 95],
  ["pas", "Schoolhouse garage", "33 E Green St, Pasadena", 34.14457, -118.14978, 95],
  ["pas", "Marriott garage", "171 N Raymond Ave, Pasadena", 34.14836, -118.14898, 95],
]));

/** Rents: 24 CFR rules HUD itself uses to turn a whole-home rent into a room rent, and to price homes over four bedrooms. */
export const RENT_RULES = Object.freeze({
  room: { text: "HUD's shared-housing rule: a room is worth its share of the whole home's rent (one bedroom of the total)", url: 'https://www.law.cornell.edu/cfr/text/24/982.617' },
  over4: { text: 'HUD adds 15% of the four-bedroom rent for each bedroom above four', factor: 0.15, url: 'https://www.law.cornell.edu/cfr/text/24/888.113' },
});

const SURVEY = { publisher: 'UC Berkeley ADU owner survey, April 2021 ($250 per sq ft, statewide median)', url: 'https://ternercenter.berkeley.edu/blog/cci-adu-survey' };
const ADVISOR = { publisher: 'Build Advisor CA, California Remodel Cost Index 2026, 12 November 2026, read 19 December 2026. Not a licensed contractor; the figures come from its own calculator', url: 'https://buildadvisorca.com/california-remodel-cost-index/' };
const CC_BY = { publisher: 'Build Advisor CA shares its figures under CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' };
/** Where Build Advisor's prices are for: Los Angeles and Ventura counties. */
const ADVISOR_COUNTIES = Object.freeze(['06037', '06111']);
// what: the published row, in words. City Pretty shows the same rows (its app/data/build_costs_la.json), so the two sites agree.
const advisor = (/** @type {number} */ low, /** @type {number} */ high, /** @type {number} */ sqft, /** @type {string} */ what) => ({ counties: ADVISOR_COUNTIES, low, high, sqft, sources: [ADVISOR, CC_BY],
  note: `Build Advisor CA estimate, November 2026, not a quote: $${low.toLocaleString('en-US')} to $${high.toLocaleString('en-US')} for ${sqft} sq ft, ${what}`, short: 'before design, permits, city fees and contingency', basis: "publisher's calculator figure, not observed prices" });
/** The rest of California: one rate, in 2021 dollars. */
const STATE = { perSqft: 250, year: 2021, note: 'California owner survey, April 2021: a median of $250 per sq ft, in 2021 dollars', short: 'at 2021 survey cost; costs have risen since', sources: [SURVEY] };
/**
 * What additions cost to build, from published building costs only. A value declared on a building permit is never a cost here: it is usually far
 * below what the job costs. An addition with no row (a bedroom, a shed, an RV pad, a parking space) has no cost on file, so the page shows no payback.
 * low, high: dollars for `sqft`, scaled to the size at hand unless `fixed`, and used only within 25% of `sqft` (the state rate too: its survey names no size); counties: where they are for; state: what is used in the rest of California.
 */
export const ADD_COSTS = Object.freeze({
  adu: { ...advisor(269000, 403500, 800, 'lowest to highest of three finish levels'), state: STATE },
  garage_conversion: { ...advisor(140000, 197500, 400, 'mid-range finishes, attached or detached garage'), state: STATE },
  jadu: { ...advisor(84500, 106500, 400, 'mid-range finishes'), fixed: true }, // its size is not known here, so the published unit is shown as it is
  ev_charger: { covers: 'us', note: 'national figure', low: 1680, high: 1990, sources: [{ publisher: 'US Department of Energy, Alternative Fuels Data Center (charger $380 to $690, installation about $1,300, before labor and permits)', url: 'https://afdc.energy.gov/fuels/electricity_infrastructure_development.html' }] },
});

export const ADU_LAW = Object.freeze({ text: 'California law: a city must allow a detached unit of up to 800 sq ft with 4 ft side and rear setbacks, a garage conversion, and a junior unit of up to 500 sq ft on a lot with a house', url: 'https://www.hcd.ca.gov/sites/default/files/docs/policy-and-research/adu-handbook-update.pdf' });

// City of Los Angeles, fiscal year 2024-25. The tax is 14%, but the budget line is General Fund revenue, which receives 13 of the 14 points (the other goes to
// the visitors bureau): Revenue Outlook 2026-27, pages 13, 70 and 72 of the file.
const TOT = { generalFundDollars: 33347000, generalFundRate: 0.13, nights: 734650 };
/** Average price of a booked short-term rental night: the city's General Fund share of the short-term rental tax, divided by that share's rate and by the nights booked. The two years before, worked out the same way: $354 and $347. */
export const LA_CITY_NIGHT = Math.round(TOT.generalFundDollars / TOT.generalFundRate / TOT.nights);
/**
 * What public agencies charge to reserve a park area or rent a public pool: comparisons for a backyard or a home pool, never their income.
 * A row is used only with its page, the fee line as printed there and the year it is for. per: rows are ranged together only with the same one.
 * @typedef {{space:'yard'|'pool', region:'LA'|'Orange', agency:string, low:number, high:number, per:string, what:string, dated:string, read:string, url:string, quote:string}} FacilityFee
 */
const LAC = 'County of Los Angeles Parks and Recreation', TEMPLE = 'City of Temple City', READ = '28 December 2026';
const LAC_SCHEDULE = 'https://parks.lacounty.gov/wp-content/uploads/2020/02/DPRFeeScheduleEffectiveAug.1.2025_Sharing.pdf';
const TEMPLE_SCHEDULE = 'https://www.templecityca.gov/DocumentCenter/View/24697/Adopted-Master-Fee-and-Fines-Schedule_Exhibit-A-List-of-Fees-FY2526';
/** @type {ReadonlyArray<FacilityFee>} */
export const FACILITY_FEES = Object.freeze([
  { space: 'yard', region: 'LA', agency: LAC, low: 80, high: 80, per: 'per reservation or day', what: 'small picnic area up to 50 people, $80 for individuals; $128 commercial, per reservation', dated: 'effective 1 August 2025', read: READ, url: LAC_SCHEDULE, quote: 'Small Picnic Area (up to 50 people) $0 $60 $80 $128' },
  { space: 'yard', region: 'LA', agency: TEMPLE, low: 85, high: 85, per: 'per reservation or day', what: 'small picnic shelter, $85 per day, deposit extra', dated: 'FY 2025-26', read: READ, url: TEMPLE_SCHEDULE, quote: 'PRF-18 Picnic shelter, small or 1/2 of large shelter $85 per day $83 per day $2 $100' },
  { space: 'yard', region: 'LA', agency: TEMPLE, low: 142, high: 142, per: 'per reservation or day', what: 'large picnic shelter, $142 per day, deposit extra', dated: 'FY 2025-26', read: READ, url: TEMPLE_SCHEDULE, quote: 'PRF-19 Picnic shelter, large $142 per day $138 per day $4 $100' },
  { space: 'yard', region: 'Orange', agency: 'City of Irvine', low: 44, high: 71, per: 'an hour', what: 'park picnic shelter up to 75 people, $44 to $71 an hour (a $13 resident rate is left out), deposit extra', dated: '2026', read: READ, url: 'https://www.cityofirvine.gov/sites/default/files/legacy-documents/2026-cs-facility-rental-fees-11x8.5in-flier-all-1.pdf', quote: 'Picnic Shelter 1-4 75 $200 $13 $60 $44 $66 $58 $71' },
  { space: 'pool', region: 'LA', agency: LAC, low: 210, high: 210, per: 'an hour', what: 'group rental of a whole public pool, $210 an hour plus staff time and utilities', dated: 'effective 1 August 2025', read: READ, url: 'https://parks.lacounty.gov/fees/', quote: 'Individuals: $210/hour/pool plus costs for staff time and utilities' },
  { space: 'pool', region: 'LA', agency: 'City of San Gabriel', low: 100, high: 100, per: 'an hour', what: 'private pool rental, $100 an hour, 2-hour minimum, lifeguard and deposit extra', dated: 'FY 2025-26', read: READ, url: 'https://www.sangabrielcity.com/DocumentCenter/View/23906/FEE-SCHEDULE-FY25-26', quote: 'POOL RENTAL (2 hour minimum) Private (per hour) $100' },
]);
const usable = (/** @type {FacilityFee} */ r) => /^https:\/\//.test(r.url ?? '') && Boolean(r.quote?.trim()) && /\b20\d\d\b/.test(r.dated ?? '') && r.low > 0 && r.high >= r.low;
/**
 * One sentence for a space in a county, from the usable rows only; null when there is none. Each unit keeps its own range.
 * @param {'yard'|'pool'} space @param {'LA'|'Orange'} region @param {ReadonlyArray<FacilityFee>} [rows]
 */
export function facilityComparison(space, region, rows = FACILITY_FEES) {
  const use = rows.filter((r) => r.space === space && r.region === region && usable(r));
  if (!use.length) return null;
  const parts = [...new Set(use.map((r) => r.per))].map((per) => {
    const of = use.filter((r) => r.per === per), low = Math.min(...of.map((r) => r.low)), high = Math.max(...of.map((r) => r.high));
    const agencies = new Set(of.map((r) => r.agency)).size;
    // calendar years named by the rows: "FY 2025-26" runs into 2026
    const years = of.flatMap((r) => [...r.dated.matchAll(/\b(20\d\d)(?:-(\d\d)(?![-\d]))?/g)].flatMap((m) => [Number(m[1]), ...(Number(m[2]) === (Number(m[1]) + 1) % 100 ? [Number(m[1]) + 1] : [])]));
    const a = Math.min(...years), b = Math.max(...years);
    return { low, high, per, text: `${low === high ? `$${low}` : `$${low} to $${high}`} ${per} (${agencies} public ${agencies === 1 ? 'agency' : 'agencies'}, ${a === b ? a : `${a}-${String(b).slice(2)}`})` };
  });
  const where = region === 'LA' ? 'Los Angeles County' : 'Orange County', fees = parts.map((p) => p.text).join(' and ');
  const what = space === 'yard'
    ? `For comparison: to reserve an outdoor area, public parks in ${where} charge ${fees} — a public-facility price, not what a backyard earns`
    : `For comparison: public pools in ${where} rent for ${fees}, staff or lifeguard costs extra — a public-facility price, not what a pool earns`;
  const sources = [...new Set(use.map((r) => r.url))].map((url) => {
    const of = use.filter((r) => r.url === url);
    return { text: `${of[0].agency}, ${of[0].dated}, read ${of[0].read}: ${of.map((r) => r.what).join('; ')}`, url };
  });
  return { low: parts[0].low, high: parts[0].high, per: parts[0].per, what, sentence: true, sources };
}
/** City of Long Beach Level 2 rates as posted: lowest non-peak and highest peak, dollars per kWh, before the 15% surcharge every driver pays. */
const LB_EV = { nonPeak: 0.2404, peak: 0.3450, surcharge: 0.15 };
const lbEv = (/** @type {number} */ rate) => Math.round(rate * (1 + LB_EV.surcharge) * 100) / 100;
const GSA = 'https://www.gsa.gov/travel/plan-a-trip/per-diem-rates/per-diem-files';
const hotel = (/** @type {number} */ n, /** @type {string} */ where) => ({ low: n, high: n, per: 'a night', what: `The federal hotel rate for ${where}. Not a home rental price`, sources: [{ text: `US General Services Administration, lodging per diem for ${where}, October 2026 to September 2027: $${n} a night before tax`, url: GSA }] });
/**
 * Published figures for uses with no market rent on file. Each is shown as what it is and never enters a total.
 * low, high: dollars; per: the unit; what: what the figure measures, in plain words.
 */
export const BENCHMARKS = Object.freeze({
  nightLaCity: { low: LA_CITY_NIGHT, high: LA_CITY_NIGHT, per: 'a night', what: 'The average for all short-term rentals in the City of Los Angeles, rooms and whole homes together', sources: [
    { text: 'City of Los Angeles short-term rental tax, 2024-25: $33,347,000 to the General Fund, which receives 13 of the 14 points of the tax', url: 'https://cao.lacity.gov/content/budget/26-27/2026-27RevenueOutlook.pdf' },
    { text: 'City of Los Angeles Home-Sharing fee study, May 2026: 734,650 nights booked in 2024-25. Sites other than Airbnb report their own nights, so the average can be a little high', url: 'https://cityclerk.lacity.org/onlinedocs/2014/14-1635-S7_misc_2_5-28-26.pdf' },
    { text: 'For comparison, the federal hotel rate for Los Angeles is $199 a night (US General Services Administration, October 2026 to September 2027)', url: GSA }] },
  nightLaArea: hotel(199, 'the Los Angeles area'),
  nightSantaMonica: hotel(283, 'Santa Monica'),
  office: { low: 300, high: 440, per: 'a month per 100 sq ft', what: 'What federal agencies pay for offices in Los Angeles County, services included. A room at home may bring less', sources: [{ text: 'US General Services Administration lease inventory, November 2026: middle half of 101 office leases in Los Angeles County, $35.76 to $52.31 per sq ft a year', url: 'https://www.gsa.gov/real-estate/leasing' }] },
  events: facilityComparison('yard', 'LA'),
  eventsOrange: facilityComparison('yard', 'Orange'),
  garden: { low: 60, high: 200, per: 'a year for one plot', what: 'What Santa Monica, South Pasadena and Torrance charge for a community garden plot', sources: [
    { text: 'City of Santa Monica, 2026-27: $100 under 150 sq ft, $150 up to 249 sq ft, $200 above', url: 'https://www.santamonica.gov/process-explainers/how-to-renew-your-community-garden-permit' },
    { text: 'City of South Pasadena, 2024: $120 a year', url: 'https://southpasadenaca.gov/files/assets/public/v/1/community-services/documents/administration/south-pasadena-community-garden-gardeners-agreement-march-2024.pdf' },
    { text: 'City of Torrance, read 27 December 2026: $120 for two years', url: 'https://www.torranceca.gov/Our-Community/Community-Gardens' }] },
  pool: facilityComparison('pool', 'LA'),
  // boats only: no city or county price for storing an RV was found in Los Angeles County
  boatStorage: { low: 123, high: 123, per: 'a month', what: 'City of Long Beach lot, boat plus trailer up to 25 ft, 2026 rate, a public facility\'s charge. What a home space earns is not known', sources: [
    { text: 'City of Long Beach, Alamitos Bay Slip & Storage Rates 2026: dry boat storage, $123.00 a month up to 25 ft', url: 'https://longbeach.gov/globalassets/park/media-library/documents/marine/forms-and-permits/marina-forms/abm_rate_flyer_2026' },
    { text: 'City of Long Beach, Dry Boat Storage: fenced stalls for vessels on trailers, open to the public, 25 ft at most with the trailer', url: 'https://www.longbeach.gov/park/marine/marinas/dry-boat-storage/' }] },
  evCharging: { low: lbEv(LB_EV.nonPeak), high: 0.45, per: 'per kWh', what: 'What drivers pay at public chargers run by Los Angeles County and the City of Long Beach. The low end includes Long Beach\'s 15% surcharge. Pages read 28 December 2026; they give no effective date. You would pay for the electricity out of it. What a home charger earns is not known', sources: [
    { text: 'County of Los Angeles, LACO Charging Network, read 28 December 2026: 30 cents per kWh before 4 p.m., 45 cents from 4 to 9 p.m.', url: 'https://ctep.lacounty.gov/ev-charging/laco-charging-network/' },
    { text: 'LA County Library, read 28 December 2026: the same two prices, but with the 45 cents from 4 to 8 p.m.', url: 'https://lacountylibrary.org/ev-charging-locations/' },
    { text: `City of Long Beach, Electric Vehicle Charging, read 28 December 2026: Level 2, $0.2404 to $0.3450 per kWh plus a 15% surcharge, so $${lbEv(LB_EV.nonPeak).toFixed(2)} to $${lbEv(LB_EV.peak).toFixed(2)}`, url: 'https://www.longbeach.gov/pw/projects/energy-efficiency-infrastructure-projects/evcharging/' }] },
});
/** Los Angeles home-sharing rules, in short, from the city's Home-Sharing eligibility page. */
export const HOME_SHARING = Object.freeze({
  main: 'Los Angeles allows this only in the home you live in, with a city registration: up to 120 nights a year, or more with an Extended Home-Sharing registration. Rent-stabilized homes are not allowed',
  other: 'Los Angeles does not allow this in a home you do not live in',
  adu: 'Los Angeles allows this in a guest house whose building permit was applied for on or after January 1, 2017 only if it is the home you live in',
  elsewhere: "Check your city's rules for stays under 30 days",
  source: { text: 'Los Angeles City Planning, Home-Sharing eligibility', url: 'https://planning.lacity.gov/node/133666' },
});
