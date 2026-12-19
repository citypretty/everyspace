# Sign-in email links: addresses and settings

Everyspace signs hosts in with Supabase Auth from the browser (`host/index.html`, supabase-js 2.45.4, which bundles
auth-js 2.65.0). This page lists where sign-in emails send people, what the site does with each kind of link, and the
settings the owner must set in the Supabase dashboard. The site cannot change those settings itself.

## Canonical address

**https://citypretty.github.io/everyspace/** is the canonical production address. It is defined once, in
`host/auth-urls.js` (`CANONICAL_BASE`). Pages served from any of these hosts ask Supabase to send email links to the
canonical address:

- `citypretty.github.io` (GitHub Pages)
- `everyspace-theta.vercel.app` (Vercel)
- `www.milessilverman.com` (passes GitHub Pages through, see README)

Any other host (localhost, a Vercel preview) uses its own address, so local tests never point at production.

| Email | Requested return address |
|---|---|
| Confirm your account (sign-up) | `https://citypretty.github.io/everyspace/host/` (`emailRedirectTo`) |
| Reset your password | `https://citypretty.github.io/everyspace/host/reset/` (`redirectTo`) |

A host who signs up or resets on the Vercel copy is therefore sent to the GitHub Pages copy. The session is stored per
site, so they stay signed in there.

## Why a reset link opened the estimator (December 2026 report)

Before this change, the Host Console asked for links back to "this same page" (`pageUrl()`). Supabase only honours a
return address that is on the project's **Redirect URLs** list. Otherwise it silently uses the **Site URL**. The host
landed on `https://everyspace-theta.vercel.app/`, which shows the Site URL is set to the Vercel root and the Host Console
address was not on the list. That is inferred from where the host landed. Nobody has looked at the dashboard. The site
root is the estimator, which ignored the reset codes in the address, so there was no form for a new password.

The site now handles this in two ways:

1. **A dedicated page, `host/reset/`.** It reads every kind of link (table below), removes the codes from the address
   before any other script runs, and shows "Choose a new password" (new and confirm, at least 8 characters, show/hide).
   It saves the password, then opens the Host Console signed in, with the note "Password saved".
2. **A safety net.** If Supabase still falls back to the Site URL, the site root (`index.html`), the estimator
   (`estimate/`) and `404.html` forward a sign-in link to `host/reset/` or `host/` on the same site. The query and hash
   are kept exactly. The forwarding script runs first and only reacts to Supabase's own parameters. Its destinations
   are fixed paths, so it cannot be used as an open redirect. Tests: `core/tests/auth-forward.test.mjs` and section 11
   of `tests/signin.e2e.mjs`.

## What each kind of link does now

The client is created with defaults: `flowType: 'implicit'` and `detectSessionInUrl: true` on the Host Console. The
reset page sets `detectSessionInUrl: false` and reads the link itself.

| Arrives as | Produced by | Root / estimator / 404 | `host/reset/` | `host/` |
|---|---|---|---|---|
| `#access_token=…&refresh_token=…&type=recovery` | default Reset Password email (`{{ .ConfirmationURL }}`), implicit flow | forwards to `host/reset/` | `setSession`, then shows the form | still handled as before (in-page "Set a new password") |
| `#access_token=…&type=signup` / `magiclink` / `email_change` | Confirm signup, Magic Link, Change Email (default templates) | forwards to `host/` | signs in, then opens the console with a note | supabase-js signs the host in |
| `#access_token=…&type=invite` | Invite user | forwards to `host/reset/` (an invited host has no password yet) | shows the form | signs in |
| `?token_hash=…&type=…` | custom templates that link with `{{ .TokenHash }}` | forwards to `host/reset/` | `verifyOtp`. A recovery or invite shows the form, anything else opens the console | not handled |
| `?code=<uuid>` | PKCE flow (not used by this site today) | forwards to `host/reset/` | `exchangeCodeForSession`. This only works in the browser that asked for the link, and the page says so otherwise | not handled |
| `#error=…&error_code=otp_expired&error_description=…` (or the same in `?query`) | expired, already used or refused link | forwards to `host/reset/` | "This link no longer works" plus "Send a new link" | reset form with the same message (hash form only) |
| anything else (`#earn`, `#address=…`, `?listed=…`) | not a sign-in link | stays put | "Reset your password" request form | normal |

The reset page never logs or shows the codes. It keeps them only in memory until they are used.

## Settings the owner must set (Supabase dashboard → Authentication → URL Configuration)

These settings live in the hosted project, so only the owner can change them. Nothing in this repository changes them.

**Site URL**

```
https://citypretty.github.io/everyspace/
```

**Redirect URLs** (add each line. Trailing slashes matter, so copy exactly)

```
https://citypretty.github.io/everyspace/host/
https://citypretty.github.io/everyspace/host/reset/
https://everyspace-theta.vercel.app/host/
https://everyspace-theta.vercel.app/host/reset/
http://localhost:9990/**
http://127.0.0.1:9990/**
```

- The two GitHub Pages lines are the ones the site asks for today.
- The Vercel lines are needed only if someone serves an older copy, or if `CANONICAL_BASE` is ever moved to Vercel.
- The localhost lines are for manual testing against the real project from `npm run serve 9990`. Leave them out if
  nobody does that. Automated tests never reach Supabase.
- Supabase accepts `*` and `**` wildcards in this list. Check the dashboard's own help text for the syntax it accepts
  before using wildcards for production addresses.

**Email templates that rely on these addresses** (Authentication → Email Templates)

| Template | Link variable to keep | Uses |
|---|---|---|
| Confirm signup | `{{ .ConfirmationURL }}` | `emailRedirectTo` → `host/` |
| Reset Password | `{{ .ConfirmationURL }}` | `redirectTo` → `host/reset/` |
| Magic Link, Change Email Address, Invite user | `{{ .ConfirmationURL }}` | Site URL, unless the call names a return address |

`{{ .ConfirmationURL }}` passes through Supabase's `/auth/v1/verify`, which honours the return address only if it is on
the list above. A template that builds its own link from `{{ .SiteURL }}` plus `{{ .TokenHash }}` also works, as long as
it points at `…/host/reset/`. The site root forwards it there in any case.

## Not verified

- Real emails were not sent or opened. All tests use a mocked Supabase backend and a stand-in for supabase-js.
- The dashboard values above have not been checked against the live project.
- The `token_hash` and PKCE paths follow auth-js 2.65.0's source. They have not been tried against the live service.
