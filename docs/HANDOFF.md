# Hand-off between Everyspace and other apps

How another app (City Pretty first) opens the Everyspace estimator on one property, and how it reads back what the estimator found.
Nothing in either direction carries personal data: no name, e-mail, account, listing link, guest or host data.

## 1. Into Everyspace: open the estimator on one property

```
https://citypretty.github.io/everyspace/estimate/?parcel=lac-ain:<AIN>&scope=whole#address=<url-encoded address>
```

| Part | Required | Meaning |
|---|---|---|
| `#address=` (or `?address=`) | yes | The street address, URL-encoded, as the other app shows it (`200 Sample Ave, Los Angeles, CA 90066`). The assessor's own form with no commas (`200 SAMPLE AVE LOS ANGELES CA 90066`) is read too: the street ends at its suffix (AVE, ST, BLVD, …). |
| `parcel=` (query or fragment) | no | The Los Angeles County assessor parcel number (AIN), 10 digits, dashes allowed (`9990-001-001`), or the shared property key `lac-ain:<AIN>` (`lac-ain:9990001001`). With no address, the parcel opens at the assessor's own site address. |
| `scope=` (query or fragment) | no | What the owner controls: `whole` (the whole property) or `unit` (one home in it). Kept in the address bar. Applied once, where the page asks "whole property or one unit?" (a parcel with 2+ homes); echoed in the summary as `ownershipScopeFromLink`. |
| `unit=` | no | With `scope=unit` only: the unit label (letters, digits, `-`, up to 10 characters). |
| `feasible=0` | no | Escape to the older page (best combination of every option, no feasibility step). "Feasibility before price" (section 3) is the default; `feasible=1` is still accepted. |
| `listed=insideairbnb` | no | Private testing only: Inside Airbnb listed asking prices (card and prices). They are OFF by default and need the aggregate file, which is not in the published build (`docs/listed-prices-private-testing.md`). `listed=0` is accepted and means the same as leaving it out. |

What the estimator does with them:

- **With a parcel number** it opens exactly that parcel from the LA County assessor layer (`core/property-identity.js`). The parcel is
  authoritative for opening even when the address text cannot be read (it is then shown as the record's own address, with a question). It then
  compares the parcel's own street address (situs) with the address given. If they are the same street address, the property opens with no
  question. If they differ, or the parcel number is not found, it **asks**: "The parcel number handed over (…) is at …, not at the address
  given (…). Is … your property?" "Yes" opens that parcel at its own address; "No" goes back to the address box. It never mixes the two
  and never quietly opens a different property.
- **Without a parcel number** it looks the address up. A match in a different city from the one typed is never accepted silently: the page
  says "Outside the area on file: …" and asks the owner to confirm the place found, or to edit the address (`core/place-check.js`).
- **Settings in the link survive** the address loading: only the switches above are kept in the address bar, exactly as given
  (`core/url-switches.js`). Anything that would change a number (`price=`, `nights=`, …) is dropped, as before. The parcel number is used for
  the first lookup only and is not kept.

Only Los Angeles County parcel numbers are understood. Other places open by address only.

## 2. Out of Everyspace: the property summary

On the default page (not with `?feasible=0`), the earnings page ends with "Summary for other apps": a JSON document the owner can copy (button "Copy summary").
Built by `core/handoff-summary.js` `buildSummary`; schema id `everyspace.property-summary/1`.

```json
{
  "schema": "everyspace.property-summary/1",
  "generatedAt": "2026-12-19T20:00:00.000Z",
  "address": "200 Sample Avenue, Los Angeles, CA, 90066",
  "parcelId": "9990001001",
  "property": { "useType": {"value": "single_family", "tag": "estimated", "source": "…"}, "units": {…}, "bedrooms": {…},
                "livingAreaSqft": {…}, "lotAreaSqft": {…}, "backYardSqft": {…}, "drivewaySqft": {…}, "garage": null, "pool": null },
  "ownership": "house",
  "case": "owner_lives_here",
  "realisticNet": { "centsPerYear": {"low": 517400, "high": 980600}, "optionIds": ["private_room"], "note": "Feasible options only: …" },
  "grossPotential": { "centsPerYear": {"low": …, "high": …}, "note": "Before costs, every option with a figure, feasible or not. Not income to count on." },
  "options": [
    {
      "id": "private_room", "label": "Private room", "stay": "short",
      "feasible": "yes", "excludedBecause": [],
      "legal": { "status": "allowed", "text": "…" },
      "physical": { "status": "fits", "text": "3 bedrooms on file: one can be rented while another stays yours." },
      "grossCentsPerYear": {"low": …, "high": …}, "netCentsPerYear": {"low": …, "high": …},
      "priceRange": { "lowCents": 8300, "highCents": 16400, "per": "night", "grossCentsPerYear": {…}, "adjustments": ["…"], "caveats": ["…"] },
      "assumptions": [ {"key": "unitsPerMonth", "label": "Rented per month (occupancy)", "value": 12, "unit": "night", "assumed": true, "source": "…"} ],
      "costsNotIncluded": ["…"], "conflictsWith": ["entire_home"],
      "sources": ["https://…"], "confidence": "low"
    }
  ],
  "sources": ["https://…"],
  "caveats": ["…"]
}
```

Field rules:

- Money is in **cents per year**, always a `{low, high}` range or `null` (no figure). Never 0 for "unknown".
- `feasible` is `yes` (allowed by a verified local rule, physically fits, has a figure), `no` (not allowed, or does not fit) or `unknown`
  (rules not on file, a fact not on file, or no figure). Only `yes` options can be in `realisticNet`, and options that cannot run together
  (`conflictsWith`) are never added up.
- `legal.status` is `allowed`, `not_allowed` or `not_on_file`. `physical.status` is `fits`, `does_not_fit` or `not_known`.
- `stay`: `short` (under 30 nights), `mid` (30+ day stay), `lease` (12-month lease); the three are separate markets with separate rules.
- `priceRange` is present only when the price came from listed asking prices (Inside Airbnb, CC BY 4.0). Those are what hosts ask, not
  earnings; occupancy is always an assumption (`assumptions[].assumed`).
- `ownership`: what the owner said they own (`house`, `condo` = one unit in a building, `building` = the whole building, `land`), or null.
  On a parcel with 2+ homes no summary or link is made until this is said: the figures would be the whole lot's.
- Each `property` fact keeps its `tag` (`measured`, `estimated`, `owner-confirmed`) and `source`.

Added 2026-12-19 (same schema id; readers ignore fields they do not know):

- `propertyKey`: the shared property identity key `lac-ain:<AIN>` when one assessor parcel matched; null otherwise.
- `rulesPlace`: `{city, unincorporated, county}`: the local rules applied, from the assessor record's tax-rate city (not the mailing city).
- `ownershipScope`: `whole` or `unit`, from the one scope decision (`core/lot-scope.js` `whichPart`; no summary is built while it is unsaid); `unit`: the unit label when one unit, never the record's own label on a parcel with 2+ homes unless the owner gave the same unit; `ownershipScopeFromLink`: `{scope, unit}` as a link said it.
- `reopenLink`: an estimator link that opens exactly this parcel with the same scope (`?feasible=1&parcel=lac-ain:<AIN>&scope=…#address=…`).
- per option: `priceBasis` (`default assumption` = no reusable local price source found, `listed asking price`, `commercial comparison`, `owner`), and `priceRange.kind`, `priceRange.source`, `priceRange.sourceUrl`. A commercial comparison has `lowCents`/`highCents` null (one price when rented) and its yearly ceiling. A 12-month lease carries `benchmark` (`kind: "area-rent"`, HUD FMR, `monthlyCents`, `label`): an area-level gross rent shown beside it and used in no figure; `priceBasis` is never `area rent` (since 2026-12-19).

### 2b. The compact form (formVersion 2) for links

The full summary is now longer than a link may carry (the 16,000-character `#es=` limit both apps apply). `compactSummary(full)` gives the form a
link carries: the same `schema` id, plus `"form": "compact"` and `"formVersion": 2`. It keeps the identity fields, `realisticNet`,
`grossPotential`, and per option `id`, `label`, `stay`, `feasible`, `legal` (`status` and a short `text`), `physical.status`, gross and net,
`priceBasis`, `priceRange` (`kind`, `lowCents`, `highCents`, `per`), `conflictsWith`, `confidence`, and `sourceIds` pointing into one
`sourceTable` (`{"s1": "https://…"}`; `sources` lists the same URLs once). Per-option `sources` is an empty list. It drops assumption prose,
adjustments, caveats and cost lists. If it is still over the limit, options that are neither feasible nor in the realistic net are dropped
(`optionsLeftOut` counts them), then the legal-status text. "Open in City Pretty" on the page opens
`https://city-pretty-phi.vercel.app/#es=<compact>`; "Copy the summary" and "Download summary (.json)" give the full form.

### Passing it in a link

`encodeSummary(summary)` gives URL-safe text (base64url of the UTF-8 JSON); `decodeSummary(text)` reads it back strictly (wrong schema, not
JSON or over 16,000 characters gives `null`); put the compact form in a link. Suggested shape for the receiving app: `https://<receiving app>/…#es=<encoded summary>`.
Put it in the fragment (`#`), never the query (`?`), so it is not sent to any server. City Pretty does not read it yet.

## 3. Feasibility before price (the default; `?feasible=0` for the older page)

On by default since the baseline rerun (the property-specific view was invisible to a normal visitor behind the switch). The
Host Console's quick scan (`estimate/quick-scan.js`) uses the same identity lookup, ownership scope, sourced prices and feasibility
check; the "Add to the Host Console" link carries the property key (`parcel=`), `scope=` and `feas=net` (the realistic net's options) or
`feas=unconfirmed` (no option was confirmed feasible, so the upper estimate's options are carried and the Host Console says they were not
checked). On the page:

- Every option first gets a plain status: rules (allowed / not allowed / rules not on file), physical fit from the records and measured
  outlines (never assumed), conflicts with other options, running costs on file vs assumed, and demand evidence (listed supply only).
- The headline is a realistic **net** range from feasible options only; the gross potential is shown separately; the earlier upper
  estimate stays below with its rule warnings.
- A lot with two or more homes is never priced as one "entire home". An owner of one unit is asked for their own unit's facts; the
  building's totals are not shown as the unit's.
- Accommodation prices use Inside Airbnb listed asking prices (median, middle half as the uncertainty) with every adjustment written out.
  Nightly options use short-stay listings (minimum stay under 30 nights); 30+ day stays use monthly-stay listings (minimum 30 nights or
  more). A 12-month lease gets no price from this data. An ADU is compared with listings their hosts called "Entire guesthouse" or "Entire
  guest suite": Inside Airbnb has no ADU field.
