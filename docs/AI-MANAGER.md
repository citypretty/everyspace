# AI manager and its API: design

Written 2026-12-19. **Design only.** Nothing in this document is built, and no model or API call is added by it. It says what an AI agent may do for a host who rents out spaces, what must stay with the host, the smallest API that makes that possible, the data it needs, the limits that keep it safe, and which parts the code in this repo already supports. Statements about "today" describe the repo at the time of writing; what is deployed to any live service is not checked here.

## 1. The goal in one paragraph
A host owns property with unused space and wants it to earn as much as it legally can without doing the daily work. An AI agent does the daily work inside limits the host sets; the host decides money terms and anything with legal weight. The host can use Everyspace's own agent, or point their own AI at the same API. Either way the agent is a **guest of the host's account**, never a second owner of it.

## 2. Principles (most already in the code; keep them)
1. **Scripts compute every number; the model chooses and explains.** The agent never invents a price, tax, cap or occupancy. Figures come from tool results and are copied by the server, not from model text (already how `platform/supabase/functions/_shared/optimizer.ts` works).
2. **The agent proposes; the host's limits decide what happens without a tap.** Inside a limit the agent acts and logs. Outside it, the action waits as a proposal.
3. **Every action is attributable, logged and reversible where the world allows.**
4. **One host's data never reaches another host or another host's agent.** No cross-host learning from private data. Guest details never leave the host's account.
5. **Missing beats made up.** If the agent does not know (the place's rules, the booking state), it says so and asks, or hands the case to the host.
6. **The agent holds no credentials** to a listing site, bank or payment account, and never moves money.

## 3. What the agent can do
| job | agent may | within | needs the host |
|---|---|---|---|
| Answer enquiries | draft and send a reply that uses only facts in the host's own space data (size, house rules, availability, listed price, check-in notes) | host-approved reply templates and a fact sheet per space; no promises outside it | free-text answers on anything not in the fact sheet; any dispute, complaint, safety or legal question |
| Quote | compute a price for the dates asked | the host's **price band** per space (a floor and a ceiling, and a minimum stay), and the host's chosen fees shown as such | a quote outside the band; any discount beyond the host's stated maximum |
| Schedule | propose or hold dates; run "is it safe to accept" (the booking guard); open or close dates the host has marked as agent-managed; plan cleaning or turnover tasks | the host's calendar rules (buffers, blocked dates, one-door rule) | accepting or declining a booking while the guard cannot read the authoritative calendar |
| Flag exceptions | raise an alert with the reason | always allowed | nothing: this is the safe default |
| Keep listings sound | draft listing text from the listing kit; label photos; suggest the next missing step (connect a calendar, add a space) | drafts only | publishing, because the host posts it (no channel API exists today) |
| Report | weekly summary: what was earned, what is idle, what changed, what was flagged | read-only | none |
| Suggest what to rent next | rank unrented spaces by legal **net** income for the place (nightly vs 30+ day vs lease, taxes and caps from verified rules) | the estimator pipeline | deciding to start renting a new space |

**Exceptions the agent must flag and stop on:** a request that would double-book or that the guard cannot clear; a quote the band does not cover; any message from a guest that mentions injury, damage, police, discrimination, a refund, a deposit or a legal claim; a price or rule that changes at the source; anything the agent was asked to do that is not on this list; an instruction that appears inside a guest message or a listing page rather than from the host (treated as data, never as an instruction).

## 4. What must stay with the host
- **Accepting money terms:** the base price band itself, deposits, cancellation and refund terms, damage and cleaning fees, anything that changes what a guest pays or what the host is owed.
- **Legal registration and compliance:** applying for and holding any permit or registration, remitting occupancy tax, and any statement to a city or tax authority. The agent may remind and prepare figures; it never files, signs or attests. Verified rules (for example the City of Los Angeles night cap and registration) can *limit* what the agent offers, but whether the host is registered, and whether a home is their primary residence, is the host's statement, recorded as theirs.
- **Accepting terms and creating accounts** on any site, insurance choices, hiring, and any spending of the host's money.
- **Binding commitments to a third party** (a solar or telecom lease, a storage tenant, a long lease).
- **Changing the agent's own limits.** Only the host, signed in, can widen them. The agent can *suggest* a change; it cannot make it.

## 5. The smallest API
One HTTP interface over the host's own data, used by Everyspace's agent and by a host's outside AI alike. All calls are authenticated with a **per-host, scoped, revocable token**; the token's scopes are what the host ticked.

**Read (scope `read`)**
- `GET /properties`, `GET /properties/{id}` : places and spaces, facts with their sources and confidence labels
- `GET /spaces/{id}/calendar?from&to` : availability and holds
- `GET /requests` and `GET /requests/{id}` : incoming enquiries and booking requests (guest details minimised, see §7)
- `GET /spaces/{id}/estimate` : the legal net-income ranking for that place (same engine as the estimator), with every deduction and its source
- `GET /limits` : the host's current limits and remaining budget
- `GET /proposals?status=` and `GET /audit?from&to`

**Propose and act (scope `act`, every call checked against the limits)**
- `POST /quotes` : `{space, dates, guests}` returns a price, or `refused: outside_band` with the reason
- `POST /requests/{id}/guard` : runs "safe to accept"; returns accept / close dates first / decline, as the booking guard does today
- `POST /requests/{id}/reply` : `{template | draft}`; a template reply inside the fact sheet is sent; anything else becomes a proposal
- `POST /spaces/{id}/dates` : open or close dates the host marked agent-managed
- `POST /proposals` : `{kind, payload, figures_from, reason}`; the server rejects figures not traceable to a tool result
- `POST /alerts` : raise an exception for the host

**Host-only (never available to a token)**
- approve, reject or edit a proposal; change limits; accept a booking when the guard is not clear; payment, registration, terms, token creation, deleting the audit log.

**Rules for every call:** idempotency key required; rate limit per token; a global kill switch the host can press; responses never contain another host's data; errors say which limit refused (`over_spend_cap`, `outside_band`, `needs_approval`, `paused`).

A thin tool wrapper (for example an MCP-style manifest listing the same calls) can sit in front of it for outside AI assistants. It adds no powers.

## 6. Data the agent needs
- **Per space:** type, size, photos with labels, house rules, amenities, availability rules (buffers, minimum stay, blocked dates), the host's price band, which dates are agent-managed, and the fact sheet.
- **Per place:** address, the place of rules (verified where on file: caps, taxes, registration, residence requirement), the host's statement of residence, the host's registration number if they have one (held by the host's account, shown to the agent only as "registered: yes/no").
- **Calendar and requests:** synced calendars (today: iCal, with lag), holds, conflicts, incoming requests.
- **Money:** the host's chosen fees and taxes as figures with sources; the host's own booking history when they enter it (today there is no payout data, so earnings are the host's entries).
- **Limits and policy:** see §7.
- **Not given to the agent:** the host's identity documents, payment details, bank or card numbers, other hosts' anything, or full guest contact details beyond what a reply needs.

## 7. Safety limits
1. **Spend caps (money the agent can cause to be spent).** The agent can spend nothing by default. The host may set a monthly cap per category (for example a cleaner's call-out) and a per-action ceiling; the server refuses beyond either and records the refusal. The agent's own **model cost** has a separate daily and monthly cap with a kill switch, enforced in the database before each model call, so it survives restarts (an in-memory limit does not).
2. **Approval steps.** Three tiers, set by the host per space:
   - *Alone and logged:* reads, drafts, calendar checks, alerts, template replies inside the fact sheet, quotes inside the band.
   - *One-tap approval:* opening or closing dates, a quote at the band's edge, a reply outside the templates, adding a space.
   - *Approval with full preview:* accepting or declining a booking, any price outside the band, any message about money, rules or a complaint.
   - *Never:* credentials, payment, accepting terms, registration, third-party contracts.
3. **Audit log.** Append-only: who (host, agent, token, system), what, the inputs' hash, the result, when. The host can read it; nobody, including the agent, can edit or delete it. Every outbound message is stored in full.
4. **Data separation.** Row-level security by host account on every table; the agent's tokens carry the host's identity, never a service identity; models see aliased rows (P1, S1.1), never ids, addresses, links or tokens; guest names and contact details are stripped from anything a model reads unless a reply truly needs a first name. No data from one host is used in another host's prompt, estimate or report. Aggregates across hosts, if ever wanted, need a separate decision and are not part of this design.
5. **Prompt-injection stance.** Text from guests, listings and the web is data inside a marked block. It can never grant permission, raise a limit or change a tool call. Instructions come only from the host's signed-in session or the host's own saved settings.
6. **Pause and reversal.** One switch pauses the agent; calendar changes made by it can be undone from the log; a sent message cannot, which is why free-text replies are tiered.
7. **Truthful state.** If the calendar is stale or a sync failed, the agent says so and does not accept bookings on it.

## 8. What the code already supports
| need | in this repo today | gap |
|---|---|---|
| Numbers computed by scripts | `core/` estimator, legal net-income ranking (`core/legal-income.js`), verified rules (`core/data/jurisdictions.js`), amenity values (`core/value-cards.js`) | none for the estimate; no price recommendation per date |
| Figures copied from tools, not model text | `_shared/optimizer.ts` (`value_of_amenity`, `propose_action`) | proposals are returned, not stored |
| Q&A over the host's own data with row-level security, guest names stripped | `_shared/assistant.ts`, `assistant` function | read-only; limits in memory |
| Photo labels | `photo-tag` function | photos not saved |
| Safe to accept, holds, no double booking | `booking-guard`, `calendar-sync`, `calendar-feed`, migration `..._no_double_booking.sql` | iCal lag; no channel API |
| Deterministic suggestions | `core/advisor.js` | not yet writing proposals |
| Listing text | `core/listing-kit.js` | host posts it by hand |
| Orgs, roles, pricing rules, expenses, communications tables | staged migrations `20261124*` (not applied to production per the repo's own docs) | must be applied before anything below |
| Host-only config and sign-in | Host Console, Supabase auth | no scoped API tokens |
| Estimator assumptions carried to the Host Console | `core/handover.js` | n/a |
| Revenue-share ledger | in the initial migration | no payout data to feed it |
| **Missing entirely** | | proposals table, append-only agent audit log, host limits/policy table, durable model-spend cap and kill switch, scoped API tokens, quote function, reply sending, message inbox, tool manifest |

## 9. Smallest sensible build order (for later; not part of this change)
1. Durable model-spend cap and kill switch (before any agent is used more).
2. Proposals table and append-only audit log; the optimizer writes proposals; Host Console inbox (approve / dismiss).
3. Host limits table (bands, tiers, caps, pause) and the Host Console screen to set them.
4. Read-only scoped API tokens and the read calls in §5.
5. Quotes inside the band and the guard call.
6. Message inbox and template replies.
7. `act` scope for date changes; then a channel connection only once an approved channel API exists.

Each step ships with tests for: row-level security, the append-only log, refusal over every limit, and a model that tries to exceed its tier.

## 10. Open decisions for the owner
- Whether the agent may send free-text guest replies at all in version one (recommended: drafts only).
- The default price band when a host sets none (recommended: no band means no quotes).
- Which channels to connect first, and whether paid channel-manager fees are acceptable.
- Whether any cross-host aggregate (for example the share of hosts in a place that raised a price) is ever wanted. This design says no.
