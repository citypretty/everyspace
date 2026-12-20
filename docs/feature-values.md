# What comparable listings ask: method, limits, refresh

**Status (2026-12-20): not published.** The table this describes is not in the repository and nothing shows it by default (private testing only: `docs/listed-prices-private-testing.md`). The findings below describe the table as built and are kept as a record.

Written 2026-11-30. Code: `core/airbnb-amenities.js` (the method), `scripts/build-feature-values.mjs` (builds the table), `core/data/feature-values-la.js` (the table, generated), `core/value-cards.js` (the cards and their words), `scripts/refresh-feature-values.mjs` and `.github/workflows/refresh-feature-values.yml` (the refresh).

## What a card says, and what it does not
"Houses like yours with a private pool ask about 24% more a night (roughly 16% to 33%)."

- It compares Airbnb listings **with** an amenity against listings **without** it, of the same kind (house, or condo/apartment), in the same neighbourhood, with the same number of bedrooms, allowing for bathrooms and how many it sleeps.
- It is about **asking** rates on a listing page, not what guests paid.
- It is **not** an estimate of what adding the amenity would earn. Listings with a pool differ from listings without one in ways the data cannot see (size, finish, photos, the host). The range is widened to allow for that, but it cannot remove it.
- It leaves out what the amenity costs to buy, install, insure and run.

## Method
1. **Data.** Inside Airbnb, Los Angeles (the county: City of LA, other cities, unincorporated areas), CC BY 4.0. Entire homes only, with an asking rate from $20 to $2,000, 0 to 8 bedrooms, a position, and a sleeps count. 43,781 rows read, 26,178 used in the 2026-09-14 snapshot. Only derived figures are stored; no listing, id or host appears anywhere in the repository.
2. **One figure per kind and size band**: 0 to 2 bedrooms, 3 bedrooms, 4 to 8 bedrooms. Nothing is pooled across sizes, because the same amenity goes with different amounts at different sizes (a hot tub: about 16% among small houses, about 6% among 3-bedroom ones).
3. **The comparison** is a regression of the log of the asking rate on one yes/no column per amenity, plus bathrooms and the log of sleeps, with each neighbourhood-and-bedroom group's average taken out. Standard errors allow for listings in one neighbourhood being alike (clustered by neighbourhood).
4. **True percentages.** A coefficient b in log points is shown as exp(b) − 1. (0.188 log points is 20.7% more, not 18.8%.)
5. **The range allows for what the comparison cannot see.** Ten amenities that cannot move a nightly rate (hair dryer, coffee maker, iron, hangers, first aid kit, extra pillows, wine glasses, books, board games, baking sheet) are put through the same regression. They should come out at zero. They do not: among houses "books" came out at +6.3 and "hangers" at −6.8. Their root-mean-square in a band is that band's **noise** (2.9 points for 3-bedroom houses, 4.9 for small houses, 6.3 for small units). Every amenity's standard error is widened to √(se² + noise²) before the range is made.
6. **Clear or not.** An amenity gets a card only when the low end of its widened range is above zero. The rest are named in one line, "No clear difference in asking rates: …", so a host is told that too.
7. **Units get no figure for hot tub, pool, sauna or gym.** In a condo these are nearly always the building's (2,363 unit listings say "pool", 28 say "private").
8. **Dollars** appear only from (a) the host's own nightly rate, or (b) the median asking rate for that kind and bedroom count in the address's own neighbourhood, when it has at least 10 such listings. The table has no neighbourhood outlines, so "own" means the neighbourhood whose middle is nearest, within 5 km. A neighbourhood further away is never borrowed: a first version did that and gave a Mid-City house the Beverly Grove rate ($1,351 a night for 5 bedrooms). Otherwise the card is the percentage alone. There is no county-wide rate: for 3-bedroom houses the neighbourhood medians run from $194 to $938.
9. **A yearly figure** appears only when the host gives their own booked nights: the per-night range times those nights. Inside Airbnb's modelled nights (made from review counts) are not used anywhere.

## What is clear in the 2026-09-14 snapshot
| Kind, size | Amenity | Asks about | Range |
|---|---|---|---|
| Houses, 0 to 2 bedrooms | Hot tub | 15.7% more | 3.9% to 28.8% |
| | Private pool | 14.6% | 2.6% to 28.1% |
| | Sauna | 14.3% | 1.4% to 28.9% |
| Houses, 3 bedrooms | Private pool | 24.3% | 15.8% to 33.3% |
| | Fire pit | 7.1% | 0.5% to 14.2% |
| | Private backyard | 6.7% | 0.1% to 13.8% |
| Houses, 4 to 8 bedrooms | Private pool | 23.5% | 14.3% to 33.4% |
| | Sauna | 11.4% | 1.7% to 21.9% |
| | BBQ grill | 9.9% | 2.3% to 18.1% |
| Units, 3 bedrooms | Indoor fireplace | 21.7% | 0.9% to 46.8% |

Everything else (47 of 57 figures) shows no clear difference. No amenity is clear for units with 0 to 2 bedrooms, and units with 4 or more bedrooms are too few for any figure.

## Limits a reader should know
- **The pool figures are the solid ones.** Their ranges stay well above zero at every house size.
- **Figures whose range starts under 3% are fragile**: fire pit, private backyard, BBQ grill, the saunas, and the unit fireplace (608 listings). With 57 figures tested, one or two would pass the "clear" rule by chance alone. Treat them as "possibly", not "probably".
- Houses with a hot tub also sleep more (7.6 against 5.2), have more bathrooms (3.06 against 1.78), and 64% of them also have a pool. The comparison allows for bedrooms, bathrooms and sleeps but there is no floor area in the data.
- Amenities are whatever the host ticked. "Pool" on a house is taken as the house's own.
- The data is collected from Airbnb's public pages by a third party (Inside Airbnb), not supplied by Airbnb. Whether Everyspace should show figures derived from it is the owner's decision.
- Los Angeles County only. An address elsewhere gets no card.

## Checked independently
The table was recalculated from the same file by a separate Python program written from the method description, not from the JavaScript. Coefficients, standard errors, noise and ranges agree to four decimals for every house band and every unit band (2026-11-30). `core/tests/value-cards.test.mjs` pins a few of those figures for the 2026-09-14 snapshot.

## Refresh
- Inside Airbnb publishes a new Los Angeles snapshot about four times a year. "Up to date" therefore means "within a month of the newest snapshot", not live.
- `node scripts/refresh-feature-values.mjs` reads the newest snapshot date from the "Get the data" page (or `SNAPSHOT_DATE`), and if it is newer than the table's, downloads the listings to a temporary folder, rebuilds the table, runs its tests and prints a before/after list. `--file` and `--snapshot` use a file already on disk; `--force` rebuilds the same snapshot after a change of method.
- It refuses to write a table when fewer than 20,000 listings are usable, when a figure that was clear moved by more than 10 points or lost its figure, when a band's noise is above 10 points, or when the tests fail. A person looks first.
- `.github/workflows/refresh-feature-values.yml` runs it on the first of each month and on request, and opens a pull request with that list when the table changed. It never pushes to main. For it to open pull requests the repository setting "Allow GitHub Actions to create and approve pull requests" must be on.
- **Not run for real yet:** finding the date on the live page and downloading with Node (the build machine could reach the data host only through a proxy Node's fetch does not use). Rebuilding from the downloaded 2026-09-14 file reproduces the committed table exactly.
- What does change at once, without any refresh: dollars from the host's own rate, and a yearly figure from their own booked nights.
