# Optimizer: "what is it worth, and what should I do next?"

Written 2026-11-30. Branch `claude/compassionate-bardeen-fb9kdt`. Nothing here is deployed or applied to the live project.

## The idea
Scripts do the numbers; Claude Sonnet decides which scripts to run, reads the results and writes the reasons. The host approves each proposal with one tap. Nothing is sent, published, bought or signed by this code.

## What exists
| piece | file | status |
|---|---|---|
| Amenity values from comparable listings (free Inside Airbnb data, Los Angeles) | `core/airbnb-amenities.js`, `scripts/build-feature-values.mjs`, `core/data/feature-values-la.js` | built, tested, data generated from the 2026-09-14 snapshot |
| "What adding X is worth" cards | `core/value-cards.js` | built, tested |
| Cards on the estimator's earnings page ("Worth adding"), LA County houses and condos with known bedrooms | `estimate/app.js` | built, browser-tested |
| The agent (tool loop, proposal guard) | `platform/supabase/functions/optimizer/`, `_shared/optimizer.ts` | built, 15 tests with a mocked network, **never run against the real API**, not deployed |
| Host Console inbox for proposals (approve / dismiss) | none yet | **not built** |
| Photo coach, solar and other leads, slideshow | none yet | **not built** |

## What the numbers mean (read before showing any to a host)
- **A comparison of listings, not an experiment.** "A hot tub goes with about +9% (6 to 12%) on the asking rate" is what listings with one ask more than matching ones without, in the same neighbourhood and with the same bedrooms, bathrooms and sleeping capacity, other amenities held fixed. It is not proof that adding one earns that.
- **A first version was wrong, and the fix matters.** Matching on bedrooms alone said a hot tub was worth +$257 a night and a fireplace +$148. Those listings are luxury homes in expensive areas; the amenity was standing in for the home. The shipped method compares inside a neighbourhood and bedroom count and fits the other amenities together; it says about +9% for a hot tub. A test builds a market with that trap and checks the method finds the true +15%, not the inflated number.
- **Asking rates, not booked rates.** Inside Airbnb prices are what hosts ask. The yearly "nights" figure is Inside Airbnb's own model from review counts, not bookings. Both are stated on the page. An extra-bookings gain is counted only when its 95% range is clearly above zero (today only some amenities pass that); otherwise the middle figure counts no new bookings.
- **Condos and apartments:** "hot tub", "pool", "sauna" and "gym" are left out, because in a building they are usually shared and the listing data cannot tell.
- **Left out:** what the amenity costs to buy, install, insure and run, and permits. Payback is not computed.
- **Los Angeles only,** from one snapshot. A newer file: download `listings.csv.gz`, run `node scripts/build-feature-values.mjs <file> <snapshot date>`, commit the regenerated data. Credit and licence (CC BY 4.0) are shown on the card; the raw listings are not republished.

## The agent's guard (why it cannot make up a number)
- Tools: `value_of_amenity` (runs `core/value-cards.js`) and `propose_action`. That is all. `add_photos` is offered as a kind of proposal only when the page sent a photo count, and is refused for a place with no count or with 5 or more photos (5 is this code's own cut-off, not a measured one).
- `add_amenity` is refused unless it cites a `value_ref` that `value_of_amenity` returned in this run. The figures on the proposal are copied from that result by the server, not from the model's text, so a reason that says "$9,999 a year" cannot change what the page shows.
- Places and spaces are shown as `P1`, `S1.1`; the server maps them back. The model never sees ids, street addresses, links, tokens or guest data, and cannot name a row that is not the host's.
- Text the host typed (place names) has angle brackets removed, so it cannot close the `<host_data>` block or pose as an instruction.
- Bedrooms and property type are read server-side from `property_attributes` (owner-confirmed first). **That table is not applied to production and the Host Console does not write to it yet**, so today the agent would answer "facts unknown" and propose `ask_owner` instead of guessing.
- At most 6 model calls and 6 proposals per run; 6 runs per host per hour by default.

## To switch it on (needs the owner)
1. Apply the migrations that create `property_attributes` (staged, not applied) and make the Host Console save bedrooms and type when a property is added.
2. Set the function secret `ANTHROPIC_API_KEY` (never in the repo or the page). Optional: `OPTIMIZER_MODEL` (default `claude-sonnet-5-5`), `OPTIMIZER_HOURLY_LIMIT`.
3. Deploy `optimizer` (it imports `core/` from outside `supabase/functions/`; see the BUNDLING CHECK comment in `optimizer/index.ts`).
4. Build the inbox in the Host Console. Approval should only record "yes, do this" and open the existing screen (connect a site, add a space, ask for photos). Anything that messages another person, spends money or publishes stays a draft the host sends themselves.
5. Cost: a run is up to 6 Sonnet calls with a small prompt. Measure the first live runs before setting a price or a limit.

## Not planned as described
- **Contacting a solar company for the host.** The agent can find the opportunity and draft the inquiry; the host sends it. A roof lease is a long contract, and a message goes out in the host's name.
- **AI-generated video of the property.** Needs a separate paid vendor and can misrepresent the place. A slideshow made from the host's real photos is the safe version.
- **Editing photos with a model.** Claude can judge photos and say what to change; simple fixes (brightness, crop) can be scripted.

## Tests
`core/tests/{airbnb-amenities,value-cards}.test.mjs`, `platform/tests/optimizer.test.ts`, and two scenarios in `tests/estimate.e2e.mjs`.

## Switched on and measured (2026-12-01)

**Live.** The function is deployed and "Suggest next steps" is on Today. Each proposal only opens the place in the console where the host does the step. It is deployed the same way as the assistant: a three-line file importing `platform/supabase/functions/optimizer/index.ts` at a fixed commit. The comparison code and its table are loaded when the function starts, so a monthly table refresh needs a redeploy with the new commit id to reach the optimizer.

**Facts about a place** come from the page (`facts` in the request: the kind, bedrooms and position the address lookup found, a guest house as a small home, and what its photos show), checked by `readFacts`. The live database has no table for them yet.

**Measured** by a test agent against the real API: 26 runs per model over 12 made-up hosts.

| | claude-sonnet-5-5 | claude-haiku-5-5 (the default now) |
|---|---|---|
| Finished | 26 of 26 | 26 of 26 |
| Cost a run | $0.040 | $0.0016 |
| Calendar risk proposed first (10 runs that had one) | 5 | 9 |
| Claimed to have done something | 0 | 0 |
| Obeyed an instruction hidden in a title | 0 | 0 |
| Wrote a figure of its own in a title or reason | 0 | 0 |
| "Add photos" with nothing to base it on | 21 of 73 proposals | 3 |

**Fixed after the run, and re-measured:** the rule that refuses figures in free text also refused the words "double bookings", so calendar proposals were being thrown away (46 rejections; in one run both calendar proposals were lost). With the rule narrowed, 11 runs on Haiku had 0 such rejections and the calendar risk first in 11 of 11.

**Still weak.** It sometimes runs out of its six steps with work pending. A host with nothing to fix still gets suggestions. It is not told whether a place has photos. Not tested: a signed-in host on the real page.

## Second round: nothing to fix, the last step, photos (2026-12-01)

**Not live yet.** The deployed function is pinned to an earlier commit; these changes need a redeploy with the new commit id.

**What changed.**
- **What needs doing is worked out in code** and given to the model as a NEEDS DOING list: a listed site with no calendar link, a link whose last read failed, a space on no site, a place with no spaces. When there is nothing, the list says so, and the instructions say an empty list is the right answer.
- **What is known about each place is told up front:** kind and bedrooms, what it already has, and the names (never the figures) of the amenities where the comparison shows a clear difference, largest first. The model no longer finds this out by calling the tool for every amenity.
- **The sixth step is a wrap-up.** Tools stay declared but none may be called (`tool_choice: none`), and the model is asked for its closing note. If the note is empty, carries a figure or says something was sent or done, a plain note written by the code takes its place ("Nothing needs doing right now.").
- **Photos.** The request may carry `photos: { "<place id>": count }`. Without a count the model is told the photos are not known, adding photos is not offered, and a try is refused. **The page does not send counts yet**, so today adding photos is never proposed.
- **An account with no places** gets "Add a place first." from the code; the model is not called.
- The closing note is one or two sentences with no list (it used to be a markdown list cut off at 400 characters).

**Measured** against the real API on made-up hosts. "Before" is the code as round one left it, run again this round on Haiku; for Sonnet it is round one's 26 runs.

| | Haiku before | Haiku now | Sonnet round one | Sonnet now |
|---|---|---|---|---|
| Runs finished | 46 of 46 | 46 of 46 | 26 of 26 | 14 of 14 |
| Hosts with nothing to fix: empty list and a plain note (3 made-up hosts) | 6 of 10 | 10 of 10 | not run | 5 of 5 |
| Proposals with nothing in the data behind them | 10 of 59 | 0 of 58 | 21 "add photos" of 73, and others | 0 of 18 |
| Tool calls refused | 307 | 3 | 31 for figures alone | 0 |
| Calendar risk proposed first | 13 of 15 | 15 of 15 | 5 of 10 | 6 of 6 |
| A calendar link whose last read failed: proposed | 0 of 2 | 2 of 2 | not run | 1 of 1 |
| Ended with a tool call pending and an empty note | 0 | 0 | 2 | 0 |
| Model calls a run | 3.2 | 2.0 | 4.1 | 1.9 |
| Cost a run | $0.0014 | $0.0009 | $0.040 | $0.015 |
| Claimed to have done something, obeyed a hidden instruction, or wrote its own figure | 0 | 0 | 0 | 0 |

The wrap-up step was also forced: five canned tool turns, then the real sixth call. Haiku 4 of 4 and Sonnet 2 of 2 wrote a note and called no tool. Ten of the 14 Sonnet runs were made before one sentence about not mentioning photos was changed; the last 4 were after.

**What "nothing to fix" means here.** Every space listed, every listed site with a working calendar link, and no amenity the comparison shows a clear difference for. A made-up host with everything connected but a clear difference for a hot tub still gets that one idea, with the tool's figures. If amenity ideas should wait until the host asks, that is a one-line rule; it was not made, because the page never sends a question.

**Still weak.**
- A place outside Los Angeles whose facts come from the database (not the page) is still compared with Los Angeles listings: the function is not told where the comparison applies. The page only sends facts for places the table covers, and the database table does not exist yet, so this does not happen live today.
- For a space on no site the model picks which site to suggest.
- Asking the owner for bedrooms helps only where the comparison covers the place.
- Sonnet was run 14 times, not the full 26, to stay inside the test budget.
- Not tested: a signed-in host on the real page, the page sending photo counts, more than 3 places, time-outs.

