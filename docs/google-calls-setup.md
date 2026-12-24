# Connect Google for the calls

**Status: written and tested against a pretend Google only. Nothing is connected. You do the clicks below yourself.**

After this, EverySpace can see **when** you are busy (never why), put the call in your calendar with a Meet link, and send emails from your address. It cannot read your emails.

Google changes its screens often, so a button may be named slightly differently.

## Before you start: two ways to do steps 1 to 4

- **Way A (below):** an "External" project, published. This is the way first planned.
- **Way B, simpler, newer: Google's "Personal mode".** It is made for an app that only its owner uses. According to Google there is no warning page, no 7-day limit and no "Publish app". Only the account that created the project can connect, which is what we want. It cannot be changed to another mode later, and an existing project cannot be turned into one.

Steps 1 to 3 are shared by the three City Pretty sites. **If they are already done for another site, use that same project and start at step 4.** If nothing exists yet, choose A or B once, for all three.

For way B: open `https://console.cloud.google.com/auth/overview/personal`, choose **Create a new project**, choose **Web application**, add the address from step 4, tick the terms, press **Continue**, copy the client ID and secret, then do step 2 and go to step 5.

## The steps (way A)

**1. Make a separate project.** Sign in to `https://console.cloud.google.com` with the City Pretty Google account. Open the project list at the top, press **New project**, name it `City Pretty Calls`, press **Create**, and select it.
Do not reuse the project for "Sign in with Google": visitors would then see the warning meant only for you, and disconnecting the calls could break their sign-in.

**2. Switch on two services.** Go to **APIs & Services > Library**. Search `Google Calendar API`, open it, press **Enable**. Do the same for `Gmail API`.

**3. Describe the app and publish it.**
1. Open **Google Auth Platform** and press **Get started**.
2. App name `City Pretty Calls`, your support email, **Next**. Choose **External**, **Next**. Your contact email, **Next**. Read and tick the policy box, **Continue**, **Create**.
3. Open **Data Access**, press **Add or remove scopes**. Under **Manually add scopes**, paste these lines, then press **Add to table**, **Update** and **Save**:
   ```
   openid
   https://www.googleapis.com/auth/userinfo.email
   https://www.googleapis.com/auth/calendar.freebusy
   https://www.googleapis.com/auth/calendar.events.owned
   https://www.googleapis.com/auth/gmail.send
   ```
4. Open **Audience** and press **Publish app**. The status must say **In production**. Google may say the app needs verification; you do not need to ask for it while you are the only user.

In "Testing", Google cancels the permission after 7 days. If you connected during "Testing", connect again after publishing.

**4. Make the key pair for EverySpace.**
1. Open **Clients**, press **Create client**, choose **Web application**, name it `EverySpace calls`.
2. Under **Authorized redirect URIs**, add exactly this, with your Supabase project reference in place of `<project-ref>`:
   ```
   https://<project-ref>.supabase.co/functions/v1/booking-google-connect/callback
   ```
3. Press **Create**. Copy the client ID and the client secret now: Google shows the full secret only once.
4. On your Mac, open Terminal and run this to make the encryption key. Copy the line it prints:
   ```bash
   openssl rand -base64 32
   ```
5. In the Supabase dashboard, open the project, then **Edge Functions > Secrets**, and add:

   | Name | Value |
   |---|---|
   | `BOOKING_GOOGLE_CLIENT_ID` | the client ID |
   | `BOOKING_GOOGLE_CLIENT_SECRET` | the client secret |
   | `BOOKING_GOOGLE_ACCOUNT` | the Google address that receives the calls, spelled as Google shows it |
   | `BOOKING_GOOGLE_TOKEN_KEY` | the line from Terminal |
   | `BOOKING_ADMIN_PAGE` | optional: the https address of Calls > Settings, to land there afterwards |
   | `BOOKING_EXTRA_GUESTS` | optional: up to 5 more addresses invited to every call, separated by commas. The visitor can see them |

**Never paste a secret or a key in a chat, an email or a file.**

**5. Connect.** In the admin page, open **Calls > Settings** and press **Connect Google**. Choose the same account. With way A, Google shows a page saying it has not verified this app: this is expected, because you made the app and you are the only one who connects. Continue (usually **Advanced**, then **Go to City Pretty Calls**), **leave every box ticked**, and accept.

You have 10 minutes. Any other Google account is refused.

## Test it

Use only the City Pretty address as the visitor.

1. Book a call with that address. Does the code arrive?
2. Accept it in **Calls**. Is the event in the calendar, with a Meet link that opens?
3. Move it, then cancel it. Did the calendar change each time?

The visitor is also the calendar's owner here, so Google may not send the invitation *email*. To see that email, use a second address **of your own**.

## When the light turns red

A check runs once a day. If Google no longer accepts the permission, the admin page shows the problem and visitors see your contact address instead of the times. Press **Connect Google** again.

We also try to send you one alert email. **It will often not leave, because the mailbox lost its permission too.** Trust the admin page.

Usual reasons: **you changed the Google password** (Google then cancels permissions that include Gmail), you removed the access, or it was not used for 6 months.

## Disconnect

Press **Disconnect** in **Calls > Settings**. EverySpace gives the permission back to Google and deletes its copy. Calls already in the calendar stay there.

**Careful: Google cancels the permission for the whole project. If the three sites share `City Pretty Calls`, disconnecting one disconnects all three.** Connect the other two again afterwards.

If the page says Google did not confirm, remove the access yourself at `https://myaccount.google.com/connections`.

## Undo everything

1. Disconnect, as above.
2. In Supabase, delete the secrets from step 4 and set `BOOKING_BACKEND` to `fake`. Hide the button on the site first.
3. In Google, open **Clients** and delete `EverySpace calls`. Delete the whole project (**IAM & Admin > Settings > Shut down**) only if no other site uses it.

## Replace the encryption key

Make a new key, set `BOOKING_GOOGLE_TOKEN_KEY` to `new,old` (a comma, no space), press **Connect Google** again, then remove the old one.

## For the developers: what Google says

All pages read on 2026-12-24. The copies we read showed no "last updated" date.

| Question | Answer | Page |
|---|---|---|
| Busy times | `calendar.freebusy` is accepted by `freeBusy.query` | [freebusy/query](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query) |
| Events | `calendar.events.owned` is enough to insert, get, patch and delete. We use it instead of the wider `calendar.events` | [insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert), [get](https://developers.google.com/workspace/calendar/api/v3/reference/events/get), [patch](https://developers.google.com/workspace/calendar/api/v3/reference/events/patch), [delete](https://developers.google.com/workspace/calendar/api/v3/reference/events/delete), [scopes](https://developers.google.com/workspace/calendar/api/auth) |
| Email | `gmail.send` is **sensitive**, not restricted: no yearly security assessment | [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send) |
| Are the calendar scopes sensitive? | Not stated on the pages we read; the console marks them in **Data Access** | [all scopes](https://developers.google.com/identity/protocols/oauth2/scopes) |
| `openid`, `email` | Extra to the three permissions; they only prove which account connected | [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) |
| 7 days | True for External + Testing. Also: password change (with Gmail scopes) and 6 months unused end a permission | [OAuth 2.0](https://developers.google.com/identity/protocols/oauth2), [audience](https://support.google.com/cloud/answer/15549945) |
| Unverified app | Warning page, and 100 new users over the project's life | [unverified apps](https://support.google.com/cloud/answer/7454865) |
| Owner-only app without verification | Allowed: verification is not required under 100 users (with the warning), nor in Personal mode (without it) | [when verification is not needed](https://support.google.com/cloud/answer/13464323), [get started](https://support.google.com/cloud/answer/15544987) |
| Revoking | Ends every permission given to the project, for all its clients | [web server apps](https://developers.google.com/identity/protocols/oauth2/web-server) |
| PKCE | Documented for installed apps. The web server page, as far as we read it, does not mention it. **Not tried against Google yet** | [installed apps](https://developers.google.com/identity/protocols/oauth2/native-app) |
| Meet link, event ids, errors | `createRequest`, own ids in a-v and 0-9, 409 for a repeated id, growing pauses for 429 and 5xx | [create events](https://developers.google.com/workspace/calendar/api/guides/create-events), [errors](https://developers.google.com/workspace/calendar/api/guides/errors) |
| Sending limit | 500 emails a day for a personal account; we stop at 100 | [Gmail limits](https://support.google.com/mail/answer/22839) |

**So `gmail.send` is practical here**, because only the owner connects. If Google ever changes that: the calendar invitation, change and cancellation are emailed by Google Calendar itself (`sendUpdates=all`) and need no Gmail permission. The other emails (the 6-digit code, "we got your request", another time, decline, reminders) would need another free sender behind the same `MailPort`. The code is one of them, so booking would stop until then. That fallback is not built.
