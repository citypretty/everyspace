# Ready for the public: checklist (brief 8.5)

Status on 2026-12-23: **exists** = on a live page in this repository; **drafted** = in `drafts/`, not published or linked; **missing** = not built.
"Owners" = the two owners. Code presence does not prove that something works on the live service.

| item | status | what is left | who decides |
|---|---|---|---|
| Landing clarity | exists (`index.html`) | ask a few first-time visitors what the page does | owners |
| Description | exists (meta description on `index.html`, `estimate/`, `host/`) | proposals in `docs/seo-sharing.md`; the Host Console one promises "no double bookings" | owners |
| First-time guide | drafted (`drafts/help.html`); exists for set-up inside the Host Console | publish and link | owners |
| Examples | exists (three idea cards on the homepage); drafted worked examples (`drafts/examples.html`) | publish and link | owners |
| Help | drafted (`drafts/help.html`) | publish and link | owners |
| FAQ (12 questions) | drafted (`drafts/help.html`) | settle price and account deletion answers | owners |
| Feedback | drafted (`drafts/contact.html`) | contact email | owners |
| Bug report | drafted (`drafts/contact.html`) | contact email, who reads it | owners |
| Contact | drafted (`drafts/contact.html`) | contact email, response time, security address | owners |
| Privacy | drafted (`drafts/privacy.html`); short notice exists in the homepage and estimator footers; Host Console has none | every `[DECIDE]`; the team-visibility sentence | owners and lawyer |
| Terms | drafted (`drafts/terms.html`) | every `[DECIDE]`; warranty, liability, law | owners and lawyer |
| Data credits | drafted (`drafts/data-credits.html`); short footer credits exist | County, FCC, Census and other county terms; Inside Airbnb question | owners and lawyer |
| Honest limits | drafted (`drafts/how-estimates-work.html`); confidence and rule notes exist in the estimator | publish and link from the estimate | owners |
| Account deletion | exists in code (Account screen, `delete-account` function) | confirm the function and its database change are live, test with a test account | owners |
| Data export | partial: payout totals and entries as CSV; full export missing | build full export, or answer requests by hand | owners |
| Page titles | exists (`index.html`, `estimate/`, `host/`, reset, 404) | see `docs/seo-sharing.md` | owners |
| Sharing previews | missing (no Open Graph tags or preview image) | spec in `docs/seo-sharing.md` | owners |
| Accessibility | partly: drafts have semantic headings, a skip link and work without JavaScript; live pages have no recorded audit | keyboard, screen reader and contrast pass on live pages and drafts | owners |

## Before publishing any draft
1. Replace every `[DECIDE]` and `<contact email>`.
2. Remove the draft banner and `noindex` only on the pages approved.
3. Re-check each claim against the live service: calendar schedule, photo labels, account deletion, sign-up source and estimate counting (their database functions are not in `platform/supabase/migrations`).
4. Link the pages from the live footers (another change; these drafts edit no live page).
