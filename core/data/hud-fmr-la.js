// @ts-check
// HUD Fair Market Rents, FY2027, for Los Angeles County (one row). U.S. federal government work: public domain in the United States.
// Copied (values unchanged) from the HUD row another Everyspace-family project keeps on file, which was pulled from HUD's official FMR API
// (https://www.huduser.gov/hudapi/public/fmr/statedata/CA?year=2027) on 2026-11-16. Effective 2026-10-01 (Federal Register 2026-17891).
// What an FMR is: HUD's estimate of the 40th-percentile GROSS rent (rent plus tenant-paid utilities) of standard-quality units across the
// whole Los Angeles-Long Beach-Glendale HUD Metro FMR Area, set for housing-voucher payment standards. It is NOT a market asking rent and
// NOT a prediction for any one home. HUD uses ZIP-level Small Area FMRs in this metro; the figures below are the metro-wide FMR.

export const HUD_FMR_LA = Object.freeze({
  dataset: 'HUD Fair Market Rents FY2027',
  publisher: 'U.S. Department of Housing and Urban Development, Office of Policy Development and Research',
  area: 'Los Angeles-Long Beach-Glendale, CA HUD Metro FMR Area',
  countyFips: '06037',
  fiscalYear: 2027,
  effective: '2026-10-01',
  retrieved: '2026-11-16',
  sourceUrl: 'https://www.huduser.gov/portal/datasets/fmr.html',
  apiUrl: 'https://www.huduser.gov/hudapi/public/fmr/statedata/CA?year=2027',
  licence: 'U.S. federal government work (public domain in the United States)',
  smallAreaFmrMetro: true,
  /** dollars a month, by bedrooms (0 = studio) */
  monthlyDollars: Object.freeze({ 0: 2151, 1: 2402, 2: 2964, 3: 3760, 4: 4208 }),
});
