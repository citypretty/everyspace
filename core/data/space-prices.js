// @ts-check
// Prices and building costs used by the "Your spaces" view (core/spaces.js). Every number has a public source; nothing here is a guess.
// A space type with no entry here has no price, and the page says "price not available yet".

/** Published monthly parking rates of city-owned garages and lots, Los Angeles County. Coordinates: US Census geocoder, from the street address. */
export const PARKING_SOURCES = Object.freeze({
  la: { publisher: 'City of Los Angeles, Department of Transportation', effective: 'rates adopted 12 June 2025', url: 'https://docs.lms.lacity.gov/OnlineDocs/2025/25-0600-s41_rpt_dot_7-02-25.pdf' },
  sm: { publisher: 'City of Santa Monica', effective: 'from 12 January 2026', url: 'https://www.santamonica.gov/media/Parking/Parking%20Prices/Approved%20Pricing%20Table%20-%20FINAL%20RATES.pdf' },
  cc: { publisher: 'City of Culver City', effective: 'read 26 December 2026; rate for local businesses', url: 'https://www.culvercity.gov/Services/Parking-Streets-Transportation/Lease-Business-Parking' },
  lb: { publisher: 'City of Long Beach', effective: 'memo of 28 August 2026', url: 'https://www.longbeach.gov/globalassets/city-manager/media-library/documents/memos-to-the-mayor-tabbed-file-list-folders/2026/august-28--2026---city-place-parking-garage-rate-change' },
  pas: { publisher: 'City of Pasadena', effective: 'fee schedule proposed June 2026', url: 'https://ww2.cityofpasadena.net/2026%20Agendas/Jun_08_26/AR%2027.pdf' },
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

const PERMITS = { publisher: 'City of Los Angeles building permits (LADBS), CC BY 4.0: permit-declared values (often lower than real cost)', url: 'https://data.lacity.org/d/pi9x-tg5x' };
const SURVEY = { publisher: 'UC Berkeley ADU owner survey, April 2021 ($250 per sq ft, statewide median)', url: 'https://ternercenter.berkeley.edu/blog/cci-adu-survey' };
const DECLARED = 'permit-declared values (often lower than real cost)';
const STATE = { perSqft: 250, note: 'California owner survey, 2021', sources: [SURVEY] };
/** What additions cost. Permit figures are for the City of Los Angeles only; `state` is what may be used in the rest of California.  Permit figures: values declared on one- and two-family permits issued 1 Dec 2024 to 26 Dec 2026 (scripts/build-space-costs.py). */
export const ADD_COSTS = Object.freeze({
  // low = median declared permit value; high = the owner survey's $250 per sq ft (declared values leave out design, fees and some finishes)
  adu: { lowPerSqft: 126, highPerSqft: 250, permits: 2505, state: STATE, note: `low end: ${DECLARED}`, sources: [PERMITS, SURVEY] },
  garage_conversion: { low: 40000, highPerSqft: 250, permits: 2110, state: STATE, note: `low end: ${DECLARED}`, sources: [PERMITS, SURVEY] },
  jadu: { low: 40000, highPerSqft: 250, permits: 1391, note: `low end: ${DECLARED}`, sources: [PERMITS, SURVEY] },
  bedroom: { lowPerSqft: 177, highPerSqft: 300, permits: 179, note: DECLARED, sources: [PERMITS] }, // median and upper quartile
  rv_pad: { low: 5000, high: 10600, permits: 552, note: DECLARED, sources: [PERMITS] }, // fence and wall permits, middle half; paving not included
  ev_charger: { covers: 'us', note: 'national figure', low: 1680, high: 1990, sources: [{ publisher: 'US Department of Energy, Alternative Fuels Data Center (charger $380 to $690, installation about $1,300, before labor and permits)', url: 'https://afdc.energy.gov/fuels/electricity_infrastructure_development.html' }] },
  shed: null,
});

export const ADU_LAW = Object.freeze({ text: 'California law: a city must allow a detached unit of up to 800 sq ft with 4 ft side and rear setbacks, a garage conversion, and a junior unit of up to 500 sq ft on a lot with a house', url: 'https://www.hcd.ca.gov/sites/default/files/docs/policy-and-research/adu-handbook-update.pdf' });
