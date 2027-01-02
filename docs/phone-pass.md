# Phone pass, 390 x 844

Script: `node tests/phone-pass.mjs` (serves the site on 127.0.0.1, port 4233, and refuses every other address). `PHONE_SHOTS=<folder>` sets where the full-page screenshots go; `PHONE_WIDTH=1280` takes the desktop pictures. The signed-in Host Console runs on the mocked backend and made-up account of `tests/host-nav.e2e.mjs`.

Measured: sideways scroll, buttons, button-like links and fields under 44 px in height or width, text under 12 px. Views: home, the booking window, the first estimate screen and "enter details myself", Host Console signed out and signed in (with data, new account, Manager tab), and the booking demo and manage pages.

## Result

- No view scrolls sideways.
- Our own pieces (booking button and window, demo player, lot drawing's tap targets, first-visit card, Google button, booking demo and manage pages): no finding, so no CSS of ours changed.
- The other team's pages: 116 findings (a label seen with two sizes or two texts counts twice), all fixed with sizes only, on phones and narrow windows (`estimate/app.css` up to 700 px wide, `host/index.html` up to 800 px). Nothing changes on a wider screen.

## For Miles

| page | element | what is wrong | suggested fix |
|---|---|---|---|
| home | labels inside the lot drawing (`assets/home-lot-map.svg`) | about 11 px on a 390 px phone (16 px in a drawing shown at 0.68 of its size). The script does not see text inside a picture | 18 px was tried and dropped: "Front yard" then runs over the small tree and "Backyard" touches the pool. Move those two drawings or labels, then use `font-size: 18px` in the `max-width: 400px` rule |
| estimate, results | lot map buttons (`estimate/lot-map.css`: `.lm-actions .btn`, `.lm-ctl .btn`, `.lm-editbtns .btn`, `.lm-compact .btn.sm`, `.lm-phone …`) | 30 to 40 px high according to the CSS; these screens were not measured | `min-height: 44px` on phones |

## Not covered

- The estimate results screens (they need the public map services, which the script refuses).
- The Manager tab's permission table, the guest messages list and the expenses list: the mocked backend does not load them. The permission menus and fields have the 44 px rule, unmeasured.
- The mock screens inside the demo player are a picture of the app, so their drawn buttons are not counted as tap targets. Their text was measured.
- Plain text links inside sentences or lists.
