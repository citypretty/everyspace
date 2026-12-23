# Similar properties module (brief 7.3)

Code: `core/comparables/` (pure, no dependencies beyond `distanceM` from `core/geometry.js`; it fetches nothing). Tests: `core/tests/comparables-*.test.mjs`. Sample data in `core/comparables/fixtures/` is invented. Nothing in the app calls this yet. `docs/comparables.md` is the separate, earlier note on data vendors.

## Call

```js
import { findComparables, summarize } from '../core/comparables/index.js';
const found = findComparables(subject, candidates, { now: '2026-01-15T00:00:00Z' });
const { asking_price, booked_price, assumed_occupancy, real_income } = summarize(found);
// each one is { envelope, details }
```

## Inputs

`subject` and each candidate:

| field | meaning | subject |
|---|---|---|
| `id` | text, compared without case or outer spaces; a candidate with the subject's id is left out | optional |
| `location` | `{lat, lng}`, latitude within ±90, longitude within ±180 | required |
| `address` | used to spot the same home listed twice | optional |
| `propertyType` | `house`, `townhouse`, `apartment`, `condo`, `guesthouse`, `adu`, other text | required |
| `bedrooms` | number | required |
| `stayType` | `nightly` or `monthly` | required |
| `neighborhood`, `sizeSqft`, `amenities[]`, `guests` | | optional |
| `season` | any label, used the same way on both sides | optional |
| `rules` | `{shortTermRental: 'allowed' \| 'not_allowed' \| 'permit_required', hasPermit?}` | optional |
| `dataQuality` | 0 to 1, candidates only | n/a |

Candidate `observations[]`: `{kind, value, unit, currency, stayType, season?, observedAt?, source: {name, type, id?, title?, url?, license?, fetched_at?}}`.

| kind | what it is | unit | status when summarized |
|---|---|---|---|
| `asking_price` | what a host asks | `per_night` or `per_month` (must match stay type) | `estimated` |
| `booked_price` | what a guest paid | same | `estimated` |
| `assumed_occupancy` | an assumption, 0 to 1 | `fraction` | `assumed` |
| `real_income` | money actually received | `per_month` | `estimated` |

`source.type`: `owner_provided`, `host_booking`, `licensed`, `public_official`, `fixture`. A figure with no allowed source is not used. `fixture` (invented data) is refused unless `options.allowFixtures === true`. Inside Airbnb is refused by name, however it is punctuated. The module cannot check that a source is truthful or licensed: the caller is responsible for that.

Options: `now` (required), `maxDistanceM` 8000, `maxAgeDays` 730, `minScore` 0.35, `maxComparables` 20, `allowFixtures` false. The numbers are our own search settings, not measured values. A setting that is not a finite number in range throws a `TypeError`.

## The same home twice

Records that share an address, or share coordinates (to about 1 m), size and bedrooms, are one home: only the best-ranked one is kept and counted toward the minimum of 3. A record matching the subject that way is the subject itself. Two identical units in one building at the same coordinates are therefore counted once.

## Outputs

Every output is `{ envelope, details }`. `envelope` is exactly `cp-contract/1.0` (`validateEnvelope` checks it): no extra keys; `scope` is `{description, bbox}` (`bbox` is always `null`); `sources` are `{id, title, url, license, fetched_at}` (an unstated licence is `unclear`); `error` is `null` or `{code, message, retryable}`. The only error today is `MIXED_CURRENCY`.

`confidence` is `high` (score 0.6 or more), `medium` (0.35 or more) or `low`. The cut-offs are our own. The score itself is `details.confidence_score`.

- `findComparables`: `result.value` = number of comparables; `details.comparables[]` = ranked, each with `score`, `match`, `coverage`, `distanceM`, `factors[]` (`score` and `note`, `null` when unknown) and the figures used and refused; `details.excluded[]` = who was left out and why.
- `summarize`: four of them. `result.value` = median, `uncertainty.low`/`high` = middle half, `details.min`/`max`. `data_as_of` = the oldest date used (`null` if any figure is undated).

Status: `unavailable` (fewer than 3 comparables for that figure, or a required input missing: see `missing_inputs`), `unsupported` (short stays not allowed, or mixed currencies), `requires_authorization` (permit needed and not held). Nothing here is ever `verified`.

## How it decides

- Score: weighted similarity (distance .24, type .14, bedrooms .14, size .10, neighborhood .08, amenities .08, guests .07, season .05, local rules .05, data quality .05) over the factors both sides state, then scaled by how much is known. The weights are our own judgement and have not been validated against bookings.
- Hard filters, not scores: stay length, a different season, age, distance, currency, short stays not allowed at the candidate.
- Confidence score (0 to 0.9) falls with fewer comparables, greater distance, older figures, lower data quality and weaker similarity. It is a ranking aid, not a probability. For `findComparables` it is the mean similarity (0 with fewer than 3).

## How the money engine could use it

Not wired: the money engine belongs to the other team. A safe way:

1. Offer `booked_price` (first choice) or `asking_price` (labelled) as a *suggested* price input for nightly or monthly options, with the range, sources and confidence shown. The owner's own number still wins.
2. Convert units there: `value` is in whole currency units as supplied (the engine uses cents). Supply cents in, or multiply on the way out; do one, not both.
3. Keep `assumed_occupancy` an assumption and `real_income` a comparison only. Do not multiply an asking price by someone's occupancy and call it income.
4. Treat any status other than `estimated`/`assumed` as "no figure".

## What could feed it today

Can:
- **Owner-provided rates**: what the owner asks for their own places, or comparable rates they typed in and have the right to use (`owner_provided`). The app has `pricing_rules` (asking, in cents).
- **The host's own bookings**: `reservations.payout_cents` and `revenue_entries` hold amounts the host recorded or imported (`host_booking`). Good for `real_income` and, when nights are known, `booked_price`. Useful only for that host's *other* similar homes: three are needed, and most hosts have fewer. Pooling hosts' bookings would need their consent, a minimum group size and a privacy review. None of that exists. Calendar (iCal) imports carry no price.

Cannot:
- **Inside Airbnb**: switched off. Never used here.
- **Scraping rental sites**: against their terms.
- **AirDNA, Key Data, PriceLabs, Mashvisor, AllTheRooms**: paid, or their terms restrict showing the figures (`docs/comparables.md`, checked 2026-11-29). Would need an owner decision.
- **HUD Fair Market Rent**: free and public, but an area-wide rent figure, not a comparable home. Keep it as the separate benchmark it already is.

So today there is **no free market-wide source**. For most addresses the honest answer will be `unavailable`.
