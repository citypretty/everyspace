# Sign-up guard

**Status (2026-12-23): built and tested on a computer only. Nothing is applied to the live project. Every switch is off.**

## In plain words

Think of a doorman at the sign-up door. Before a new account is made, he checks three things:

1. **Do we know you already?** `j.doe+1@gmail.com` and `jdoe@gmail.com` are the same mailbox, so they count as one person. Only a real account counts: its email was confirmed, or it has a place. Typing someone else's email and never confirming it keeps nobody out.
2. **Is this a throwaway email?** Addresses that vanish after ten minutes are refused.
3. **Did too many tries just come from the same internet address?** After 30 in an hour, or 100 in a day, the next one is refused for a while.

Whatever the reason, he always says the same sentence, so he does not tell strangers who has an account:

> We could not create an account. If you already have one, sign in or reset your password with the exact email you first used. Otherwise, try another email, or try again in a few hours.

The same doorman checks people who use the Google button. People who already have an account are never stopped from signing in.

He is a filter, and he can be fooled: someone with two real mailboxes can still make two accounts, and the internet address can perhaps be faked (see below). **He must not be the only protection: the robot check is the real defence against robots.**

## The numbers

All in one row of `signup_guard.settings`. Change them in the SQL editor, with no new code:
`update signup_guard.settings set ip_per_day = 60;` (an empty limit, `null`, means no limit).

| What | Number | Setting |
|---|---|---|
| Tries per internet address, per hour | 30 | `ip_per_hour` |
| Tries per internet address, per day | 100 | `ip_per_day` |
| "Unusual rush" signal: last hour is at least | 10 | `spike_min` |
| ...and more than this many times the usual hour (the median of the 47 hours before) | 3 | `spike_factor` |
| Whole guard on or off | on, once the hook is chosen | `guard_on` |

An office, a school or a phone network can share one internet address. If real people are refused, raise the first two numbers. Tighten them only from real numbers.

What counts as a try: an account that was created, and a refusal (known or throwaway email). What does not: a sign-up whose confirmation email could not be sent, and tries made while already over the limit. A sign-up in progress counts for 15 seconds, so a burst cannot slip past. Invitations sent by one server share that server's limit.

### Can the internet address be trusted?

**Not proven, so the limit per address is best effort.** Supabase's page on the hook shows an `ip_address` but does not say where it comes from. In the Auth source code it is the first address in the `X-Forwarded-For` header, which a visitor may be able to write themselves. (A server that holds a secret key can also send `Sb-Forwarded-For`, if that option is on.) If it can be faked, a robot can dodge the limit, or use up the limit of a school or an office so that real people there are refused.

**Test on a staging project, never on the live one:**

1. Apply the migration, then create a temporary hook that lets everyone in and writes down what it receives:
   ```sql
   create table signup_guard.ip_test (at timestamptz default now(), seen text);
   grant insert on signup_guard.ip_test to supabase_auth_admin;
   create function signup_guard.ip_test_hook(event jsonb) returns jsonb language plpgsql set search_path = '' as $$
   begin
     insert into signup_guard.ip_test (seen) values (event #>> '{metadata,ip_address}');
     return '{}'::jsonb;
   end $$;
   grant execute on function signup_guard.ip_test_hook(jsonb) to supabase_auth_admin;
   ```
   Select `ip_test_hook` in **Authentication > Hooks > Before User Created**.
2. Sign up three times with new test emails, using the staging publishable key:
   ```sh
   curl -X POST "https://STAGING-REF.supabase.co/auth/v1/signup" -H "apikey: STAGING_PUBLISHABLE_KEY" -H "Content-Type: application/json" \
     -H "X-Forwarded-For: 203.0.113.77" -d '{"email":"sample1@example.com","password":"A-long-test-password-1"}'
   ```
   First as written, then with `X-Forwarded-For: 203.0.113.77, 203.0.113.78`, then without that line. Use inboxes you own if staging sends real email.
3. Run `select * from signup_guard.ip_test order by at;`
   - **All three rows show your own real address:** the limit can be trusted. Keep the numbers.
   - **Any row shows `203.0.113.77` or `.78`:** it can be faked. Run `update signup_guard.settings set ip_per_hour = null, ip_per_day = null;` and rely on the robot check.
   - **All rows show the same address that is not yours:** everyone would share one limit. Turn it off in the same way.
4. Run `drop function signup_guard.ip_test_hook(jsonb); drop table signup_guard.ip_test;` after choosing the real hook.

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

`public.signup_activity()` gives sign-ups for each of the last 48 hours and `spike: true` or `false`. It also gives `guard_errors` (how often the guard itself broke in the last 24 hours), `duplicate_accounts`, and `attention`, which is `true` when there is a rush **or** the guard broke. The admin page should show `attention`. It returns counts only, with no names or emails. Only the server key (`service_role`) can call it, so an admin page must ask through a server function, never from the browser. It does not send a message by itself.

## What is remembered

- The cleaned email next to the account id, in a private part of the database that the website cannot read. It is deleted with the account. Next to it: since when the account counts as real.
- A scrambled code of the internet address (salted SHA-256), never the address itself. For IPv6, one home counts as one address. The salt is in the same database, so someone holding the whole database could still guess addresses. The weekly job makes a new salt, which also restarts the counts.
- While a sign-up is in progress, a scrambled code of its email. It is emptied when the account exists, and deleted after an hour otherwise (at the next sign-up or the hourly cleanup).
- When the guard breaks: the time, the place and an error code. Nothing about the person. Deleted after 30 days.
- Those codes are deleted after 48 hours by the hourly cleanup (step 4). Without step 4, old ones wait until the next sign-up.

## Owner steps

Each step needs the owner's yes. Do them in this order.

1. **Has Miles seen it?** Miles owns production migrations. Wait for a yes.
2. Take a backup, then apply `platform/supabase/migrations/20261223010000_signup_guard.sql` at a quiet hour. It needs a very short lock on the accounts table and gives up after 3 seconds if it cannot get it; then just run it again. The migrations before it must be there first. Nobody is refused yet.
3. In the SQL editor, run `select * from signup_guard.backfill_existing_users();`. It remembers the emails of today's accounts. **Without this step, someone who joined earlier could make a second account.** If two real accounts already share an email, both keep working and the answer lists them.
4. Run `platform/supabase/cron/signup_guard.sql` (the hourly cleanup and the weekly new salt).
5. Check that **Authentication > Sign In / Providers > Email > Confirm email** is on. **Without it, Supabase treats every typed email as confirmed, and a stranger could again keep a real person out.**
6. On staging: do the internet address test above and the checks below. Set the limits by the result.
7. Turn on the robot check (below) once the pages support it.
8. Supabase dashboard: **Authentication > Hooks**, add a **Before User Created** hook, type **Postgres**, schema `signup_guard`, function `before_user_created`, then save. The guard is now on.
9. Test: sign up with a new Gmail address and confirm it (works), then with the same address plus `+test` (refused).

Something wrong? Turn the hook off on the same page. Everyone can sign up again at once.

### Checks only a staging project can answer

- [ ] The internet address test above.
- [ ] The dashboard accepts the schema `signup_guard`, and the `postgres` role can create and drop the triggers on `auth.users`.
- [ ] A refusal is still counted: after a refused sign-up, `select outcome from signup_guard.ip_signups` shows `refused`.
- [ ] Break the email sending (wrong SMTP password), sign up: no account, and the row stays `pending`.
- [ ] Sign up with Google: the row becomes `created` and the account is in `signup_guard.account_emails` with `held_since` filled.
- [ ] With `ip_per_hour = 1`, two sign-ups at the same moment: only one works.
- [ ] Both cleanup jobs run in `cron.job_run_details`.

### Robot check (off, needed before the guard is relied on)

A small "are you human?" box. Two choices, pick one:

- **Cloudflare Turnstile:** Cloudflare dashboard > Turnstile > add a widget for the site, copy the Site key and Secret key.
- **hCaptcha:** hcaptcha.com > add the site, copy the Sitekey and Secret key.

Then in Supabase: **Settings > Authentication > Bot and Abuse Protection > Enable CAPTCHA protection**, pick the provider, paste the Secret key, save. The owner types the key; it never goes in this repo.

**Do not switch it on before the sign-up and sign-in pages show the box and send its answer (`captchaToken`).** Otherwise email sign-ups and sign-ins fail. That page work is not done.

## Undo

1. **First** turn the hook off in Authentication > Hooks. If the function goes while the hook is on, every sign-up fails.
2. Run `platform/supabase/migrations/undo/20261223010000_signup_guard.sql`.

It removes the guard, its lists and its cleanup jobs. Accounts, places, spaces and photos stay. It can be run twice.

## Good to know

- **What still leaks:** a hook can only say yes or no. It cannot give Supabase's "check your inbox" answer. So a stranger who tries an address with a new `+tag`, or an extra dot in a Gmail address, and is refused can guess that the mailbox may have an account. The sentence and the code never say so, refusals use up the limit, and the robot check slows this further. An exact repeat of a registered email never reaches the guard: Supabase gives its normal hiding answer.
- **If the guard breaks, it lets people in (fail-open), on purpose:** a broken doorman must not lock out real people. It writes a warning in the database log and a row in `signup_guard.errors`, which turns `attention` on. One exception: if it is too slow (Supabase allows 2 seconds), that one sign-up fails and leaves no row; the person can try again.
- **Late confirmation:** if two sign-ups for one mailbox are both unconfirmed, both can be confirmed later. The guard never blocks a confirmation, because that would lock a person out. So a second account can still appear this way: only the mailbox's owner can do it, and it is listed by `select * from signup_guard.duplicate_accounts();`.
- **Email change skips the hook:** someone with an account can change to a throwaway email or to a variant of a used one. The variant is listed as a duplicate; the throwaway is accepted.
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
