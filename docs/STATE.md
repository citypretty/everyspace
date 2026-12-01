# Everyspace STATE (rewritten each phase; max ~150 lines)

Updated 2026-11-30. Read this first. Detail lives in the files named here.

## Where things stand
| work | status | where |
|---|---|---|
| Demo split into its own repository | done, live | `milessilverman/everyspace-demo`, https://milessilverman.github.io/everyspace-demo/ |
| Homepage = address input that starts the property flow | done, live | `index.html` + `home.css` + `assets/home-lot-map.svg` ("Lot Map" design, PR #22, built by a second agent); the estimator and `404.html` share its look (PR #23) |
| Site audit, fixes, browser tests (Part 2) | done on branch | `claude/part2-site-audit`, findings in `docs/audit.md` |
| Property-data providers, yard split, profile storage, accuracy run | done on branch (keyless path) | `claude/trusting-cannon-yynabw`; `docs/property-data.md`, `docs/phase1-accuracy.md` |
| Property-data wired into the homepage flow | done on branch (keyless path) | same branch; LA County addresses use the county locator, assessor and building outlines first, earlier lookup as fallback; address suggestions from the county service, each house-numbered one checked against the county's address matcher (its suggest call offers numbers that do not exist) |
| Owner-first property screen, fast lookups, progress bar, nationwide autofill; City Pretty and StreetForge methods reused | done on branch | `estimate/`, `core/{roof,transit,building-size}.js`, `core/providers/{overture-buildings,parcel-registry,county-lookup,photon-address}.js`; `docs/audit/reuse-*.md`, `docs/zillow.md` |
| Two-page flow (property, then Next to earnings), remodeled year, usable yard, satellite view with adjustable outlines, yards from street lines | done on branch | `estimate/{app,lot-map,county-path}.js`, `core/{measure,usable-yard,street-ref,aerial,lot-estimate}.js`, `core/providers/{overture-roads,naip-aerial}.js`; measurements in `docs/yard-accuracy.md` |
| Condos and apartment buildings: unit picker, "What do you own here?", condo and building fact lists, earnings by quantity | done on branch | `core/property-profile.js`, `core/providers/la-assessor.js`, `core/opportunities.js`, `core/revenue.js`, `estimate/{app,county-path,unit-adapter,context-map}.js`; `docs/condos-and-buildings.md` |
| Easier to use: picture pinned beside the list, edit one area at a time (lot, house, driveway, front yard, back yard), guided one-at-a-time questions with "I don't know". While an area is edited, a dragged corner sticks to the corners and sides of the other outlines, and the photo can be moved (drag, or the "See more" buttons) to put a corner beyond the first picture; see the header of `estimate/lot-map.js` | done on branch | `estimate/{lot-map,questions}.js`, `core/measure.js` (yard overrides), `core/opportunities.js` (`ownerQuestions`, `askWhen`), `core/data/categories.js` |
| Earnings overview, Host Console in the shared look, Safari and Firefox fixes (second agent, PRs #24, #25, #27) | on branch `codex/cross-browser`, included in `claude/trusting-cannon-yynabw` | `estimate/app.{js,css}`, `host/index.html`, `tests/support/browser.mjs` (`E2E_BROWSER=webkit|firefox`) |
| Header button bar on every page; estimator hands a property to the Host Console; add-a-place with address suggestions, address parts, time zone and a tick-list of spaces; edit place, edit space, quick-add spaces, "See what it could earn" per place | done on branch | `index.html`, `404.html`, `estimate/{index.html,app.js,app.css,address-suggest.js}` (`onChoose`), `host/index.html`; tests `tests/host-places.e2e.mjs` |
| Assistant on Today (suggestions computed from the host's own places, calendar and estimate ideas; no model, no market data); "Write a listing" kit (one listing prepared per site, host posts it; Everyspace posts nothing); per-site calendar facts in "Add a site"; add-a-place offers "See what it could earn first" | done on branch | `core/advisor.js`, `core/listing-kit.js`, `core/data/channel-capabilities.js` (sourced; only Airbnb confirmed, see `docs/integrations.md`), `host/index.html`, `tests/host-places.e2e.mjs` |
| Assistant question box (answers in the host's own words through the Claude API) | built, tested with a mocked network, NOT deployed, switched off in the page (`ASSISTANT_CHAT`) | `platform/supabase/functions/{assistant/index.ts,_shared/assistant.ts}`, `platform/tests/assistant.test.ts`, `docs/assistant.md` |
| Add a property = one address box: the Host Console runs the estimator's lookup in place, shows what was found, offers the easy ideas to tick with their ranges, and takes pasted listing and calendar links; Host Console in a familiar shape (Today with reservation chips, month calendar per listing, Listings cards, bottom tab bar on phones) | done on branch | `estimate/quick-scan.js`, `host/add-property.{js,css}`, `host/index.html`; tests `core/tests/quick-scan.test.mjs`, `tests/host-{add-property,familiar,places}.e2e.mjs` |
| Other AIs (owner-relayed): link recogniser and sourced calendar facts (ChatGPT, PR #31), official LA open-data providers (Gemini, PR #30), solar detection from the photo (Muse, in progress) | open pull requests, reviewed | `core/site-links.js`, `core/providers/la-*.js`, `docs/neighborhood-data.md` |
| One "Add listing" button everywhere (header; raised button in the phone's bottom bar); one "Edit listing" editor (basics, details kept on the device, each site's web address with "Find it on <site>"); paste a listing's text to fill the details; "Where to list it" suggestions after adding; "Find it on Airbnb / Vrbo / Booking.com" in the add-property panel | done on branch | `host/index.html`, `host/add-property.{js,css}`, `tests/host-listings.e2e.mjs` |
| "Already renting it out?" link field in the estimator (Listed / Connected / Not detected, from a pasted link, never a web search); add-a-property asks only the address; "Set up <place>" guide (connect existing sites first, Airbnb before others, then photos, then more sites); photos labelled by the owner or suggested by Claude, owner always wins | done on branch `claude/compassionate-bardeen-fb9kdt`; photo function NOT deployed, photos NOT saved yet | `core/{listing-status,setup-plan,photo-tags}.js`, `host/{setup-guide,photos}.js`, `platform/supabase/functions/photo-tag/`; `docs/photos.md` |
| "What comparable listings ask" on the estimator and in the Host Console photo panel: how much more Los Angeles listings with an amenity ask a night, as a true percentage per kind and size band with a range widened by placebo noise; dollars only from the host's own rate or the address's own neighbourhood; no yearly figure without the host's own nights. Monthly refresh script and workflow. Optimizer agent proposes actions with figures only from tools and refuses money or percentages in its own words | cards done on branch, table checked against an independent Python recalculation; refresh never run against the live site; agent NOT deployed, no host inbox yet. **Owner decision before merging:** the data is collected from Airbnb's public pages by a third party (Inside Airbnb, CC BY 4.0) | `core/{airbnb-amenities,value-cards}.js`, `core/data/feature-values-la.js`, `scripts/{build,refresh}-feature-values.mjs`, `.github/workflows/refresh-feature-values.yml`, `platform/supabase/functions/{optimizer,_shared/optimizer.ts}`, `docs/feature-values.md`, `docs/numbers-audit-brief.md` |
| Rename to "Spacavia" ("Your space, your way") and repository rename | on hold | waiting for the owner's go-ahead |
| Backend from run 1 (orgs, conflict engine, adapters) | staging only | not applied to the live database |

## Live right now
| address | what |
|---|---|
| https://milessilverman.github.io/everyspace/ | address-input homepage |
| …/everyspace/estimate/ | property flow: confirm, correct, earning options |
| …/everyspace/host/ | Host Console (signed-in, live backend) |
| …/everyspace/everyspace.html | redirect to the demo |
| https://milessilverman.github.io/everyspace-demo/ | the earlier demo |
Live backend functions (checked read-only 2026-11-27): `calendar-feed`, `calendar-sync`, `booking-guard` deployed in their pre-run versions; `booking-import`, `property-profile` not deployed.

## Test commands and last results
| command | result |
|---|---|
| `npm test` (core unit tests) | 539 pass |
| `npm run e2e` (every `tests/*.e2e.mjs`) | 13 files; takes about 13 minutes (the satellite-view file alone is over 6). WebKit and Firefox: 11 of 12 each (second agent's run; the phone drag-and-swipe case uses a Chromium-only gesture driver) |
| `cd platform && npm test` | 264 pass |
| `cd platform && npm run test:staging` | 16 pass |
| demo repo: `node --test tests/*.test.mjs` | 15 pass |

## Hard rules for every agent
- The Supabase project `hnzcwfvxpfsyjpbebevp` is production. Never write to it or deploy to it without the owner's approval. Staging = local Postgres 16 + PGlite.
- No secrets in the frontend or the repo. No scraping. No sign-ups, no paid service, no contact with providers. If an API key is needed, stop and say which and why.
- No fabricated data. A number without a source is tagged `estimated` with confidence <= 0.2; a missing number is `unavailable`, never 0. Owner corrections always win.
- Deterministic logic = pure functions with tests; `now` and `fetch` are injected.
- Never edit `platform/supabase/migrations/20261116*` (they mirror production history).
- Browser tests mock every external host; nothing in tests reaches a live service.

## Demo inventory (moved 2026-11-27)
| item | detail |
|---|---|
| Files moved | `index.html` (1.4 MB single-file app), `everyspace.html` (identical copy), `tests/domain.test.mjs`; 27 commits of history kept |
| In-page routes | `/` `/quiz` `/earn` `/explore` `/saved` `/long-term` `/space/:id` `/book/*` `/trips` `/trip/:id` `/offer/:id` `/inbox` `/chat/:id` `/host/*` `/biz*` `/catalog` `/plan` `/promise` `/fair-price` `/profile` `/map` `/xchat/:id` |
| Embedded script | Leaflet 1.9.4 (BSD-2-Clause) inlined |
| Browser storage | `everyspace-demo-v13`, `everyspace:<key>` in localStorage |
| External hosts | Google Fonts, CARTO and Esri tiles, Nominatim, Overpass, LA County GIS |
| Left in this repo | `everyspace.html` (redirect to the demo); the homepage no longer links to the demo (PR #22) |
| Shared code | none: nothing in `core/`, `estimate/`, `host/` or `platform/` imported from the demo. `core/data/*.js` cite the demo's line numbers as the origin of copied planning defaults, now written as `everyspace-demo index.html:<line>` |

## Stubs and out-of-phase items (Part 2)
| item | what was done |
|---|---|
| Hidden or removed | none: no control on the real site is a placeholder |
| Host Console "Earnings" | stays empty because calendar sync never carries a payout; the empty state now says so. Needs payout import or an owner decision to drop the tab |
| Host Console fee wording ("How Everyspace gets paid", "No monthly fee") | left as is; owner decision |
| Estimator: changing only the `#address=` part of the URL on an open page does nothing | recorded, not changed |
| Host Console has no page routing (reload returns to Today) | recorded, not changed |
| supabase-js is loaded from a CDN without an integrity hash | recorded; pin or self-host |

## Property data (branch `claude/trusting-cannon-yynabw`)
| piece | status |
|---|---|
| Provider contracts + registry (`core/providers/`) | built; a new provider is one file + one register call |
| LA County assessor (records + parcel), LARIAC building outlines, county address locator, Census geocoder | built, verified live |
| RentCast (primary records), Google Solar (roof) | adapters written from documentation recall, never run: no key. Marked unverified |
| Google Places Autocomplete | only the place-to-address mapping; no key, no script |
| Building footprints outside LA County | Overture's public building tiles (include Microsoft's machine-read footprints), read with range requests as StreetForge does; checked live on two public buildings (LA City Hall within 0.2% of the county outline) |
| Roof size | City Pretty's method (footprint x slope for a pitch chosen by build year and state). City Pretty's own notes call the default pitches a rule of thumb with no source, so it stays an estimate the owner can type over |
| Floors | records first; else floor count or height from the footprint source (StreetForge's 3.4 m per floor rule); else living area / footprint |
| Transit | City Pretty's rules: nearest stop, half-mile count, tourist/private stations and trams excluded |
| Parcels and lot size outside LA County | StreetForge's registry: 131 county and state services, all 50 states + DC. Only LA is confirmed readable from a browser; others are tried with a 4 s limit and silently skipped |
| Address autofill | LA County's address service first; Photon (OpenStreetMap, built for search-as-you-type, fair-use) for the rest of the US |
| Zillow | no self-serve source for lot size, no footprint offering; its one records programme is invite-only and commercial; site terms could not be read. See `docs/zillow.md` |
| Yard split (`core/yard.js`) | built; 60 tests incl. 200 generated lots |
| `buildPropertyProfile` -> one PropertyProfile JSON with per-field source and confidence | built |
| Storage + server endpoint (`property_profiles`, budget guard, `property-profile` function) | built, staging only |
| Accuracy run on 10 LA addresses | done for the keyless path: `docs/phase1-accuracy.md` |

## Keys needed (none exists yet; nothing is called without one)
| key | used for | note |
|---|---|---|
| RentCast API key | primary property records (sq ft, beds, baths, floors, lot, year, type) | server-side only |
| Google Maps Platform key with Places API (New) | address autocomplete in the browser | a browser key by nature: must be restricted by website address and API |
| Google Solar API key | roof area and segments | server-side only; Google's permitted-use and caching terms to be confirmed |
All three need an account with the provider (and a billing account for Google), so they are the owner's to create.

## Approvals pending (owner)
| # | request | unblocks |
|---|---|---|
| A2 | Apply run-1 migrations to the live database, then the cron script, then deploy functions (in that order) | teams, conflict engine, CSV import, profile storage, the server-side property endpoint |
| A3 | Licence confirmation for reusing City Pretty's parcel-lookup pattern | publishing those files with a clear licence |
| A4 | Product message and fee wording | console fee text; README |
| A7 | The three API keys above | RentCast/Solar/Places paths and their accuracy columns |
| A9 | Assistant question box: an Anthropic API key saved as the function secret `ANTHROPIC_API_KEY`, deploy the `assistant` function, accept about $13 per 1,000 questions at the default model (`docs/assistant.md` shows the inputs; a cheaper model can be set with `ASSISTANT_MODEL`) | the question box; then set `EVERYSPACE_FLAGS.assistantChat` on in `host/index.html` |
| A13 | Receipts: deploy the `receipt-read` function to the live project (the private bucket is built; the scanner is on the Earnings tab and works by hand without it). LLC formation and return preparation would need a licensed partner | the reader filling in vendor, date, total and category from a photo (`docs/receipts.md`; measured on drawn receipts only) |
| A12 | Photo labels: key saved and `photo-tag` deployed 2026-11-30 (not yet exercised with a real photo). Still open: a private Storage bucket and a migration adding label columns to `property_photos` | keeping photos and labels after a reload (`docs/photos.md`) |
| A10 | Let this environment read the sites' own help pages (hosts listed in `docs/integrations.md`) | confirming which sites offer calendar links; today only Airbnb is confirmed |
| A11 | Apply to a site's partner programme, or use a paid connectivity provider (`docs/integrations.md`, `docs/costs.md`) | Everyspace posting or updating a listing itself; without it the host posts each listing by hand from the kit |
| A8 | Go-ahead for the Spacavia rename and the repository rename | brand change; the public address changes and Supabase's allowed redirect addresses must be updated |

## Known limits
- Questions are filtered by relevance rules Everyspace chose (camping and beehives only above half an acre, pasture above two acres, commercial ideas for buildings only, water access only with a water-nearby fact, which no lookup supplies yet). Filtered questions stay reachable under "less common ideas".
- A size given for an attic, basement, shed or storage unit is recorded but does not change any estimate: the revenue model has no size input for them.
- An owner-edited yard outline is measured on a 0.1 m grid (within about 1%). "Floors" can differ between visits because it depends on which outline source answered.
- Condos are recognised from the county's condo use code or a condominium legal description with a unit number; other unit-style codes are not confirmed, so some condos read as a house until the owner picks "A condo or one unit". Mobile homes and rooming houses still read as houses. Outside LA County there is no unit list and the owner says what they own.
- Earnings for several units multiply one unit's estimate by the count: every unit is assumed to perform alike, with no allowance for competing with yourself.
- For an apartment building the footprint line is the largest building only; roof size needs the owner's roof type.
- Driveway detection (paved strip from the street on the aerial photo) is on: checked by eye on ten lots (3 right, 5 partly right, 2 missed under trees, no false alarm), tuned on those same lots, no ground truth. The outline is draggable; a paved front yard can read as a wide driveway.
- Building kinds (garage, ADU, shed, carport, pool house, other) are pre-filled only where the map data states them; LA County outlines state none, so the owner chooses on the satellite view.
- Side yard is computed but not shown (owner's call). Usable yard = open ground at least 10 ft wide (a stated assumption, adjustable); slope is not known.
- From the aerial photo: lawn vs paving is on but not validated; pool detection and tree cover are off (one false pool and one miss in ten lots); the estimated lot is off (median error 14% but one lot off by 274%). Where no parcel record answers, the owner draws the lot on the satellite view.
- The satellite backdrop is the free government photo (about 60 cm per pixel, soft). Mapbox was rejected: its terms require a paid commercial licence for production use in a real-estate-related application. LA County's public aerial tiles are sharp but dated 2008.
- Outside LA County an owner gets footprint, roof and floors, and lot size only when their county's service answers; home size, beds, baths, year and front/back yards stay empty boxes to fill in.
- The property screen deliberately shows no failure or source text; sources are in one collapsed section.
- Every earnings estimate is low confidence until the owner enters their own price and bookings.
- Everyspace does not scan rental sites for a host's existing listings, because their terms forbid automated reading. (Corrected 2026-11-30, owner: a site's map does show where a listing is, so a person can find their own listing by location.) The add-property panel therefore opens each site's own search at the address ("Find it on Airbnb / Vrbo / Booking.com"); the host taps their listing, copies its link and pastes it, and the panel sorts the links. The three search addresses are built from the address text and were not test-opened from this environment. A pasted listing link is never fetched. "What is rented nearby" is limited to official open data, which for short-term rentals covers only unincorporated county areas.
- Everyspace cannot post a listing to any site: no site offers that to software without a partner agreement (Airbnb, Booking.com and Expedia state this; the rest are unconfirmed). The kit prepares the text and the host posts it. Listing drafts and the estimate's ideas are kept in the host's browser only (no table for them), so they do not follow the host to another device.
- The assistant's suggestions use only the host's own data. For a space not rented by the night it can say that a day has a booking, not how many hours. It never suggests a price.
- Host Console places: the new add, edit and hand-over flows are tested against a mocked backend only (no real account was used; production was not written to). A place handed over from the estimator is kept for the browser tab only, so signing up by email link in a new tab loses it. A room is set inside the whole home only at the moment both are ticked together; there is no control to change that later. The time zone is chosen from the state (the usual one) and can be changed in the form. Reload still returns to "Today" and Back leaves the console (no tab routing).
- LA short-term-rental rules are unverified. OpenStreetMap lookups were never run live from the build environment.
- Without RentCast, record fields come from the assessor, so "profile vs assessor" agreement is by construction; only lot area and footprint area were checked independently.
- Yard front/back uses a street-side point, not a street centreline (no keyless centreline source found on the allowed hosts); every yard result carries that warning.
- Sign-in, email delivery and row-level security were tested against a mocked backend only; no real account was used on production.

## Next
1. Merge Part 2, then the property-data pull request.
2. On the owner's go-ahead: rename pass, then repository rename.
3. With keys: verify RentCast and Solar adapters against real responses and fill the accuracy columns.
4. After A2: switch the property flow to the server endpoint and change the "nothing is saved" statement accordingly.

## Process notes
- Run 1: one subagent made a stray, rejected attempt to archive a session; briefs now forbid session tools.
- 2026-11-27: work was paused at the owner's request and resumed; nothing was lost.
