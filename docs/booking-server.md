# The booking server ("Book a 15-minute call")

**Status: built and tested on a computer only. Nothing is live. No email and no calendar invitation can leave yet.**

## In plain words

1. A visitor sees the free times, in their own time zone, and picks one. The time is kept for them for 10 minutes.
2. They type their name and email. We send a 6-digit code to that email. The right code turns the pick into a request.
3. The owners get an email. In the Calls tab they accept, offer another time, or decline.
4. Accepting puts the call in the calendar and sends the invitation with the video link. If the calendar does not answer, the request keeps waiting: a call is never shown as accepted without an invitation.
5. Every email to the visitor after that has a "Change or cancel" link that works without an account. The code email never has it: if somebody mistypes their address, a stranger gets a useless code and nothing more.

Today the calendar and the mailbox are pretend ones. They write down what they would have sent, so we can test everything.

## The rules

| Rule | Value |
|---|---|
| Days and hours | Monday to Friday, 12:00 to 3:00 PM Los Angeles time (the last call starts at 2:45 PM) |
| How far ahead | the next 10 working days that can still be booked, at least 12 hours before the call |
| Calls a day | 6 at most (picks being held count) |
| Holding a time | 1 at a time per network address, and per browser when the page sends a `browser_token`; a new pick frees the one before |
| Code | 6 digits, 10 minutes, 5 tries |
| Codes sent | 3 per held time; 3 an hour and 5 a day per inbox; 5 an hour and 10 a day per network address; 20 an hour and 60 a day for everyone together |
| Open requests | 2 per inbox (waiting for an answer, or accepted and still to come) |
| New requests and moves | together 5 a day per inbox and 6 a day per network address; one booking can be moved 3 times with its link |
| Changing a call | the visitor can cancel or move it only before it starts |
| Emails | 100 a day in total, then sending stops and the admin sees a warning; waiting emails (not codes) go the next day. Codes can use 60 at most, so 40 are always kept for the owners and for visitors who proved their address |
| An email that fails | tried again after 5 minutes, then after 30 (10 minutes for one that got stuck); after 3 failures the admin sees a warning |
| No answer | owners get one reminder after 12 hours; 2 hours before the call the request ends with a kind email and a link to pick again |
| Deleting | bookings and their emails 12 months after the call; picks never confirmed, after 2 days |

**One inbox** means: `ana+1@example.com` counts as `ana@example.com`, and dots do not count at Gmail. The email still goes to the address that was typed.

**One network address** means one IPv4 address, or one IPv6 /64 (what one home gets). People in one office share it, so if two of them book at the same moment, the second pick frees the first one's time. When the address cannot be read, all such visitors share one visitor's limits, with 3 held times at once.

All the numbers are in the single row of `booking_settings`. The Calls tab can change the days, hours, calls a day and notice (3 hours at least); the limits are changed in the database only. The tab can also change days off, "pause bookings", the email texts, who gets the owner emails, and the contact address.

**Weeks and days** are worked out in the visitor's time zone. A Friday 2:45 PM call in Los Angeles is a Saturday in Tokyo. "This week" is the Monday-to-Sunday week that holds the visitor's today; the week after says "next", and anything beyond says "later". The full date is always shown. The owners' hours follow the Los Angeles clock through summer and winter time.

## Where things are

| Path | What it is |
|---|---|
| `platform/supabase/migrations/20261224010000_call_bookings.sql` | the tables, in a private part of the database (`call_booking`), and one server-only door, `call_booking_rpc` |
| `platform/supabase/functions/booking/` | what the website calls |
| `platform/supabase/functions/booking-admin/` | what the admin server calls, with the service key only |
| `platform/supabase/functions/_shared/booking/` | times, codes, emails, checks, the pretend calendar and mailbox |
| `platform/supabase/cron/call_bookings.sql` | the schedules (not run) |
| `platform/tests/call-bookings*.test.ts` | the tests |

Small additions to the contract: `hold` takes an optional `browser_token` (32 to 64 letters, digits or dashes: a random value the page makes and keeps); `settings_get` also gives `mails_not_sent`; `list` also gives `booking_id`, `reason` and `share_estimate`; `manage_get` also gives `can_cancel` and `can_rebook`; `manage_rebook` answers `{status, start_utc, manage_url}`; `counts` answers `{days: [{date, ...}]}` (Los Angeles days, last 90); settings also have `owner_emails`, `contact_email` and `mail_cap_reached`; `preview_email` for `move` takes an optional `start_utc`; `run_jobs` is for the schedule. An action the status does not allow answers `VALIDATION` with `field: "status"`. The emailed links are `<manage page>#manage=<key>`, with `&rebook=1` added when the email asks to pick again.

## Run it on your computer

Nothing here uses the internet or the live project.

```bash
cd platform
npm ci
npm test
```

Not covered by these tests: truly simultaneous database connections (the test database has only one; the rule itself, a unique index, is tested directly), and running inside Supabase's own function server.

**To verify on staging**

1. **The network address.** Which header does Supabase set? We expect `cf-connecting-ip`, which Cloudflare overwrites. If it is missing we use the last entry of `x-forwarded-for`; we never use the first entries or `x-real-ip`, because a visitor can type those. Send forged values of all three and check that the limits still hold. If the last entry turns out to be a Supabase machine, all visitors would look like one person: fix `visitorKey` in `core.ts` before opening.
2. **Many picks at once.** On a throwaway Postgres: 20 `hold` calls at the same moment for one time (1 must win), and 20 for different times on one day (6 must win).

**For the Google card:** visitor text goes into the calendar description, and Google shows HTML there, so pass it through `escapeHtml`.

## Before it touches the live database

Each step needs the owner's clear yes.

1. **Has Miles seen it?** He owns changes to the live database. He should read the migration first.
2. Back up the live database.
3. Apply the migration. It adds one private schema and one function, and changes no existing table. Running it twice is safe.
4. Add to `platform/supabase/config.toml` (this card does not own that file). `booking` has no login and protects itself; `booking-admin` checks the service key itself:

   ```toml
   [functions.booking]
   verify_jwt = false
   [functions.booking-admin]
   verify_jwt = false
   ```

5. Set the function secrets: `BOOKING_BACKEND` (`fake` for a trial), `BOOKING_SECRET` (at least 32 random characters), `BOOKING_MANAGE_PAGE` (the https address of the "Change or cancel" page), and if needed `BOOKING_CONTACT_EMAIL` and `BOOKING_SITE_ORIGIN` (the Vercel address). Without the first three, booking answers "not available".
6. Deploy `booking` and `booking-admin`.
7. In the settings, fill in `owner_emails` and `contact_email`. They are empty on purpose: the code is public, so no address is written in it.
8. Run `platform/supabase/cron/call_bookings.sql` by hand, after saving the service key in Vault as the file explains.

**Do not open the page to real visitors while `BOOKING_BACKEND` is `fake`**: no code would reach them. The Google connection is a separate card, with its own yes.

## How to undo

1. Stop the schedules: the command is at the end of `platform/supabase/cron/call_bookings.sql`.
2. Remove the two functions in the Supabase dashboard.
3. Run `platform/supabase/migrations/undo/20261224010000_call_bookings.sql`. It deletes every booking, so back up first if any are real. A test checks that nothing is left behind.
