# From pretend to live: "Book a 15-minute call"

**Nothing here has been done. Every step needs the owner's clear yes. Do them in this order.** Google details: [google-calls-setup.md](google-calls-setup.md). How it works: [booking-server.md](booking-server.md).

| # | Step | Who | How to undo |
|---|---|---|---|
| 1 | Read the migration `platform/supabase/migrations/20261224010000_call_bookings.sql` | Miles | nothing to undo |
| 2 | Back up the live database, then apply the migration. It adds one private schema and one function and changes no existing table | Miles | run `platform/supabase/migrations/undo/20261224010000_call_bookings.sql`. It deletes every booking: back up first |
| 3 | Add the lines below to `platform/supabase/config.toml` | developer | remove the lines and deploy again |
| 4 | Add the function secrets: `BOOKING_BACKEND` = `fake`, `BOOKING_SECRET` (from `openssl rand -hex 32`), `BOOKING_MANAGE_PAGE`, and the Google ones from the setup page | owner | delete them; booking then answers "not available" |
| 5 | Deploy `booking`, `booking-admin` and `booking-google-connect` | developer | delete the three functions in the dashboard |
| 6 | In **Calls > Settings**, fill in the owner emails and the contact address, and **turn on "pause bookings"** | owner | change them back |
| 7 | Set the function address in the site, with the button still hidden from visitors | developer | remove the address |
| 8 | Press **Connect Google** in **Calls > Settings**. This works while the backend is still `fake` | owner | press **Disconnect** (read the warning about the other two sites) |
| 9 | Set `BOOKING_BACKEND` to `google` and deploy the functions again so every copy sees it | owner, developer | set it back to `fake` |
| 10 | Turn off "pause bookings" and make one test booking with the City Pretty address: code, accept, Meet link, move, cancel | owner | cancel the test call |
| 11 | Save the service key in Vault under `booking_service_key`, then run `platform/supabase/cron/call_bookings.sql` by hand. It frees old holds, sends reminders and checks Google once a day | Miles | the command at the end of that file |
| 12 | Show the button to visitors | owner says yes, developer does it | hide the button, or turn on "pause bookings" (the fastest stop) |

One week after step 8, look at the light in **Calls > Settings** again. If the app was left in "Testing", this is when Google cuts it off.

**Never show the button while `BOOKING_BACKEND` is `fake`:** no code would reach the visitor.

## The lines for step 3, and why they are safe

```toml
[functions.booking]
verify_jwt = false
[functions.booking-google-connect]
verify_jwt = false
[functions.booking-admin]
verify_jwt = false
```

`verify_jwt = false` means Supabase does not ask for a login token before our code runs. Our code does its own checks:

- **`booking`**: visitors have no account. It has a list of allowed sites, limits per network address and per email, a code sent to the email, and signed links.
- **`booking-google-connect`**: Google sends the owner's browser back without a token. That return address does nothing without a one-time value, valid 10 minutes, that only the admin server can request, and it accepts only the one Google account in the secrets. Its other actions need the service key.
- **`booking-admin`**: not public. It refuses every call without the service key, and checks that itself.
