# What could become a tool for AI assistants

Read from the code on 2026-12-23. "Works today" means the code exists; this review did not click through the live site.
"Correct offline" means: the right answer with no network and no account.

| Feature | Works today? | Module | Sign-in? | Correct offline? | Verdict |
|---|---|---|---|---|---|
| Find a property | Yes, Los Angeles County only | `core/property-identity.js`, `core/providers/` | No | No (asks county services) | Later: needs network, rate limits and consent for an address |
| Property facts | Yes, coverage varies | `core/property-profile.js`, `estimate/quick-scan.js` | No | No (county and map services) | Later |
| Rentable spaces | Yes, from facts given | `core/opportunities.js` (read only) | No | Yes, as ideas | **Tool now**: `rentable_ideas` |
| Rental rules | Partly: rules on file for few places | `core/regulatory.js`, `core/data/jurisdictions.js` | No | Only where a verified rule is on file | **Tool now**, inside `rentable_ideas`, with warnings |
| Compare rental ideas (money) | Yes | `core/revenue.js`, `core/optimizer.js` | No | No: rests on planning defaults | Later, agreed with the money-engine owner |
| Price evidence | Yes, listed asking prices | `core/asking-prices.js`, `core/sourced-prices.js` | No | No (needs a loaded dataset) | Later: licence and attribution review first |
| Income and costs | Yes, as estimates | `core/revenue.js` | No | No: defaults are not evidence | Later |
| Availability | Yes, inside an account | `core/availability.js`, database | Yes | No (needs the host's bookings) | Later: needs sign-in |
| Booking conflicts | Yes | `core/availability.js` | No for a given list | Yes, for the list given | **Tool now**: `booking_conflicts` |
| Compare platforms | Yes | `core/data/channel-capabilities.js` | No | Yes, dated facts; calendar links and software access only | **Tool now**: `compare_platforms` |
| Recognise a listing link | Yes | `core/site-links.js` | No | Yes, from the link text | **Tool now**: `recognise_listing_link` |
| Occupancy | Only as an assumption you set | `core/revenue.js` | No | No data source | No |
| Past earnings | Yes, from the host's own files | `core/owner-ops.js` | Yes | No (needs the host's payouts) | Later: needs sign-in |
| Listing draft | Yes | `core/listing-kit.js` | No | Yes, from the host's words | **Tool now**: `listing_draft` |
| Price suggestions | Yes, inside an account | `core/ai-manager.js`, price logic | Yes | No | Later, with the money-engine owner |
| Advice | Yes, inside an account | `core/advisor.js` | Yes | No (needs the host's data) | Later: needs sign-in |

## Actions that change something: simulated only

| Action | Today in the product | In the tools |
|---|---|---|
| Block dates | Account feature | `block_dates_dry_run` describes the change, writes nothing |
| Change prices | Account feature | Not offered |
| Publish a listing | The host does it on each site; Everyspace cannot post | Not offered |
| Change availability | Account feature | Not offered |
| Manage bookings | Account feature | Not offered |
| Message guests | Account feature | Not offered |

Before any real write tool: sign-in with narrow permissions, a confirmation the person gives outside the assistant,
a stored audit log and stored idempotency keys.
