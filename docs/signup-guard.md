# Sign-up guard

**Status (2026-12-23): built and tested on a computer only. Nothing is applied to the live project. Every switch is off.**

## In plain words

Think of a doorman at the sign-up door. Before a new account is made, he checks three things:

1. **Do we know you already?** `j.doe+1@gmail.com` and `jdoe@gmail.com` are the same mailbox, so they count as one person. The second try sees: "You already have an account. Sign in instead."
2. **Is this a throwaway email?** Addresses that vanish after ten minutes are refused.
3. **Did too many people just come from the same internet address?** After 5 in an hour, or 20 in a day, the next one is asked to come back later.

The same doorman checks people who use the Google button. People who already have an account are never stopped from signing in.

He is a filter, and he can be fooled: someone with two real mailboxes can still make two accounts.

## The numbers

All in one row of `signup_guard.settings`. Change them in the SQL editor, with no new code:
`update signup_guard.settings set ip_per_day = 30;` (an empty limit, `null`, means no limit).

| What | Number | Setting |
|---|---|---|
| New accounts per internet address, per hour | 5 | `ip_per_hour` |
| New accounts per internet address, per day | 20 | `ip_per_day` |
| An account that never confirmed its email stops holding that email after | 24 hours | `unconfirmed_hold` |
| "Unusual rush" signal: last hour is at least | 10 | `spike_min` |
| ...and more than this many times the usual hour (the median of the 47 hours before) | 3 | `spike_factor` |
| Whole guard on or off | on, once the hook is chosen | `guard_on` |

An office, a school or a phone network can share one internet address. If real people are refused, raise the first two numbers.

### Gentle limits per account (a proposal)

| What | Proposed | Built? |
|---|---|---|
| Places per account | 50 | yes, off (`max_places`) |
| Spaces per account, all places together | 300 | yes, off (`max_spaces`) |
| Photos per place | 60 | yes, off (`max_photos_per_place`) |
| Size of one photo | 10 MB | no: set it on the Storage bucket ("Restrict file size") |
| Requests per minute per account | 60 | no: it belongs in the edge functions, not in the database |

Turn on the three built ones with `update signup_guard.settings set account_limits_on = true;`. Someone already above a limit keeps everything; only new additions are refused. This part sits between `BEGIN OPTIONAL SECTION` and `END OPTIONAL SECTION` in the migration and can be cut out. No existing access rule (RLS) is changed.

## The alert

`public.signup_activity()` gives sign-ups for each of the last 48 hours and `spike: true` or `false`. It returns counts only, with no names or emails. Only the server key (`service_role`) can call it, so an admin page must ask through a server function, never from the browser. It does not send a message by itself.

## What is remembered

- The cleaned email next to the account id, in a private part of the database that the website cannot read. It is deleted with the account.
- A scrambled code of the internet address (salted SHA-256), never the address itself. For IPv6, one home counts as one address. The salt is in the same database, so someone holding the whole database could still guess addresses.
- Those codes are deleted after 48 hours by the hourly cleanup (step 4). Without step 4, old ones wait until the next sign-up.

## Owner steps

Each step needs the owner's yes. Do them in this order.

1. **Has Miles seen it?** Miles owns production migrations. Wait for a yes.
2. Take a backup, then apply `platform/supabase/migrations/20261223010000_signup_guard.sql`. The migrations before it must be there first. Nobody is refused yet.
3. In the SQL editor, run `select * from signup_guard.backfill_existing_users();`. It remembers the emails of today's accounts. **Without this step, someone who joined earlier could make a second account.** If two accounts already share an email, both keep working and the answer lists them.
4. Run `platform/supabase/cron/signup_guard.sql` (the hourly cleanup).
5. Supabase dashboard: **Authentication > Hooks**, add a **Before User Created** hook, type **Postgres**, schema `signup_guard`, function `before_user_created`, then save. The guard is now on.
6. Test: sign up with a new email (works), then with the same Gmail plus `+test` (refused).

Something wrong? Turn the hook off on the same page. Everyone can sign up again at once.

### Robot check (off, optional)

A small "are you human?" box. Two choices, pick one:

- **Cloudflare Turnstile:** Cloudflare dashboard > Turnstile > add a widget for the site, copy the Site key and Secret key.
- **hCaptcha:** hcaptcha.com > add the site, copy the Sitekey and Secret key.

Then in Supabase: **Settings > Authentication > Bot and Abuse Protection > Enable CAPTCHA protection**, pick the provider, paste the Secret key, save. The owner types the key; it never goes in this repo.

**Do not switch it on before the sign-up and sign-in pages show the box and send its answer (`captchaToken`).** Otherwise email sign-ups and sign-ins fail. That page work is not done.

## Undo

1. **First** turn the hook off in Authentication > Hooks. If the function goes while the hook is on, every sign-up fails.
2. Run `platform/supabase/migrations/undo/20261223010000_signup_guard.sql`.

It removes the guard, its lists and its cleanup job. Accounts, places, spaces and photos stay. It can be run twice.

## Good to know

- The "you already have an account" message tells a stranger that an email is registered here. That is the price of the friendly message; the limit per internet address counts accepted sign-ups, so it does not slow down this kind of guessing. The robot check does.
- If the guard has an error inside, it lets people in and writes a warning in the database log. If it is too slow (Supabase allows 2 seconds), that one sign-up fails and the person can try again.
- If a sign-up breaks halfway, the email is held for one minute, then free again.
- Accounts made by hand in the Supabase dashboard skip the hook. Their email is still remembered.
- The throwaway list has 407 well-known services, copied from [disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains) (CC0, free to use), commit `5ce4fd9`, read 2026-12-23. The full list has 12,717. New services appear all the time, so some will get through.

## Sources (read 2026-12-23)

- [Before User Created hook](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook): what it receives, how to refuse.
- [Auth hooks](https://supabase.com/docs/guides/auth/auth-hooks): included in the Free plan, 2-second limit, permissions.
- [CAPTCHA protection](https://supabase.com/docs/guides/auth/auth-captcha).
- [Supabase Auth source code](https://github.com/supabase/auth): Google sign-ups and invitations call the hook too.

## Has Miles seen it?

**Not yet.** Miles needs to look at the migration, the new triggers on `auth.users`, `properties`, `spaces` and `property_photos`, and the order of the owner steps.

- [ ] Seen by Miles
- [ ] Owner said yes to apply
