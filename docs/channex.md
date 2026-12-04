# Channex Connectivity Assessment for Everyspace

## Everyspace data coverage

Coverage is partial. The Host Console uses owner-entered listing details, links, and connected calendars. The staging tools below add progressively richer views of an explicitly mapped Channex property. Both tools read from Channex staging and leave the results outside production.

| Data | Current Everyspace coverage | Access still needed |
| --- | --- | --- |
| Existing listings and content | Owner-entered details, pasted text, links, photos, and public parcel or building data where available. The inventory preview reads Channex property, room and rate plan identifiers and selected metadata. | Account-authorized imports of OTA descriptions, media, amenities, and policies need per-channel read scopes and display rights. [Channel assessment](#2-what-channex-syncs) |
| Calendar, price, and restrictions | Authorized iCal links cover busy intervals. The inventory preview reads Channex room counts, configured nightly rates, minimum stays and closure rules for a mapped rate plan. | A staging key and mapped inventory are required to verify the response. Channex inventory reflects Channex's configured state. Confirm channel-specific state through an approved provider before using it to sell a slot. [Read availability](https://docs.channex.io/api-v.1-documentation/ari/read-availability-api) · [Read restrictions](https://docs.channex.io/api-v.1-documentation/ari/read-restrictions-api) |
| Reservations and payouts | The booking preview validates pending Channex revisions. iCal provides busy intervals. | Historical bookings and settlements need host exports or approved partner scopes. Payout reporting requires settlement evidence. [Booking revisions feed](https://docs.channex.io/api-v.1-documentation/bookings-collection#booking-revisions-feed) |
| Market inventory and performance | Everyspace has LA amenity asking-rate cohorts from Inside Airbnb and public local property and demand data. | Cross-market listing rows, booked rates, occupancy, and revenue require an appropriate data license or permitted feed. Airbnb's API terms constrain collecting and using its data for analysis and derivative products. [Comparable coverage](comparables.md) · [Airbnb API terms](https://www.airbnb.com/help/article/3418) |
| Guest details, payment information, messages and reviews | The staging tools use inventory and reservation fields needed for review. | Treat guest information and commercial messages as separate, permissioned products. Channex limits some fields after acknowledgment and provides channel-specific messaging coverage. [Booking data](https://docs.channex.io/api-v.1-documentation/bookings-collection) · [Channel assessment](#2-what-channex-syncs) |

### Inventory readback

Run `npm run channex:inventory` from `platform/`. Set `CHANNEX_STAGING_API_KEY`, `CHANNEX_PILOT_PROPERTY_ID`, `CHANNEX_PILOT_ROOM_TYPE_ID`, and `CHANNEX_PILOT_RATE_PLAN_ID`. Set `CHANNEX_PILOT_FROM` and `CHANNEX_PILOT_THROUGH` to inclusive local dates in `YYYY-MM-DD` format, up to 31 days. Use the mapped property, room and rate plan from the same staging account.

The JSON report lists the requested days, observed availability and rates, and missing counts for each field. A room availability of zero means no units were reported for sale. A missing room count or omitted rate field means unavailable data. Negative room availability is preserved as reported. The command exits with code 2 for incomplete coverage and code 1 for a request, scope, payload, or configuration error. [Property API](https://docs.channex.io/api-v.1-documentation/hotels-collection/get-property-api) · [Room API](https://docs.channex.io/api-v.1-documentation/room-types-collection) · [Rate Plan API](https://docs.channex.io/api-v.1-documentation/rate-plans-collection/get-rate-plan-api)

### Compare against expected staging settings

Use the same environment variables as `channex:inventory`. Prepare a local JSON file from independently known settings for the staging property. This example covers one day, so both `CHANNEX_PILOT_FROM` and `CHANNEX_PILOT_THROUGH` must be `2026-12-10`. Replace the example UUIDs with the mapped property, room type and rate plan UUIDs.

```json
{
  "propertyId": "00000000-0000-4000-8000-000000000001",
  "roomTypeId": "00000000-0000-4000-8000-000000000002",
  "ratePlanId": "00000000-0000-4000-8000-000000000003",
  "currency": "USD",
  "dates": [
    {"date": "2026-12-10", "unitsAvailable": 1, "rateAndRestrictions": {"rate": "125.50", "min_stay_arrival": 2, "stop_sell": false}}
  ]
}
```

From `platform/`, run `npm run channex:reconcile -- /path/to/expected.json`. Include each requested date once and at least one expected value per day. The report checks only fields you include. Rates use strings and compare as exact decimal values. If the readback currency is missing or different, the report skips amount comparisons and exits with code 2. Missing or differing daily values also return code 2. A successful comparison exits with code 0. Invalid input and request errors exit with code 1. The file is read locally and never sent to Channex. Use independently reviewed expectations and verify the connected channel separately before relying on inventory for a booking.

## Read-only staging pilot

Use a Channex staging property with one room type, one mapped Everyspace space, and synthetic nightly reservations. Set these environment variables in the local runner:

| Variable | Value |
| --- | --- |
| `CHANNEX_STAGING_API_KEY` | Staging API key for the pilot property |
| `CHANNEX_PILOT_PROPERTY_ID` | Channex staging property UUID |
| `CHANNEX_PILOT_ROOM_TYPE_ID` | Channex room type UUID |
| `EVERYSPACE_PILOT_SPACE_ID` | Intended Everyspace staging space UUID |
| `CHANNEX_PILOT_CHANNEL` | `airbnb`, `booking_com`, `expedia`, or `vrbo` |
| `CHANNEX_PILOT_TIME_ZONE` | Property IANA time zone, such as `America/Los_Angeles` |

From `platform/`, run `npm run channex:pilot` with Node 24 or newer. Before running it, create a synthetic booking and then modify or cancel it in Channex staging. The command reads up to 25 pending revisions, ordered oldest first, and reports counts by change type and rejection reason. The first-page result is complete when `more` is false. Exit code 2 flags a rejected row, additional pages, or an unknown page total. Exit code 1 reports a request, scope, payload, or configuration error. An empty result confirms access to the feed. Use a nonempty result to verify mapping.

On runners that require an HTTP proxy, set `NODE_USE_ENV_PROXY=1` for Node's fetch to use the configured proxy.

The preview reads from Channex staging, holds normalized data in memory, and leaves revisions pending. Use a dedicated test property because Channex may send reminders for pending revisions. Before enabling booking imports, save the mapping and revision ordering durably, reconcile existing iCal reservations, and acknowledge each revision after the corresponding booking transaction commits. [Booking revisions feed](https://docs.channex.io/api-v.1-documentation/bookings-collection#booking-revisions-feed) · [PMS certification](https://docs.channex.io/api-v.1-documentation/pms-certification-tests)

Researched strictly from Channex's own published documentation (`https://docs.channex.io`), pricing page (`https://channex.io/pricing`), and Customer Agreement / Policies (`https://channex.io/policy`) on 2026-11-29. Anything not explicitly published in those sources is marked **`not stated`**.

---

## 1. Can Channex Create a New Listing on Airbnb, Vrbo, Booking.com, or Expedia?

**No.** Across all four OTAs, Channex **only connects and maps to listings or properties that the host already has** on the OTA. It does **not** create new OTA listings from scratch.

| OTA | Can create a new listing? | How Channex actually connects |
| --- | --- | --- |
| **Airbnb** | **No** — connects existing listings only | Host authenticates via OAuth (`POST /api/v1/meta/airbnb/connection_link`), Channex discovers existing listings on the account (`GET /channels/{channel_id}/action/listings`), and each existing listing is mapped 1-to-1 to a Channex room/rate plan (`POST /channels/{channel_id}/mappings`). Channex's testing guide warns hosts to connect an existing live listing (and disconnect any prior channel manager first) and warns against creating fake Airbnb listings. |
| **Vrbo** | **No** — connects existing listings only | Host enters VRBO credentials + 2FA SMS code (after disconnecting any prior XML channel manager via VRBO support and clearing iCal links); Channex's mapping screen then loads the existing VRBO listings to map to Channex rooms and rates. |
| **Booking.com** | **No** — connects existing properties only | Property must already have a Booking.com Hotel ID (`account.booking.com`). The host authorizes `Channex` under *Connectivity Provider*, enters the Booking.com Hotel ID in Channex, and maps Booking.com's existing room types and rate plans. |
| **Expedia** | **No** — connects existing properties only | Property must already have an Expedia Hotel ID. The host selects `Channex` in *Rooms and Rates > Connectivity Settings*, enters the Expedia Hotel ID in Channex, and maps Expedia's existing rooms and rates. |

*Clarification on Channex's own entity APIs:* Channex provides `Create Property` (`POST /api/v1/properties`), `Create Room Type`, and `Create Rate Plan` APIs to mirror inventory **inside Channex** for mapping (`https://docs.channex.io/guides/pms-integration-guide`), as well as Shopping/Content APIs for Google Hotel Search / Google Vacation Rentals and OpenShopping channels — **not** to create new property pages on Airbnb, Vrbo, Booking.com, or Expedia.

---

## 2. What Channex Syncs

| Capability | Supported? | Details & Channel Caveats |
| --- | --- | --- |
| **Availability** | **Yes** (all 4 OTAs) | Pushed from Everyspace to Channex via `POST /api/v1/availability` (FIFO queue; supports delta updates and initial 500-day full sync). Airbnb compatibility warning: host listings must **not** be set to *"Unavailable by Default"* on Airbnb. |
| **Prices & Restrictions** | **Yes** (all 4 OTAs) | Pushed via `POST /api/v1/restrictions` (rates, min stay arrival/through, max stay, stop sell, closed to arrival/departure). **Airbnb caveats:** only **1 rate plan** can be mapped per Airbnb listing; Channex sends `Min Stay Arrival` (not `Min Stay Through`); per-person charges are configured on Airbnb Pricing Settings (`guests_included`, `price_per_extra_person`). |
| **Bookings** | **Yes** (all 4 OTAs) | Pulls new bookings, modifications, and cancellations via `GET /api/v1/booking_revisions/feed` (plus mandatory acknowledgement `POST /api/v1/booking_revisions/:id/ack`) or Webhooks, plus an initial **Pull Future Reservations** action. **Caveats:** imported future reservations on Booking.com omit taxes/fees, guest email/address/telephone, commission details, and credit card details; Airbnb additionally supports Booking Requests, Inquiries, Alterations, and pass-through fees (`AIRBNB API`); as of `2026-11-11`/`16 Nov 2026`, API keys no longer see guest contact fields/notes/raw OTA messages once a booking is acknowledged. |
| **Listing Content** | **Partial (Airbnb operational settings only); `not stated` / Not supported (Vrbo, Booking.com, Expedia)** | Channex Properties store `content` (description, address, hotel policy, facilities) primarily for Google / OpenShopping channels. **Vrbo** explicitly lists supported features as *ARI updates* and *Get Bookings* only. **Booking.com** and **Expedia** mapping guides cover room/rate mapping, ARI, and bookings only (content sync to those OTAs is **`not stated`** as supported). For **Airbnb**, Channex can *read* full listing details (`listing_details`: rooms/beds, amenities, photos, descriptions) and *update* operational settings (**publish/unpublish**, pricing settings such as default/weekend price, weekly/monthly discounts, cleaning fee, security deposit, extra guest fee; availability rules; booking settings; checkout tasks; promotions/opportunities), while those settings become **non-editable inside Airbnb**. Pushing title/description/amenities changes to Airbnb is **`not stated`** in the Airbnb write endpoints. |
| **Photos** | **No** (all 4 OTAs) | Channex's `Photos Collection` documentation explicitly states: *"Photos is used only for Google Hotel and OpenShopping-based channels. Photos is not automatically synced with Airbnb, Booking.com, Expedia or any other OTA."* |
| **Messages** | **Yes (Airbnb, Booking.com, Expedia); No (Vrbo)** | Unified `Messages Collection` API (+ optional white-label iframe UI) requires installing the paid **Chat / Messages** add-on per property. **Supported on Airbnb, Booking.com, and Expedia** (except **Expedia Partner Solutions / Affiliate Network** bookings, which do not support messaging). Supports text, attachments, Airbnb inquiries, Booking.com *"No Reply needed"*, and `message_sent`/`message_failed` webhooks. **Vrbo:** explicitly listed as *"Not supported yet: Messages, Reviews"*. |

---

## 3. What a Host Must Do to Authorise Each Site

| OTA | Required Host Actions Before Connection Goes Live |
| --- | --- |
| **Airbnb** | 1. Disconnect any existing PMS or channel manager under Airbnb *Account > Settings > Privacy* (Airbnb rejects a second simultaneous connection).<br>2. Ensure the Airbnb host account passes Airbnb's required host checks (e.g., verified email/host details).<br>3. Open the Channex OAuth connection link (`POST /api/v1/meta/airbnb/connection_link`, valid for 2 hours — can be copied/sent to the host or opened via in-app redirect), sign in to the exact Airbnb host account, and accept authorization for Channex. |
| **Vrbo** | 1. If previously XML-connected to another PMS/channel manager, ask Vrbo support to **disconnect the previous channel manager and convert the account back to a normal account** with payments by Vrbo.<br>2. Remove all existing **iCal** connections (leftover iCal feeds overwrite Channex ARI).<br>3. Provide their **Vrbo username, password, and 2-factor SMS code** during Channex authentication (note: changing the Vrbo password later disconnects the channel until re-authenticated). |
| **Booking.com** | 1. Log in to Booking.com extranet (`account.booking.com`, using 2-step phone verification) and note the numeric Property Code.<br>2. Go to *Account > Connectivity Provider*, search for the full word **`Channex`**, select **Channex.io**, and accept the **XML Service Agreement** (*"Yes, I accept"*).<br>3. Wait for Channex to accept on the provider side before going live (mapping can start in waiting status), and verify any Booking.com derived rates (delete/recreate legacy derived rates so unmapped-rate errors do not occur). |
| **Expedia** | 1. Log in to the Expedia extranet (typically requires **2-factor authentication**).<br>2. Go to *Rooms and Rates > Connectivity Settings* and choose **Channex** for **both** *Connectivity* and *Bookings*.<br>3. Provide the Expedia Hotel ID for Channex channel creation and map all rooms/rates before activating. |

---

## 4. Certification Everyspace Must Pass Before Going Live

Before receiving production API credentials, Everyspace must pass **Channex's 5-stage PMS Self-Certification** (`https://docs.channex.io/api-v.1-documentation/pms-certification-tests`):

1. **Stage 1 — Build real event-driven integration in free Staging (`staging.channex.io`):**
   - Domain/DB change detection pushing **delta ARI updates** immediately when a host saves changes (batched 30–60s; payload `<10 MB`). Periodic timer-based full syncs (e.g., every 5 minutes) are **explicitly rejected** (max 1 off-peak full sync per 24h if needed).
   - Outbox/queue respecting rate limits (**current limit: 10 Restrictions + 10 Availability reqs/min/property**; planned account/key caps `600`/`1,800` req/min) plus `429`/`5xx` retry backoff.
   - Webhook / `GET /api/v1/booking_revisions/feed` consumer + mandatory booking acknowledgement (`POST /api/v1/booking_revisions/:id/ack`) without polling `GET /bookings`.
   - Internal-to-Channex UUID mapping layer and `property_type` + `timezone` set on every property (`Property Setup` check).
2. **Stage 2 — Execute the 14 Certification Scenarios via Everyspace's UI:**
   - Single-unit / single-rate vacation-rental platforms may configure staging with **1 Room Type + 1 Rate Plan** instead of the 2-room / 4-rate hotel template and note adapted tests (`3–8`) on the form.
   - Scenarios cover: **Test 1** Full Sync (500 days varied data in 2 API calls: 1 Availability + 1 Restrictions), **Tests 2–8** single/multi-date & multi-rate batched 1-call updates for rates, min stay, stop sell, CTA/CTD/max stay, and half-year ranges, **Tests 9–10** single & multi-date availability updates, **Test 11** create/modify/cancel a test booking (Booking.com staging test account or Booking CRS app) + ACK, **Test 12** rate-limit verification, **Test 13** delta-only commitment, and **Test 14** Extra Notes (min stay mode, unsupported restrictions, multi-rate support, CC / PCI posture).
   - Standalone scripts, Postman collections, or dedicated "certification UIs" are **explicitly rejected**.
3. **Stage 3 — Submit Certification Form:** Submit the Google Form with Channex `task` UUIDs from each scenario plus explanations of any skipped/adapted tests. Channex reviews payloads for synthetic/uniform placeholder values before booking a call.
4. **Stage 4 — Live Screenshare Review:** Everyspace engineers share their screen and execute scripted and ad-hoc actions (e.g., *"change this price to 250 and this min-stay to 3"*) inside the **real Everyspace UI** while Channex verifies live API logs, codebase paths, outbox/queue, and retry logic.
5. **Stage 5 — Production Access:** If Stage 4 passes, Channex issues production credentials (no certification fee).

*Separate OTA-level certification required for Everyspace?* **`not stated`** in Channex's documentation (Channex documents OTA connectivity via Channex's own OTA connections once Everyspace passes Channex certification and the host authorizes Channex per property; any separate commercial vetting or approval required directly by Airbnb, Vrbo, Booking.com, or Expedia under those OTAs' own partner programs is **`not stated`** in Channex's docs).

---

## 5. Published Costs & Worked Examples (10, 100, and 1,000 Hosts × 1 Listing)

From `https://channex.io/pricing` (all prices **exclude VAT**; staging at `staging.channex.io` is free; no setup fee, no certification fee, no booking commission, no minimum properties, 30-day satisfaction refund on first monthly invoice for new customers, cancel with 30 days' notice; Month 1 pro-rated, then billed monthly in advance on the 1st with no mid-month proration/credit):

### Published Rate Card (`WhiteLabel` plan — the only plan)

- **Flat Platform Fee:** **`$130.00 / month`** (includes API access, dashboard, Mapping API, unlimited seats, tech support, onboarding).
- **Per Connected Property / Unit — Channel Manager** (only properties with `>= 1` active OTA connection are billed):
  - **Vacation Rentals (`$0.50` standard):**
    - `0–1,999` units: **`$0.50` / unit / month**
    - `2,000–3,999` units: **`$0.45` / unit / month**
    - `4,000–6,999` units: **`$0.40` / unit / month**
    - `7,000+` units: **`$0.30` / unit / month**
  - **Hotels (`$7.00` standard):**
    - `0–499` properties: **`$7.00` / property / month**
    - `500–999` properties: **`$6.00` / property / month**
    - `1,000–1,999` properties: **`$5.00` / property / month**
    - `2,000+` properties: **`$4.00` / property / month**
- **Optional Add-On — Chat & Reviews:**
  - Vacation Rentals: **`+$0.50` / unit / month** (volume discounts on Chat & Reviews: `not stated`)
  - Hotels: **`+$7.00` / property / month** (volume discounts on Chat & Reviews: `not stated`)
- **Published Conditional / Usage Charges:**
  - **Duplicate channel connection:** **`$1.00 / month`** per additional connection when one property connects to the *same* OTA twice or more (first connection per OTA is included; e.g., connecting once each to Airbnb + Booking.com + Vrbo + Expedia incurs `$0` duplicate fee).
  - **Stripe tokenisation:** **`$0.02 / transaction`** (optional; only if sending guest card details directly from Channex to Stripe).
  - **Property size overages** (included allowance: **50 room types and 10 rate plans/room type** for Vacation Rentals; **20 room types and 200 rate plans/property** for Hotels):
    - Vacation Rental rate plan over 10 per room type: **`$0.05` / month** each (VR room type over 50 overage: **`not stated`** on pricing page).
    - Hotel room type over 20: **`$1.00` / month** each (capped at `$7`/property).
    - Hotel rate plan over 200: **`$0.05` / month** each (capped at `$7`/property).

### Monthly Cost Arithmetic for Single-Listing Hosts

Everyspace hosts list individual homes/rentals modeled as **Vacation Rentals** (each host = 1 active unit on the `$0.50/unit` tier, since all three sizes are below the `2,000`-unit discount threshold; per the pricing page calculator script, threshold discounts apply once count reaches each threshold). *Hotel-classified totals are shown below only for completeness if Channex classified a property as a hotel (`$7.00` / `$5.00`).* All figures exclude VAT and assume 1 OTA connection per channel (no duplicate-OTA fees, Stripe tokenisation, or size overages).

| Portfolio Size | Classification Used | Base Channel Manager Arithmetic | Base Total / mo | Effective Cost / Host | With Chat & Reviews Add-On (`+$0.50/unit` VR or `+$7/prop` Hotel) |
| --- | --- | --- | --- | --- | --- |
| **10 hosts (10 units)** | Vacation Rental | `$130.00 + (10 × $0.50) = $130.00 + $5.00` | **`$135.00`** | `$13.50` | `$135.00 + (10 × $0.50) = $140.00 / mo` |
| **100 hosts (100 units)** | Vacation Rental | `$130.00 + (100 × $0.50) = $130.00 + $50.00` | **`$180.00`** | `$1.80` | `$180.00 + (100 × $0.50) = $230.00 / mo` |
| **1,000 hosts (1,000 units)** | Vacation Rental *(still `< 2,000` discount)* | `$130.00 + (1,000 × $0.50) = $130.00 + $500.00` | **`$630.00`** | `$0.63` | `$630.00 + (1,000 × $0.50) = $1,130.00 / mo` |
| *10 hosts (if Hotel)* | *Hotel* | *`$130.00 + (10 × $7.00) = $130.00 + $70.00`* | *`$200.00`* | *`$20.00`* | *`$200.00 + (10 × $7.00) = $270.00 / mo`* |
| *100 hosts (if Hotel)* | *Hotel* | *`$130.00 + (100 × $7.00) = $130.00 + $700.00`* | *`$830.00`* | *`$8.30`* | *`$830.00 + (100 × $7.00) = $1,530.00 / mo`* |
| *1,000 hosts (if Hotel)* | *Hotel (`1,000+` tier)* | *`$130.00 + (1,000 × $5.00) = $130.00 + $5,000.00`* | *`$5,130.00`* | *`$5.13`* | *`$5,130.00 + (1,000 × $7.00) = $12,130.00 / mo` (add-on discount: `not stated`)* |

---

## 6. What Channex's Terms Say About Data It Passes On

From the **Channex Customer Agreement** (effective 17 August 2026, updated 30 September 2026 at `https://channex.io/policy`) and **Retention Periods** (`https://docs.channex.io/guides/channex-retention-periods`):

- **Ownership of Data (Sec. 5.1–5.2):** *"Your Data"* encompasses all data and content Everyspace or its users submit or generate — property details, room types, rate plans, availability, prices, restrictions, bookings, and guest details. **Everyspace retains all right, title, and interest**; Channex claims no ownership.
- **Purpose-Limited Transmission License (Sec. 2.4, 5.3, 18.3):** Everyspace grants Channex a non-exclusive, worldwide, royalty-free right to host, copy, store, transmit, and process Your Data **solely as necessary to provide the Services** (including transmitting it to the channels and third parties Everyspace chooses to connect), deliver requested support, and comply with law. Channex commits **not to use Your Data for any other purpose**.
- **Strict Non-Approach / No Marketing to Hosts or Guests (Sec. 5.4, survives termination):** Channex expressly agrees: *"We will not approach your customers. We will not use Your Data to contact, market to, or enter into a business relationship with your clients or their guests, other than as necessary to deliver the Services you have asked us to deliver."*
- **Aggregated Usage Statistics (Sec. 5.6):** Channex may generate aggregated, anonymized statistics from platform usage to operate, secure, and improve the Services; such statistics never identify Everyspace, its properties, guests, or data.
- **Data Passed to Third-Party OTAs (Sec. 5.5, 6.2–6.3, 18.1–18.2):** Everyspace is responsible for accuracy, legality, and having permission/rights to transmit data to connected channels, and must enforce anti-spam and no-adult-content rules on its own clients. Once transmitted to third-party OTAs/PMSs/payment providers, those third parties are outside Channex's control and their handling of data is governed by their own agreements and privacy policies.
- **Data Protection Addendum & International Transfers (Sec. 21):** Everyspace (or its property operator) acts as **Controller** and Channex (Channex.io LTD, England & Wales) acts as **Processor** of guest/booking personal data under UK GDPR / Data Protection Act 2018 (and EU GDPR where applicable). Special-category personal data is prohibited unless agreed in writing (Sec. 21.4). Subprocessor list is available on request from `support@channex.io` with 30 days' prior notice before adding/replacing; transfers outside UK/EEA use adequacy decisions, UK IDTA/Addendum, or EU SCCs; personal data breaches must be notified without undue delay.
- **Retention, API Masking, and Deletion (Sec. 13.7, 21.13; Retention Periods; `2026-11-11` Changelog):**
  - Exportable during subscription and for **30 days** after termination, then deleted per Security Policy.
  - **Bookings:** deleted **6 months** after checkout.
  - **Credit cards:** deleted **7 days** after checkout or cancellation (and omitted via API once acknowledged).
  - **Guest contact masking (from 16 Nov 2026):** once a booking is acknowledged, guest contacts, notes, and raw OTA message are hidden behind `***` from API keys (and omitted from property booking emails).
  - **Logs & Orphaned Entities:** Property/Channel logs retained **3 months**; Webhook logs **7 days**; Live Feed **1 month**; Properties with no channel removed after **90 days**; disabled channels removed after **1 month**.
  - Exact third-party OTA retention periods once received by Airbnb/Vrbo/Booking.com/Expedia: **`not stated`** in Channex's docs (governed by each OTA's own policy under Sec. 18.1).
