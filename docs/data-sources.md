# Data sources and credits

## Inside Airbnb (Los Angeles)
- **Source:** Inside Airbnb, <https://insideairbnb.com/get-the-data/>, Los Angeles snapshot 2026-09-14 (`listings.csv.gz`, downloaded once on 2026-12-19; the file itself is not in this repository).
- **Licence (read on the site 2026-12-19):** "available to download and use under the Creative Commons Attribution 4.0 International (CC BY 4.0) licence." Data policies page: <https://insideairbnb.com/data-policies/>. Licence text: <https://creativecommons.org/licenses/by/4.0/>.
- **Attribution required there:** credit Inside Airbnb as the source and clearly identify it as the data source; attribution does not imply that Inside Airbnb endorses the findings; do not call the data "free data" (say publicly available).
- **Community guidelines we follow:** only take the data you need (the listings file only); no scraping of the site; do not republish the data (only aggregates of 10 or more listings are kept here: counts and percentiles); download once, not on every run; do good with the data.
- **What we changed:** summarised (median and quartiles of listed nightly prices, counts, a listing-activity proxy) per neighbourhood x room type x bedroom count, after dropping rows by the rules in `core/asking-prices.js`. Inside Airbnb's own analysis is not used.
- **What the figures are not:** listed prices are what hosts ask, not what guests paid, not earnings, and they say nothing certain about occupancy. The activity proxy (reviews in the last 12 months, days still open on the calendar) is not occupancy.
- **Where it appears:** `core/data/asking-prices-la.js` (built by `scripts/build-asking-prices.mjs`), `core/data/feature-values-la.js` (amenity comparisons), the "Listed asking prices nearby" card (only with `?listed=insideairbnb`), and the estimator page footer.
