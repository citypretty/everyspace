# Titles, descriptions and sharing previews (proposal)

Nothing here is applied. No live page is changed.

## Page text
`og:title` and `og:description` reuse the proposed title and description.

| page | title today | proposed title | proposed meta description |
|---|---|---|---|
| `/` | Everyspace: what could your property earn? | keep | Type your address for a free planning estimate of what parts of your property could earn. No sign-up. |
| `/estimate/` | Everyspace income estimator | Estimate your property’s earning ideas · Everyspace | See ranges for what your rooms, yard, pool, parking or storage could earn. Change the numbers. Planning only. |
| `/host/` | Everyspace Host Console | Keep bookings in one calendar · Everyspace | Bring calendar links from your rental sites into one calendar. Sites refresh at their own pace. |
| `/host/reset/` | Choose a new password · Everyspace Host | keep; add `noindex` | none |
| `404.html` | Page not found | Page not found · Everyspace; add `noindex` | none |
| `everyspace.html` | Everyspace: earlier version has moved | keep (redirect) | none |

The Host Console description today says "with no double bookings". Calendar links refresh with delays, so that cannot be promised. The same applies to the "No double bookings" banner inside the console.

## Tags for `/`, `/estimate/`, `/host/`
| tag | value |
|---|---|
| `og:type` | `website` |
| `og:site_name` | `Everyspace` |
| `og:title` | proposed title |
| `og:description` | proposed description |
| `og:url` and `link rel="canonical"` | the public address of the page [DECIDE: which of the two published addresses is the main one] |
| `og:image` | full https address of the preview image |
| `og:image:width` / `height` | `1200` / `630` |
| `og:image:alt` | Drawing of an example home with its yard, pool and driveway marked. |
| `twitter:card` | `summary_large_image` |

Never put an address or anything typed by a visitor in these tags or in a shared link.

## Social preview image
- 1200 × 630 px PNG, under 300 KB, saved as `assets/social-preview.png`.
- Background `#f6f8f9`, text `#0f1720`, accent `#0f766e`, system sans-serif.
- Left: "What could your property earn?" at about 68 px, then "Free planning estimate" at about 32 px.
- Right: our own lot drawing, adapted from `assets/home-lot-map.svg`, labelled "Example".
- Keep text 80 px from every edge. No money figures, no other company's logo, no real home or person.
- One image serves all three pages.
