# Listed asking prices (Inside Airbnb aggregates): off by default, private testing only

**Status (2026-12-20):** listed asking prices are **switched off** in the estimator, the Host Console (including its quick scan) and the hand-off summary. They stay off while Inside Airbnb is asked whether publishing statistics derived from its data (neighbourhood-level percentiles) conflicts with its community guidelines. The data licence itself (CC BY 4.0, which permits commercial use with attribution) is recorded in `docs/data-sources.md` and `docs/comparables.md` and is unchanged.

## What "off" means

- The estimator and the Host Console never request the aggregate file, never show the "Listed asking prices nearby" card, the "Listed asking price" labels or the Inside Airbnb price attribution. Prices are the page's own labelled planning defaults, as they were before sourced prices existed.
- The aggregate file `core/data/asking-prices-la.js` is **not in the repository** and is listed in `.gitignore`, so new releases do not contain it. (It remains in earlier commits of the git history.)
- The script that builds the file, `scripts/build-asking-prices.mjs`, contains no data and stays.
- The separate amenity comparisons (`core/data/feature-values-la.js`, "What comparable listings ask") are not covered by this switch and are unchanged.

## Turning it on for private testing

1. Put a copy of the aggregate file (built with `node scripts/build-asking-prices.mjs <listings.csv.gz> <YYYY-MM-DD>`, or kept privately) at `core/data/asking-prices-la.js` in your local checkout. Git ignores it. Never commit or publish it.
2. Open the estimator or the Host Console with `?listed=insideairbnb` (the estimator also needs feasibility on, which it is by default).
3. If you opt in without the file, the page says "Listed prices are not available in this build" and otherwise behaves as if the switch were off. Nothing errors.

`?listed=0` is still accepted and is the same as leaving the switch out.

## Before it can come back on by default

Inside Airbnb's answer about publishing derived neighbourhood-level statistics, recorded here with its date; then restore the file to the build and flip `ON_BY_DEFAULT.listed` in `core/url-switches.js`.
