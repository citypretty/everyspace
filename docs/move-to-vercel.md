# Moving the public site to Vercel

**Nothing has been moved.** The site is still at https://citypretty.github.io/everyspace/. This page is the plan.

Why move: GitHub Pages cannot send security headers. Vercel can, and `vercel.json` is ready (see `security-headers.md`).

In this page, `NEW` stands for the address Vercel gives you, for example `https://everyspace-something.vercel.app`.

## Two things to decide first

1. **The free plan may not fit.** Vercel's terms keep the free Hobby plan for personal or non-commercial use. Everyspace plans to
   charge hosts. Vercel lists the paid Pro plan at $20 per user per month. This is the owner's decision.
2. **A copy already exists** at `everyspace-theta.vercel.app`. Find out who owns it. If it publishes from this repository, it will
   start using `vercel.json` as soon as that file reaches `main`. You could reuse that project instead of making a new one.

## Steps for the owner

Do them in this order. Visitors notice nothing until step 5.

1. **Create the project.** In the City Pretty Vercel account: Add New, Project, then pick the `everyspace` repository. Framework:
   Other. Leave the build boxes alone, because `vercel.json` fills them in. No secrets are needed. Press Deploy.
2. **Look at it.** Open `NEW/`, `NEW/estimate/`, `NEW/host` (it should become `/host/`) and `NEW/no-such-page`. Run one estimate.
   In the browser's console (View, Developer, JavaScript Console) there should be no line with "Content Security Policy".
3. **Tell Supabase about the new address.** Authentication, URL Configuration, Redirect URLs. Add these two and keep the old ones:

   ```
   NEW/host/
   NEW/host/reset/
   ```

   Then sign in on `NEW/host/`, and try "Forgot your password?" with your own account.
4. **Have a developer change the addresses in the code** (list below), then publish. Next, set Supabase's **Site URL** to `NEW/`.
5. **Turn the old address into a signpost** (next section).

If the `property-profile` function is in use, also add `NEW` to its `ALLOWED_ORIGINS` setting.

### The code change for step 4

| File | Change |
|---|---|
| `host/auth-urls.js` | `CANONICAL_BASE` becomes `NEW/`; add the new host name to `PRODUCTION_HOSTS` |
| `core/handoff-summary.js` | `ESTIMATOR_URL` becomes `NEW/estimate/` |
| `core/tests/auth-forward.test.mjs`, `docs/AUTH-URLS.md`, `docs/HANDOFF.md`, `README.md` | the same address |

Until this is done, sign-in emails sent from `NEW` still work, because an unknown address uses itself.

## How old links keep working

The old site lives in a folder (`/everyspace/`). The new one starts at the top (`/`). So `…github.io/everyspace/host/` must lead to
`NEW/host/`.

GitHub Pages cannot send a real redirect, so it keeps serving one tiny page that forwards people:

1. Make a branch called `old-address` that holds only the page below, saved five times: `index.html`, `404.html`,
   `estimate/index.html`, `host/index.html` and `host/reset/index.html`. Add an empty `.nojekyll` file.
2. In GitHub: Settings, Pages, change the branch from `main` to `old-address`.

```html
<!doctype html>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>Everyspace has moved</title>
<script>
location.replace('NEW' + location.pathname.replace(/^\/everyspace(?=\/|$)/, '').replace(/^\/*/, '/') + location.search + location.hash);
</script>
<p>Everyspace has moved. <a href="NEW/">Open the new address</a>.</p>
```

It keeps everything after the address, so a link with a property in it, or a sign-in email already sent, still works. Any other old
link goes through `404.html`, which forwards it too. Search engines see "not found" for those, which is fine for this site.

`www.milessilverman.com/everyspace/` shows whatever GitHub Pages shows, so it forwards people as well. Its owner can later point it
straight at `NEW`.

Keep the signpost for as long as old links are around. It costs nothing.

## What changes for visitors

- The address in the bar is new. Old links and bookmarks still arrive.
- Hosts sign in once more, because a browser keeps a sign-in per address. Their data is in Supabase and does not move.
- Pages look the same. A new version shows up at once instead of within about 10 minutes.
- Things a browser remembered for the old address, such as photo labels it had already read, start fresh.

## How to undo

1. GitHub, Settings, Pages: change the branch back to `main`. The old address shows the full site again, usually within minutes.
2. Supabase: set Site URL back to `https://citypretty.github.io/everyspace/`. Its Redirect URLs were never removed.
3. Undo the code change from step 4.
4. Leave the Vercel project up for a while, so links to `NEW` keep working.

If only the security rules cause trouble, keep the move. In Vercel, open Deployments, pick the last good one and choose Instant
Rollback, then fix `vercel.json`.

One thing cannot be taken back quickly: browsers remember "always use https" for two years. That is harmless on a `vercel.app`
address. Before using your own domain, make sure all of its subdomains use https.
