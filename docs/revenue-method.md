# Revenue method: estimation, validation, communication

Code: `core/revenue.js`, `core/optimizer.js`, `core/opportunities.js`, `core/regulatory.js`, data in `core/data/`. All deterministic pure functions with unit tests; no LLM computes a number.

## 1. What is estimated
One estimate per opportunity (a category on a specific property), then one optimized combination per owner goal. Existing assets (`basis` existing/setup) and investments (`permit`/`construction`) are reported separately.

## 2. Inputs (each is a `Sourced` value: value, tag, source, date, confidence)
| input | default source today | tag / confidence | owner can override |
|---|---|---|---|
| price per unit | `TYPICAL` table already in `everyspace-demo index.html:5298` (no citation) | estimated / 0.2 | yes -> owner-confirmed / 0.9 |
| units sold per month | occupancy assumptions already in `everyspace-demo index.html:17744-17790` (no citation) | estimated / 0.15 | yes |
| capacity units per month | arithmetic from the unit (30.4 nights; owner-set hours x days) | measured for nights/months; estimated for hourly | yes |
| bookings per month | units / typical booking length (assumption) | estimated / 0.15 | yes |
| platform fee | `PLATFORMS` table in `everyspace-demo index.html:5978` (`verified:false`) | estimated / 0.2 | yes |
| cleaning, utilities, insurance | none | unavailable | yes |
| occupancy tax rate, permit cost | `core/data/jurisdictions.js` verified rule params when present (`measured` / 0.9), else `unavailable` | measured / 0.9, or unavailable | yes |
| per-night regulatory fee | `core/data/jurisdictions.js` verified rule `perNightFeeCents` (e.g. LA City `$3.42`/night eff. Oct 29, 2026) | measured / 0.9 when verified | — (rule) |
| annual unit / night cap | `core/data/jurisdictions.js` verified rule (`120`/yr LA City Home-Sharing; `90`/yr un-hosted unincorporated LA County) | measured statutory ceiling when verified | owner-set volume is still capped at the legal limit |
| upfront cost | none | unavailable (0 only for `existing` basis with a note) | yes |
| seasonality | flat 1.0 x 12 (no data) | estimated / 0.1 | yes |

No comparable market data source is licensed or verified yet (`docs/data-availability.md`). Until one is, every default is labelled "Everyspace planning default (uncited)" and overall confidence cannot exceed **low**.

## 3. Formulas (monthly m = 1..12, s = seasonality multiplier)
| quantity | formula |
|---|---|
| uncapped units_m | `min(capacity, unitsPerMonth x volumeFactor x s_m)` |
| units_m (annual cap C from verified rule, if `sum(uncapped units_m) > C`) | `uncapped_units_m x (C / sum(uncapped units_m))` so total annual units sold never exceed C (preserving seasonality); otherwise `uncapped units_m` |
| gross_m | `round(priceCents x priceFactor x units_m)` |
| platform fee_m | `round(gross_m x platformFeeRate)` |
| cleaning_m | `round(cleaningCentsPerBooking x bookingsPerMonth x units_m / unitsPerMonth)` |
| tax + permit_m | `round(gross_m x taxRate) + round(permitCentsPerYear / 12) + round(perNightFeeCents x units_m)` |
| NOI_m | `gross_m - fee_m - cleaning_m - utilities - insurance - tax_permit_m` |
| per-year figures | sum of the 12 months; "per month" = year / 12 rounded |
| occupancy | `sum(units_m) / (12 x capacity)` |
| ROI | `NOI_year / upfront` (null if upfront = 0) |
| payback months | `upfront / (NOI_year / 12)`, 1 decimal (null if NOI <= 0 or upfront = 0) |

### Applying verified local rules (`core/revenue.js`, `core/regulatory.js`)
- **Verified rules only:** When an opportunity carries verified rules (`verified: true`), `defaultInputs` and `estimateOpportunity` replace unavailable or planning-default `taxRate` and `permitCentsPerYear` with the verified official figures (`tag: 'measured'`, official `source` and `sourceUrl`), charge verified flat `perNightFeeCents` per night sold inside `taxAndPermitCentsPerMonth`, and enforce any verified annual cap (`120` nights/yr City of LA Home-Sharing; `90` nights/yr unincorporated LA County un-hosted stays on `entire_home` / `apartment_unit`, while hosted `private_room` stays remain uncapped). Even if an owner enters a higher `unitsPerMonth`, nights sold per year never exceed a verified cap.
- **Unverified rules change no number:** Any rule with `verified: false` (such as unsettled R1/R-1 zoning for residential driveways, home storage, courts, or pools) leaves all rates, fees, caps, and volumes completely untouched.
- **Transparency on every estimate:** Each estimate returns `appliedLimits` with human-readable rule lines (e.g. `"Capped at 120 nights a year (City of Los Angeles)"`), `enforced` flag, affected scenarios, and source citations.
- **Numbers not turned into a dollar/cap adjustment:** Eligibility occupancy floors (`>6` mo/yr in LA City, `>=275` days/yr in LA County), per-booking min/max stay lengths (`1`–`30` nights), guest occupancy caps (`2/bed + 2`, max `12`), Extended Home-Sharing optional permits (`$883`), nuisance/party fines (`$100–$8,000`), residential filming lead times/hours (`3` business days, `7am–10pm`), DPH 3-unit pool exemption threshold, and conditional `10%` Auto Park POT / `$4.25/$1,000` business tax (`exempt` for local residents and `>=30`-day stays) depend on trip mix, compliance, or commercial status rather than a fixed annual rate or cap, so they remain surfaced in requirements without altering NOI.

### Legal net income (`core/legal-income.js`, 2026-12-18)
- **Short stays only:** the occupancy tax, registration and per-night fees and the night cap come from short-term rental rules (stays of 30 days or less: `maxStayDays <= 30`, `longTermMinDays`). They are applied only to a short-stay option (`stay: 'short'`, or a night/day/week unit), never to a 30+ day stay or a lease (`isShortStay`, `isShortStayRule` in `core/revenue.js`).
- **Stay-length options:** each living space rented by the night (entire home, private room, ADU, apartment unit) also gets "30+ day stays, furnished" (`<id>--30plus`) and "12-month lease" (`<id>--lease`), priced by the month. They conflict with each other and with the nightly option, and inherit every conflict of the base option with each of the other option's stay lengths too (a whole-home lease and a room lease at the same home are never selected together). No sourced monthly rent is on file (the `TYPICAL` monthly figures are uncited and HUD FMR is not recorded as usable here), so their price is `unavailable` until the owner enters it; a lease is 12 months a year (`LEASE_VOLUME`, estimated 0.15, time between tenants not included). The short-stay rules are set aside for them and the page says that rules for longer stays and leases (rent control, eviction protection, the state rent cap) are not on file.
- **Night cap per residence:** a verified annual night cap is a pool shared by every short-stay listing at the place: each capped option uses the nights one unit of it sells in the scenario being optimised (after its own cap; 2026-12-19: was always the baseline, which let the hopeful case sell 156 nights under a 120-night cap) from an optimizer resource `short-term nights a year (<place>)` whose capacity is the cap. Two listings whose nights together exceed it are not selected together.
- **Do you live here?** Where a verified rule requires the host's primary residence for short stays (City of Los Angeles home-sharing; unincorporated County STR registration), "No" makes those options `prohibited` with the rule's summary and source; "Yes" keeps them; not answered shows both cases (the "Yes" case drives the cards).
- **Who pays the occupancy tax:** decided only from rule text on file. The County's TOT page ("collect and remit a tax of 12% on Rent paid by Transient Guests", ttc.lacounty.gov/tot/) settles it as the guest's: shown, not subtracted (`taxPaidByGuest`). The City's text does not settle it: the tax is subtracted (the lower net is used) and the net if it is added on top of the price is reported, marked "to verify".
- **City registration fee:** `$441` base + the verified 10% surcharge (`permitSurchargeRate`) = `$485.10` a year. It is one registration per host per residence (the verified rule's requirement: "1 registration per person/unit"), so when an entire-home and a room listing at one home are both selected the fee is counted once (`sharedRegistrationCredit`, `registrationSharedByCategories`; ADUs and apartment units are separate units). That line is this repo's summary of the ordinance, not a verbatim quote: to verify against the ordinance text. For unincorporated County the rule text on file does not say whether one $914 registration covers several listings, so it is still charged per listing and marked "to verify".
- **Quick scan:** the Host Console quick scan (`estimate/quick-scan.js`) and the estimator both call `legalIncomeView` (core/legal-income.js), so they cannot disagree.
- **Unchecked place:** with no place of rules known the estimator headline says local rules were NOT applied; figures are not changed.
- **Rules applied, per figure (2026-12-19):** every ranked row carries `rulesApplied` (`figureRulesApplied`): true only when the place of rules is resolved (looked up with a city or "unincorporated", or chosen by the owner) and the option's rules are known and include a verified rule of that place. It is false for "somewhere else", a place with no rules on file, a state-and-county-only lookup with no place chosen, 30+ day stays and leases, and options with no local rule on file (a pool, a garage). Wherever a figure with `rulesApplied` false is shown (estimator headline, cards and ranking; Host Console quick scan; the assistant's "Your estimate put it at…"), a warning is shown next to it (three states below). A looked-up jurisdiction with only a state and county does not block the owner's chosen place (it must not contradict the state or county).
- **Three states, never mixed up (2026-12-19):** `rulesApplied` stays strict. Each row also carries `rulesCoverage` (`'full'` or `'none'`) and `uncheckedReason`: `'not_checked'` (no place known, or no verified rules on file for it), `'long_stay'` (30+ day stays and leases: their rules are not on file) or `'no_rule_on_file'` (the place's verified rules are on file but none covers this use, such as a backyard). A combined figure (the best combination, either residence case) carries `coverage = { rulesCoverage: 'none' | 'partial' | 'full', uncovered, places }` (`coverageOf`). NOT CHECKED (`none`: no place, "somewhere else", an unsupported place, or nothing in the combination checked, such as a lease alone): the red "Local rules were NOT applied" callout and the struck-through figure. PARTLY CHECKED (`partial`): no strike-through and no red wording; an amber note under the figure, "Short-term rental rules for <place> are applied. No local rule is on file for: <uses> — check before renting."; ranking rows get an amber "No rule on file" chip, lease rows keep "Lease rules not on file". FULLY CHECKED (`full`): no warning. The Host Console quick scan (`income.rulesCoverage`, `income.uncovered`, per idea `uncheckedReason`) and the assistant ("no local rule is on file for this use") follow the same three states.
- **What a link carries (estimator -> Host Console, `core/handover.js`):** a link is untrusted text. It carries, per option, only the owner's own price, volume (units a month, busy and quiet months) and own running costs (`CARRIED_KEYS`), each strictly checked (finite, not negative, a sane maximum, whole cents for money; seasonality 12 values averaging 1). Taxes, registration and listing-site fees and the time available are never taken from a link, so a link cannot zero or change a verified deduction. Each field is accepted or refused on its own, and the Host Console names every typed number carried ("please confirm") and every one not carried, with the reason. The `ideas=` part carries option keys and names only: no figure from a link is ever shown; the Host Console works each figure out itself.
- **Not available, never $0:** an estimate whose figures are not finite (inputs so large the sums overflow) is `notAvailable`: no figure, said in words. A cost the owner entered that cannot be used (a cleaning cost with no booking count) and costs not entered are listed as "not included" with the reason, in the estimator breakdown and in the Host Console.
- **Monthly rounding of the registration fee (kept):** the fee is charged as `round(fee / 12)` each month (section 3), so a year sums to $485.16 for the City's $485.10 and $914.04 for the County's $914.00. This is the documented formula, frozen in `core/tests/fixtures/revenue-golden.json` and asserted in `legal-income.test.mjs`; the deduction shown is the amount actually subtracted, so gross less the listed deductions is the net to the cent. The 6 and 4 cents a year are within the monthly whole-cent rounding the whole model uses.
- **Ranking:** `rankOptions` lists every option by baseline net income a year (estimated first, then options waiting for an owner number, then options not permitted), each with gross, every deduction with its source, the cap, the confidence label and which inputs are planning defaults.
- **No place known (owner typed the details):** the page asks which verified rules apply (City of Los Angeles, unincorporated County, or somewhere else); a looked-up place is never replaced.

## 4. Scenarios (`core/data/scenarios.js`; modelling assumptions, not market data)
| spread set | when used | conservative (price, volume) | baseline | optimistic |
|---|---|---|---|---|
| uncalibrated | price or volume is a planning default | 0.85, 0.60 | 1, 1 | 1.10, 1.30 |
| owner-history | price and volume are both owner-confirmed | 0.95, 0.85 | 1, 1 | 1.05, 1.15 |

## 5. Missing data
| case | behaviour |
|---|---|
| price or volume unavailable | estimate is `available: false`, no number shown, the input is listed under `missing` |
| a cost input unavailable | excluded from the math, listed as "not included", confidence capped at 0.3 |
| cleaning cost entered but bookings per month unavailable | the cleaning cost cannot be applied and no booking count is ever guessed. `bookingsPerMonth` stays in `missing` with the note "cleaning cost entered but number of bookings unknown, so cleaning is not included"; the estimate carries `notIncluded: [{key: 'cleaningCentsPerBooking', reason}]` for the page to show; confidence stays capped at 0.3 |
| verified rule prohibits the use (e.g. non-qualifying or County ADU short-term stay, tent/vehicle stay, HOA ban) | estimate is `available: false` (`scenarios: null`, `perUnit: null`); no earnings number is offered, and the estimate reports `prohibited: {ruleId, reason, source, sourceUrl}` and an entry in `appliedLimits`; `optimizer.js` rejects it with that reason and source |
| regulatory status unknown or rule unverified | shown as "check local rules"; not selected by the optimizer unless the owner allows it; confidence capped at 0.3 (a cap, not zero: the owner's own price and volume still count) |

## 6. Confidence
`confidence = min(price, volume, evidence, feasibility)`, then the caps:
- A feasibility status of `unknown` does not enter the minimum (it is not zero confidence in the owner's numbers); the 0.3 regulatory cap in §5 applies instead. A known status contributes its own confidence.
- Missing cost inputs and unknown or unverified local rules cap at **0.3** (§5).
- Capped at **0.6** ("medium") while any revenue-driving input is still a planning default: the platform fee, occupancy-tax rate, permit cost or capacity ceiling not owner-confirmed or verified, or, for nightly and hourly categories, seasonality that is still the flat default.
- **"High" requires every revenue-driving input to be owner-confirmed or verified** (and price, volume, evidence and feasibility at or above 0.75).

Labels: low < 0.4 <= medium < 0.75 <= high.

## 7. Optimization (most profitable feasible combination, not a sum)
Exhaustive search over subsets (max 20 opportunities). A subset is feasible when: no pair is in `conflictsWith`; summed `resourceUse` fits `resourceCapacity`; every member passes the owner constraints (effort, privacy, no strangers in home, excluded categories, regulatory status); and the **combined** start-up cost of the whole set is at most the owner's `maxUpfrontCents`. An opportunity whose start-up cost is unknown is left out when a maximum is set ("Start-up cost unknown: enter it to include this under your budget"). Ties break on higher confidence, then fewer opportunities, then ids alphabetically.
| goal | objective |
|---|---|
| max_net_income | highest NOI per year |
| min_upfront | highest first-year net cash (`NOI_year - upfront`) |
| min_effort | only opportunities with effort <= 2 (or `maxEffort`), then highest NOI |
| privacy | only privacy impact <= 1 and no strangers in the home, then highest NOI |
| fastest_payback | lowest combined payback months, then highest NOI |
The result reports `eligibleIds` (opportunities that passed every owner, rule and investment filter, before conflicts, shared-resource capacity and the combined budget) and `naiveSumNoiCentsPerYear`, the sum over exactly that set. The two totals therefore differ only because of conflicts, capacity and budget. When the eligible set equals the selected set the page shows no "adding everything up" sentence.

### Several identical units (2026-11-27)
An opportunity may carry `quantity` (integer >= 1, default 1): several apartments offered the same way, or several parking spaces. The inputs (price, volume, per-booking costs, per-unit fixed costs such as utilities, insurance, permit and start-up cost) describe ONE unit; the estimate computes one unit exactly as before (`perUnit`) and the totals (`scenarios`) are `quantity` times it, in integer cents with no extra rounding. The optimizer uses the totals and counts shared-resource use as `resourceUse x quantity`; `summarize` and the optimizer report a `lines` entry per selection with the one-unit and the total figures. Occupancy, ROI and payback are ratios and do not change. This assumes each unit performs like the others: no vacancy correlation between units and no market saturation (the 6th unit does not rent for less than the 1st) is modelled. With quantity 1 every number is identical to the single-unit model (checked against a frozen set of 80 estimates, `core/tests/fixtures/revenue-golden.json`).

## 8. Communication rules (estimator UI)
Show three scenarios side by side; show every input with its source tag and an edit control; show what is not included; show confidence in words; never show a single headline number without its range; never say "you will earn".

## 9. Validation plan (Phase 4, not built)
Compare projections with actual `revenue_entries` per space after 3, 6, 12 months from consenting hosts; report median absolute percentage error per category and whether actuals fell inside the conservative-optimistic band; recalibrate defaults only from authorised, aggregated host data (minimum cohort size before any aggregate is used).

**Verified:** the default tables exist in the repo and are uncited (`docs/audit/integrations-booking.md`). **Assumptions:** scenario spreads, effort and privacy scores. **Recommendation:** license one market-data source per category only after owner approval (`docs/costs.md`).

## 10. Feasibility (the default page; `?feasible=0` for the older page)

`core/feasibility.js`, used by `core/legal-income.js` `legalIncomeView(..., { feasibility })`. Before any option counts, it gets:

- **Rules**: `allowed` only when a verified local rule was applied to the figure and allows the use; `not_allowed`; otherwise
  `not_on_file` (no rule for the place, a rule that does not reach this use, an unverified rule, or a 30+ day stay or lease, whose rules
  are not on file).
- **Physical fit**, from the records and measured outlines only: one home on the lot for "entire home"; two or more bedrooms for a
  private room; a back yard of at least the assumed 200 sq ft for yard uses; a driveway of at least one assumed 153 sq ft stall, a
  garage or parking spaces for parking. A feature not on file is `not_known`, never assumed. On a lot with two or more homes,
  "entire home" is not offered, the bedrooms on file are the building's total, and yard, parking, pool and garage are treated as
  shared until the owner says otherwise. An owner of ONE unit (view `condo`) is asked for their unit's own facts; the building's
  totals are not shown as the unit's; their own unit can be rented whole.
- **Conflicts**: options that cannot run together are never added up (the optimizer picks one).
- **Costs**: listed as on file, assumed, or not included.
- **Demand evidence**: listed supply from Inside Airbnb (count of similar active listings and median reviews in the last 12 months),
  stated as a proxy, never as occupancy. Short-stay listings speak only for nightly options, monthly-stay listings only for 30+ day
  stays; nothing speaks for a 12-month lease.

Only `allowed` + `fits` + a figure counts in the **realistic net** headline. The gross potential (every option with a figure) is shown
apart and is not income to count on. The two size thresholds are Everyspace planning assumptions, shown and adjustable.

**Sourced prices** (`core/sourced-prices.js`): nightly options use the median Inside Airbnb listed asking price of similar listings
(same room type and bedroom count, the nearest neighbourhood within 5 km with 10 or more listings, else area-wide) as the price input;
30+ day stays use the separate monthly-stay table (minimum stay of 30 nights or more) times 30 nights. Each adjustment is written out on
the page; the middle half of listed prices is the uncertainty range. Occupancy stays a labelled assumption. The owner's own number
always wins. ADUs are compared with host-labelled "Entire guesthouse" / "Entire guest suite" listings, with a caveat: Inside Airbnb
has no ADU field.

**Area rent beside a 12-month lease: a benchmark, not a price** (`core/lease-prices.js`, `core/price-inputs.js`; changed 2026-12-19 after
an outside review): beside a lease of a whole home (a house, an ADU from its own county record, or one unit with the bedrooms the owner
gave for THAT unit) the page shows HUD's FY2027 Fair Market Rent for the Los Angeles metro area for that bedroom count
(`core/data/hud-fmr-la.js`; public domain), labelled "benchmark only". It is HUD's 40th-percentile GROSS rent (rent plus utilities a
tenant pays) for the whole metro, not a prediction for this home and not the host's net, so it is used in no figure, ranking or total: a
lease shows a figure only once the owner enters their rent. Shown only for a parcel verified to be in Los Angeles County (county FIPS
06037 and a county parcel on file). Never for a room, for 5+ bedrooms, or for a building total (a building's bedrooms are never one
apartment's, even when the owner confirmed the total).

Outside Los Angeles County the same kind of benchmark is shown beside the lease of a whole house, from HUD's Small Area Fair Market Rent for
the home's ZIP code: the answer "Your spaces" already asked for (`core/providers/hud-safmr.js`), no request of its own. Only for a parcel
verified to be in a county and only for the ZIP of the address the lookup itself gave, never a typed one. Not when the
rent row is from the Los Angeles metro table, which lists ZIP codes that cross the county line. The bedroom count is the one "Your spaces" uses
(`core/house-bedrooms.js`): the owner's, else the record's, else an assumed 3, and the line says when it is assumed. Never for commercial property. It too is in no figure, ranking or
total. No HUD answer, or `?spaces=0`: nothing is shown. The 30+ day furnished stay has no HUD figure anywhere.

**Commercial comparison for garage storage** (`core/commercial-prices.js`): Public Storage's 2025 Form 10-K, Los Angeles same-store
market (or, in a county that another market's named city is in, that market's row), realized rent per occupied sq ft (the price when rented), times the garage area on file; weekly prices spread a month over 52/12
weeks. Occupancy is the estimator's own assumption, applied once: the filing's per-available-sq-ft figure already counts empty space, so it
is not used as a lower price. Every scenario's gross is capped at the occupied-space rent for that area all year (`capGross` in
`core/legal-income.js`; what is cut from the gross is cut from the net in full). Only for a parcel verified to be in Los Angeles County or one of those counties.
Price uncertainty for any sourced range is shown at the baseline volume, scaled by price alone (no scenario multipliers on top). No residential discount is sourced, so none is applied, and the page says a home garage would
likely rent for less. Other space kinds keep the planning default, labelled "Default assumption: no reusable local price source found"
(docs/data-sources.md lists what was checked).

**Property identity** (`core/property-identity.js`, `core/identity-profile.js`): every address is first resolved to one LA County
assessor parcel (or a list to choose from, or a plain reason); the rules city is the record's tax-rate city; the lot area is the record's
stored outline area; a second, smaller living-area record on a one- or two-home lot is a POSSIBLE ADU (`estimated`, confidence 0.4):
the lot is then a house plus an ADU (one main home; main-home bedrooms = record total less the second record's), and the ADU option is
`not_known` until the owner confirms it. A parcel with 2+ homes always asks "whole property or one unit?" before any figure.
