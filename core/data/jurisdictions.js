// @ts-check
// Regulatory rules as data. Adding a jurisdiction = adding an entry here (or passing `jurisdictions` to
// checkFeasibility); no code change.
//
// Verification policy: set `verified: true` ONLY when confirmed directly from an official page/code text,
// with `sourceUrl`, a verbatim `quote` (<= 200 chars), and `verifiedAt`. Where no official page settles a
// question (e.g., residential zoning for casual driveway/storage/backyard/pool sharing), keep `verified: false`,
// `verifiedAt: null`, `sourceUrl: null`, `quote: null`.
import { CHECKLISTS } from './categories.js';

/**
 * @typedef {Object} JurisdictionRule
 * @property {string} id
 * @property {{state?:string, county?:string, countyFips?:string, city?:string, unincorporated?:boolean}|null} jurisdiction  null = generic (applies anywhere); county matches by FIPS when both sides have one, else by name ("County"/"Parish"/"Borough" suffix ignored); unincorporated:true matches only unincorporated county locations; city is case- and whitespace-insensitive
 * @property {string} [place]  human-readable jurisdiction label, e.g. 'City of Los Angeles'
 * @property {string[]} [categoryKeys]
 * @property {string[]} [groups]
 * @property {'allow'|'restrict'|'prohibit'|'require'} effect
 * @property {string} summary
 * @property {string[]} requirements
 * @property {Record<string, any>} params
 * @property {boolean} verified
 * @property {string|null} verifiedAt
 * @property {string|null} sourceUrl
 * @property {string|null} [quote]
 * @property {string} sourceRef
 * @property {string} [source]
 */

const VERIFIED_AT = '2026-11-29T00:00:00Z';

// City-scoped (city rules stay city-scoped); county name + FIPS only disambiguate the city.
const LA = { state: 'CA', county: 'Los Angeles', countyFips: '06037', city: 'Los Angeles' };
// Unincorporated Los Angeles County only (does NOT apply inside City of Los Angeles or other cities).
const LA_COUNTY_UNINC = { state: 'CA', county: 'Los Angeles', countyFips: '06037', unincorporated: true };
// Countywide LA County Department of Public Health jurisdiction (covers City of LA and unincorporated County).
const LA_COUNTY_WIDE = { state: 'CA', county: 'Los Angeles', countyFips: '06037' };
// California statewide baseline.
const CA_STATE = { state: 'CA' };

/** @type {JurisdictionRule[]} */
const LOS_ANGELES = [
  {
    id: 'us-ca-los-angeles/home-sharing',
    jurisdiction: LA,
    place: 'City of Los Angeles',
    categoryKeys: ['entire_home', 'private_room', 'apartment_unit'],
    effect: 'restrict',
    summary: "LA's Home-Sharing Ordinance (LAMC § 12.22 A.32) limits short-term stays (<=30 days) to a host's primary residence (>6 months/year), 120 days/year Regular (365 Extended), $441 base fee (+10% GPMS) + $3.42/night + 14% TOT; RSO/Ellis/income-restricted units are barred.",
    requirements: [
      'Home-sharing registration number on every listing',
      'Primary residence only (>6 months/calendar year; 1 registration per person/unit)',
      '120-day annual cap without Extended Home-Sharing approval ($441 Regular / $883 Extended base fee under Ord. 188,796)',
      'Collect 14% Transient Occupancy Tax (LAMC § 21.7.3) and $3.42/night Per-Night Fee (eff. Oct 29, 2026)',
      'Tenants need notarized owner authorization; RSO, Ellis Act, and low-income/affordable units are ineligible',
    ],
    params: {
      primaryResidenceOnly: true,
      minResidencyMonthsPerYear: 6,
      registrationNumberRequired: true,
      maxDaysPerYear: 120,
      maxDaysPerYearWithoutExtendedPermit: 120,
      extendedMaxDaysPerYear: 365,
      maxStayDays: 30,
      taxRate: 0.14,
      permitCentsPerYear: 44100,
      permitSurchargeRate: 0.1,
      extendedPermitCentsPerYear: 88300,
      // 'Primary residence only (...; 1 registration per person/unit)' in this verified rule's requirements: one registration per host per
      // residence, so an entire-home listing and a room listing at the same home share one fee. (Apartment units and ADUs are separate units.)
      registrationSharedByCategories: ['entire_home', 'private_room'],
      perNightFeeCents: 342,
      rsoEligible: false,
      ownerApprovalForTenants: true,
    },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://planning.lacity.gov/ordinances/docs/homesharing/adopted/Final%20Ordinance.pdf',
    quote: 'HOME-SHARING. An accessory use of a Host’s Primary Residence for a maximum of 120 days in a calendar year for the purpose of providing Short-Term Rental',
    source: 'City of Los Angeles (LAMC § 12.22 A.32, Ord. 188,796, LAMC § 21.7.3)',
    sourceRef: 'LAMC § 12.22 A.32 (Ord. 185,931); Ord. 188,796 (§ 19.01 T); DCP PNF Memo (2026-09-28); LAMC § 21.7.3',
  },
  {
    id: 'us-ca-los-angeles/adu-home-sharing',
    jurisdiction: LA,
    place: 'City of Los Angeles',
    categoryKeys: ['adu'],
    effect: 'restrict',
    summary: 'In City of Los Angeles, ADUs permitted on or after Jan 1, 2017 cannot be used for Home-Sharing unless the ADU holds an LADBS Certificate of Occupancy and is the host’s own Primary Residence; JADUs cannot be short-term rented under state law.',
    requirements: [
      'ADUs permitted on/after Jan 1, 2017 require an LADBS Certificate of Occupancy and must be the applicant’s own Primary Residence',
      'Owners living in the main house cannot short-term rent a post-2017 backyard ADU (rentals >30 days are outside HSO)',
    ],
    params: {
      eligibleIfPermittedBefore: '2017-01-01',
      post2017RequiresOwnPrimaryResidence: true,
      jadusAllowed: false,
      longTermMinDays: 31,
      maxDaysPerYear: 120,
      taxRate: 0.14,
      permitCentsPerYear: 44100,
      perNightFeeCents: 342,
    },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://planning.lacity.gov/odocument/9930e549-5f65-45d8-a0e1-986d7ea7c75a/Home_Sharing_Administrative_Guidelines_2026.pdf',
    quote: 'can only be registered for Home-Sharing if it has a Certificate of Occupancy for the ADU issued by the Los Angeles Department of Building and Safety (LADBS) and is the Person’s Primary Residence.',
    source: 'City of Los Angeles (LAMC § 12.22 A.32(c)(4), 2026 Home-Sharing Guidelines)',
    sourceRef: 'LAMC § 12.22 A.32(c)(4); LA City Home-Sharing Administrative Guidelines (2026-09-28), p. 10',
  },
  {
    id: 'us-ca-los-angeles/nonresidential-str-spaces',
    jurisdiction: LA,
    place: 'City of Los Angeles',
    categoryKeys: ['yard_campsite'],
    effect: 'prohibit',
    summary: 'City of Los Angeles prohibits Home-Sharing (stays <=30 days) in tents, temporary structures, trailers, parked vehicles, garages, sheds, or other non-residential structures.',
    requirements: ['Short-term lodging in tents, trailers, parked vehicles, sheds, or garages is prohibited (LAMC § 12.22 A.32(c)(5))'],
    params: { prohibitedSpaces: ['tent', 'temporary_structure', 'vehicle', 'trailer', 'storage_shed', 'garage', 'attic'] },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://planning.lacity.gov/odocument/9930e549-5f65-45d8-a0e1-986d7ea7c75a/Home_Sharing_Administrative_Guidelines_2026.pdf',
    quote: 'not a non-residential building such as an attic, garage, recreation room, storage room, storage shed, temporary structure, or a trailer or vehicle',
    source: 'City of Los Angeles (LAMC § 12.22 A.32(c)(5))',
    sourceRef: 'LAMC § 12.22 A.32(c)(5); LA City Home-Sharing Administrative Guidelines (2026-09-28), pp. 12, 23',
  },
  {
    id: 'us-ca-los-angeles/filming-permit',
    jurisdiction: LA,
    categoryKeys: ['film_location'],
    effect: 'restrict',
    summary: 'Commercial on-location filming on private or public property in the City of Los Angeles requires a FilmLA temporary use (filming) permit (LAAC § 22.350), >=3 business days lead time, insurance, and standard residential hours.',
    requirements: [
      'Obtain a FilmLA temporary use (filming) permit (submit via MyFilmLA by 10 a.m., >=3 business days before shoot)',
      'Maintain required liability insurance and observe standard residential hours (7 a.m.–10 p.m. M–F, 9 a.m.–10 p.m. weekends)',
    ],
    params: { permitRequired: true, minLeadBusinessDays: 3, weekdayHours: '07:00-22:00', weekendHours: '09:00-22:00' },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://info.filmla.com/area-requirements/area-requirements-city-of-los-angeles',
    quote: "a temporary use (filming) permit is required for all on-location filming of a commercial nature, conducted on both public and private property, within the city's jurisdiction.",
    sourceRef: 'LAAC Div. 22 Ch. 13 Art. 8 § 22.350 (FilmLA Area Requirements: City of Los Angeles)',
  },
  {
    id: 'us-ca-los-angeles/party-house',
    jurisdiction: LA,
    categoryKeys: ['backyard'],
    effect: 'require',
    summary: 'City of LA Party House Ordinance (LAMC § 41.58.1) penalizes loud or unruly residential gatherings ($100–$8,000 fines, 30-day posted notice), and Home-Sharing Guidelines ban fee-charging events during STRs; no official City page settles quiet daytime backyard rentals.',
    requirements: [
      'Must comply with LA Party House Ordinance (LAMC § 41.58.1: no noise audible >=150 ft or street obstruction; $100–$8,000 fines)',
      'Fee-charging commercial events are barred during Home-Sharing stays; verify standalone yard-rental zoning with LA City Planning',
    ],
    params: { firstFineDollars: 100, sixthFineDollars: 8000, audibleLimitFeet: 150 },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://cd13.lacity.gov/report-issue/report-party-house',
    quote: 'Citations carry an escalating series of fines. The fine for a first offense is $100. The fine for the sixth offense is $8,000.',
    sourceRef: 'LAMC § 41.58.1 (City Council District 13 Party House Guidance); LA Home-Sharing Guidelines p. 23',
  },
  {
    id: 'us-ca-los-angeles/auto-park-pot',
    jurisdiction: LA,
    categoryKeys: ['parking_spot', 'lot_parking'],
    effect: 'require',
    summary: 'Paid parking facilities (including residential event/arena overflow parking) owe 10% Parking Occupancy Tax, Auto Park BTRC, POT Collection Bond, and Police Permit (exempt for local residents or >=30-day residential leases); residential driveway zoning itself is unsettled.',
    requirements: [
      'Paid vehicle parking/storage ("Auto Park", including residential event overflow) requires 10% Parking Occupancy Tax, BTRC, POT bond, and LAPD Police Permit unless exempt (>=30-day / local resident)',
    ],
    params: { parkingOccupancyTaxRate: 0.1, autoParkBusinessTaxPer1000: 4.25, smallBusinessExemptionGrossReceipts: 100000 },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://finance.lacity.gov/sites/g/files/wph1721/files/2025-11/POT%20Compliance%20Guide_Revised%2007-15-2024%20%281%29.pdf',
    quote: 'Parking Occupancy Tax (POT) is the tax imposed on each occupant of a parking facility. The tax is 10% of the parking fee.',
    sourceRef: 'LA Office of Finance POT & Auto Park Compliance Guide (LAMC Art. 1.15; § 21.49(a)), pp. 4–6, 10',
  },
  {
    id: 'us-ca-los-angeles/hourly-spaces',
    jurisdiction: LA,
    categoryKeys: ['pool', 'parking_spot', 'rv_parking', 'sport_court', 'meeting_room', 'garage_storage', 'attic_storage', 'basement_storage'],
    effect: 'require',
    summary: 'Not found on official City pages: LA City Planning publishes no explicit peer-to-peer rule settling residential zoning permissibility for hourly pool, driveway/RV parking, court, meeting-room, or home storage rentals.',
    requirements: ['Check the hourly-space rules with the City of Los Angeles', 'Verify R1 residential zoning / home-occupation limits with LA City Planning or LADBS'],
    params: {},
    verified: false,
    verifiedAt: null,
    sourceUrl: null,
    quote: null,
    sourceRef: 'Not found in planning.lacity.gov / business.lacity.gov (replaces unverified PLAN.md:127 hourly-space seed)',
  },
];

/** @type {JurisdictionRule[]} */
const LA_COUNTY = [
  {
    id: 'us-ca-los-county-uninc/str-registration',
    jurisdiction: LA_COUNTY_UNINC,
    place: 'Unincorporated LA County',
    categoryKeys: ['entire_home', 'private_room', 'apartment_unit'],
    effect: 'restrict',
    summary: 'Unincorporated LA County STR Ordinance (LACC Ch. 7.96, eff. Oct 7, 2024) limits stays <=30 days to Primary Residences (>=275 days/year): 90 nights/year cap for Un-Hosted Stays (2-night min), $914/year TTC registration, 12% TOT, max 12 guests; Coastal Zones excluded pending LCP.',
    requirements: [
      'Annual TTC Short-Term Rental Registration Certificate ($914/year, LACC § 7.96.040.C) displayed on every listing',
      'Primary residence (>=275 days/calendar year); Un-Hosted stays capped at 90 nights/year (2-night minimum)',
      'Collect and remit 12% County Transient Occupancy Tax directly to TTC (Ch. 4.72; no platform TOT agreement)',
      'Tenants need notarized owner consent; rent-restricted/RSO units barred; Coastal Zones excluded pending Coastal Commission LCP',
    ],
    params: {
      primaryResidenceOnly: true,
      minResidencyDaysPerYear: 275,
      maxUnhostedNightsPerYear: 90,
      unhostedCategoryKeys: ['entire_home', 'apartment_unit'],
      minUnhostedNights: 2,
      minHostedNights: 1,
      maxStayDays: 30,
      maxGuests: 12,
      guestsPerBedroomPlusTwo: true,
      permitCentsPerYear: 91400,
      taxRate: 0.12,
      // Who bears the TOT, from the County's own TOT page (quote below, the same verified text as JURISDICTION_DEFAULTS): the tax is
      // collected from the transient guest on the rent, so it is added on top of the host's price, not taken out of it.
      taxPaidByGuest: true,
      taxIncidenceQuote: 'property owners who use Online Hosting Platforms to rent lodging space, in unincorporated areas of the County are required to collect and remit a tax of 12% on Rent paid by Transient Guests.',
      taxIncidenceSourceUrl: 'https://ttc.lacounty.gov/tot/',
      coastalZonesExcluded: true,
    },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://ttc.lacounty.gov/wp-content/uploads/2024/05/Short-Term-Rental-Ordinance.pdf',
    quote: 'Un-Hosted Stays may not exceed ninety (90) nights per calendar year;',
    source: 'LA County Treasurer and Tax Collector (LACC Ch. 7.96 / Ch. 4.72)',
    sourceRef: 'LACC Title 7 Ch. 7.96 §§ 7.96.030–.060; LACC Ch. 4.72 (TTC TOT); ttc.lacounty.gov/str/',
  },
  {
    id: 'us-ca-los-county-uninc/adu-str-prohibited',
    jurisdiction: LA_COUNTY_UNINC,
    place: 'Unincorporated LA County',
    categoryKeys: ['adu'],
    effect: 'prohibit',
    summary: 'Unincorporated LA County strictly prohibits Short-Term Rentals (<=30 days) in ADUs, JADUs, guesthouses, pool houses, and recreation rooms; rentals must exceed 30 consecutive days.',
    requirements: ['ADUs and JADUs may only be rented for more than 30 consecutive days (LACC §§ 7.96.050.D, 22.140.640.F.2)'],
    params: { longTermMinDays: 31 },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://ttc.lacounty.gov/wp-content/uploads/2024/05/Short-Term-Rental-Ordinance.pdf',
    quote: 'Short-Term Rentals are not permitted in Accessory Dwelling Units nor any other form or type of habitable accessory structure, such as guesthouses, pool houses, or recreation rooms.',
    source: 'LA County STR Ordinance (LACC § 7.96.050.D; Title 22 § 22.140.640.F.2)',
    sourceRef: 'LACC § 7.96.050.D; LACC Title 22 §§ 22.140.640.F.2, 22.140.770.E.1',
  },
  {
    id: 'us-ca-los-county-uninc/nonresidential-str-spaces',
    jurisdiction: LA_COUNTY_UNINC,
    place: 'Unincorporated LA County',
    categoryKeys: ['yard_campsite'],
    effect: 'prohibit',
    summary: 'Unincorporated LA County prohibits Short-Term Rentals in non-habitable or temporary structures including tents, yurts, treehouses, garages, storage sheds, and parked vehicles.',
    requirements: ['Tents, yurts, treehouses, sheds, garages, and parked vehicles cannot be used for short-term stays (LACC § 7.96.050.E)'],
    params: { prohibitedSpaces: ['tent', 'yurt', 'treehouse', 'vehicle', 'trailer', 'shed', 'garage'] },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://ttc.lacounty.gov/wp-content/uploads/2024/05/Short-Term-Rental-Ordinance.pdf',
    quote: 'Short-Term Rentals are not permitted in any part of the property not approved for residential use, including, but not limited to, any vehicles parked on the property',
    source: 'LA County STR Ordinance (LACC § 7.96.050.E)',
    sourceRef: 'LACC § 7.96.050.E; LACC Title 22 § 22.140.770.E.2–3',
  },
  {
    id: 'us-ca-los-county-uninc/str-events',
    jurisdiction: LA_COUNTY_UNINC,
    categoryKeys: ['backyard'],
    effect: 'require',
    summary: 'Unincorporated LA County prohibits commercial events, open-invite parties, or admission-fee events at Short-Term Rentals (LACC § 7.96.060.M); standalone temporary commercial events require a Special Event Permit (Title 22 Ch. 22.188; countywide Event Facility CUP rules are proposed).',
    requirements: [
      'STR properties cannot host commercial events, corporate events, banquets, or open-invite/fee parties (LACC § 7.96.060.M)',
      'Check Title 22 Ch. 22.188 Special Event Permit requirements with LA County Regional Planning',
    ],
    params: {},
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://ttc.lacounty.gov/wp-content/uploads/2024/05/Short-Term-Rental-Ordinance.pdf',
    quote: 'Short-Term Rentals must not be used to host any parties or events causing a nuisance that disrupts the surrounding neighborhood, including, but not limited to, open invite gatherings',
    sourceRef: 'LACC § 7.96.060.M; LA County Regional Planning Events Ordinance (Title 22 Ch. 22.188)',
  },
  {
    id: 'us-ca-los-county-uninc/filming-permit',
    jurisdiction: LA_COUNTY_UNINC,
    categoryKeys: ['film_location'],
    effect: 'restrict',
    summary: 'On-location filming on private or public property in unincorporated LA County requires a FilmLA temporary use (filming) permit (LACC § 22.56.1925), >=3 business days lead time, insurance, and 500-ft neighbor notice.',
    requirements: [
      'Obtain a FilmLA temporary use (filming) permit (LACC § 22.56.1925, >=3 business days prior via MyFilmLA)',
      'Maintain required liability insurance and standard residential hours (7 a.m.–10 p.m. M–F, 9 a.m.–10 p.m. weekends)',
    ],
    params: { permitRequired: true, minLeadBusinessDays: 3, weekdayHours: '07:00-22:00', weekendHours: '09:00-22:00' },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://info.filmla.com/area-requirements/area-requirements-county-of-los-angeles',
    quote: 'an application for a temporary use (filming) permit must be filed for on-location filming within all unincorporated county areas, on both public and private property.',
    sourceRef: 'LACC § 22.56.1925 (FilmLA Area Requirements: County of Los Angeles)',
  },
  {
    id: 'us-ca-los-county-uninc/hourly-spaces-unsettled',
    jurisdiction: LA_COUNTY_UNINC,
    categoryKeys: ['parking_spot', 'rv_parking', 'lot_parking', 'sport_court', 'meeting_room', 'garage_storage', 'attic_storage', 'basement_storage'],
    effect: 'require',
    summary: 'Not found on official County pages: LA County Title 22 R-1 summary and Title 7 TTC licensing list no explicit rule permitting or barring casual homeowner driveway, home storage, court, or meeting-room rentals.',
    requirements: ['Verify R-1 residential zoning and home-occupation limits with LA County Regional Planning'],
    params: {},
    verified: false,
    verifiedAt: null,
    sourceUrl: null,
    quote: null,
    sourceRef: 'Not found in TTC STR/TOT pages or case.planning.lacounty.gov/view/zone_r1',
  },
  {
    id: 'us-ca-los-county/public-pool-dph',
    jurisdiction: LA_COUNTY_WIDE,
    categoryKeys: ['pool'],
    effect: 'require',
    summary: 'LA County Department of Public Health classifies pools open to the public generally (for a fee or free) or charging a direct fee as Public Swimming Pools needing health permits and Roxie’s Swim Safe safety plans, while private family-and-guest single-family pools are exempt; peer-to-peer home pool app bookings are not explicitly addressed.',
    requirements: ['Public Health pool permit & Safety Plan may apply if opening the pool generally for a fee (LA County DPH / Title 22); verify peer-to-peer use'],
    params: { privateMaxUnits: 3 },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'http://publichealth.lacounty.gov/eh/docs/inspection/public-pool-inspection-guide.pdf',
    quote: 'Public swimming pool: Any swimming pool, hot tub, spa, or nonportable wading pool, that is any of the following: 1. Open to the public generally, whether for a fee or free of charge.',
    sourceRef: 'LA County Dept. of Public Health Public Pool Inspection Guide (CCR Title 22; LACC Title 11)',
  },
];

/** @type {JurisdictionRule[]} */
const CALIFORNIA = [
  {
    id: 'us-ca/state-adu-jadu-str',
    jurisdiction: CA_STATE,
    categoryKeys: ['adu'],
    effect: 'require',
    summary: 'California state law bars JADUs from short-term rentals (>30 days required eff. Jan 1, 2026) and lets local agencies prohibit ADU rentals of 30 days or less (Gov. Code §§ 66315, 66323(e), 66333(g)).',
    requirements: ['JADUs must be rented for longer than 30 days; check city/county ADU short-term rental restrictions (CA Gov. Code §§ 66315, 66333)'],
    params: { minRentalDaysWhenRestricted: 31 },
    verified: true,
    verifiedAt: VERIFIED_AT,
    sourceUrl: 'https://www.hcd.ca.gov/sites/default/files/docs/policy-and-research/adu-handbook-update.pdf',
    quote: 'JADUs cannot be used as short-term rentals and, if rented, must be rented for longer than 30 days (Gov. Code, § 66333, subd. (g).)',
    sourceRef: 'California HCD ADU Handbook Update (Gov. Code §§ 66315, 66323(e), 66333(g))',
  },
];

/** @type {JurisdictionRule[]} */
const GENERIC = CHECKLISTS.filter((c) => c.items.length > 0).map((c) => ({
  id: `generic/checklist/${c.key}`,
  jurisdiction: null,
  categoryKeys: [c.key],
  effect: /** @type {'require'} */ ('require'),
  summary: 'Everyspace requirement checklist for this kind of space (not a legal rule).',
  requirements: [...c.items],
  params: {},
  verified: false,
  verifiedAt: null,
  sourceUrl: null,
  quote: null,
  sourceRef: `everyspace-demo index.html:${c.line}`,
}));

/** @type {JurisdictionRule[]} */
export const JURISDICTIONS = [...LOS_ANGELES, ...LA_COUNTY, ...CALIFORNIA, ...GENERIC];

/**
 * Per-jurisdiction tax and permit fee defaults verified from official city/county pages.
 * @type {Array<{id:string, jurisdiction:{state?:string,county?:string,countyFips?:string,city?:string,unincorporated?:boolean}, taxRate:{status:'verified'|'unavailable', value:number|null, reason?:string, source?:string, sourceUrl?:string, quote?:string, verifiedAt?:string}, permitCentsPerYear:{status:'verified'|'unavailable', value:number|null, note?:string, reason?:string, source?:string, sourceUrl?:string, quote?:string, verifiedAt?:string}}>}
 */
export const JURISDICTION_DEFAULTS = [
  {
    id: 'us-ca-los-angeles',
    jurisdiction: LA,
    taxRate: {
      status: 'verified',
      value: 0.14,
      source: 'City of Los Angeles Office of Finance (LAMC § 21.7.3)',
      sourceUrl: 'https://finance.lacity.gov/transient-occupancy-tax-requirements',
      quote: 'current TOT tax rate in the City of Los Angeles is 14% and is applicable to all properties rented to transients.',
      verifiedAt: VERIFIED_AT,
    },
    permitCentsPerYear: {
      status: 'verified',
      value: 44100,
      note: 'Regular Home-Sharing base fee $441/yr (Ordinance 188,796, eff. Feb 23, 2026; subject to 10% GPMS surcharge eff. June 9, 2026 per Planning Fee Estimator); Extended Home-Sharing $883/yr; plus $3.42/night Per-Night Fee eff. Oct 29, 2026.',
      source: 'Los Angeles City Planning Ordinance No. 188,796 (LAMC § 19.01 T / § 15.5.1)',
      sourceUrl: 'https://planning.lacity.gov/odocument/1610be5a-24d8-4e94-8e35-3df61426141d/Ordinance_188796_with_Director_Memo.pdf',
      quote: 'Home-Sharing Application or Renewal (Section 12.22 A.32 .) $441',
      verifiedAt: VERIFIED_AT,
    },
  },
  {
    id: 'us-ca-los-county-uninc',
    jurisdiction: LA_COUNTY_UNINC,
    taxRate: {
      status: 'verified',
      value: 0.12,
      source: 'Los Angeles County Treasurer and Tax Collector (LACC Ch. 4.72)',
      sourceUrl: 'https://ttc.lacounty.gov/tot/',
      quote: 'property owners who use Online Hosting Platforms to rent lodging space, in unincorporated areas of the County are required to collect and remit a tax of 12% on Rent paid by Transient Guests.',
      verifiedAt: VERIFIED_AT,
    },
    permitCentsPerYear: {
      status: 'verified',
      value: 91400,
      note: 'Annual Short-Term Rentals Registration Certificate ($914/year under LACC § 7.96.040.C; Coastal Zones excluded pending LCP).',
      source: 'Los Angeles County STR Registration Ordinance (LACC § 7.96.040.C)',
      sourceUrl: 'https://ttc.lacounty.gov/wp-content/uploads/2024/05/Short-Term-Rental-Ordinance.pdf',
      quote: 'pay the annual Short-Term Rentals registration fee amount of nine hundred fourteen dollars ($914), payable to the Tax Collector.',
      verifiedAt: VERIFIED_AT,
    },
  },
];
