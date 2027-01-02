# Switching on "Continue with Google"

The Google button is already built into the Host Console sign-in screen, but it is **switched off**, so nobody sees it.
These steps connect it to Google. Allow about 30 minutes, then possibly a few hours before Google applies the changes.

You will create two codes at Google: a **Client ID** (not secret) and a **Client secret** (like a password).
**Paste the secret into Supabase yourself. Never put it in a chat, an email, a document or GitHub.**

Google and Supabase sometimes rename buttons. If a name differs slightly, pick the closest one.

## Part 1. At Google: describe the app

1. Open <https://console.cloud.google.com> and sign in with the **City Pretty Google account**. Check the round picture
   at the top right: it must be that account.
2. At the top left, click the project name, then **New project**. Name it `Everyspace`, click **Create**, and select it.
3. In the search bar at the top, type `Google Auth Platform` and open it. Click **Get started** if you see it.
4. Fill in the short form:
   - **App name:** `Everyspace`
   - **User support email:** an address you read
   - **Audience:** **External** (this means anyone with a Google account)
   - **Contact information:** an address you read
   - Read Google's user data policy, and if you agree, tick the box and click **Create**.
5. In the left menu, open **Data Access**, then **Add or remove scopes**. Tick only these three, then **Update** and **Save**:
   - `openid`
   - `.../auth/userinfo.email`
   - `.../auth/userinfo.profile`

   Add nothing else. Any extra permission can trigger a long review by Google.

## Part 2. At Google: create the two codes

1. In the left menu, open **Clients**, then **Create client**.
2. **Application type:** **Web application**. **Name:** `Everyspace website`.
3. Under **Authorized JavaScript origins**, click **Add URI** for each line. There is no `/` at the end:

   ```
   https://citypretty.github.io
   https://everyspace-theta.vercel.app
   https://www.milessilverman.com
   ```

4. Under **Authorized redirect URIs**, add this one line, exactly:

   ```
   https://hnzcwfvxpfsyjpbebevp.supabase.co/auth/v1/callback
   ```

   This is Supabase's address, not our website's. Supabase shows the same address on its Google page (Part 3), so you can compare.
5. Click **Create**. Google shows the **Client ID** and the **Client secret**. **Keep this window open:** Google shows
   the full secret only this once. If you lose it, you can make a new one on the same page.

## Part 3. At Supabase: paste the codes

1. In a new tab, open <https://supabase.com/dashboard> and choose the Everyspace project.
2. Open **Authentication**, then **Providers** (it may be called **Sign In / Providers**), then **Google**.
3. Turn on **Enable Sign in with Google**.
4. Paste the **Client ID** and the **Client secret** in their boxes.
5. Leave **Skip nonce checks** off, and leave the option that allows users without an email off.
6. Click **Save**. You can now close the Google window.
7. On the same Providers page, open **Email** and check that **Confirm email** is **on**. It was on when we looked on
   23 December 2026. This setting is what stops a new email account from getting in before the person clicks the link in their email.

## Part 4. At Supabase: allow our website addresses

1. Open **Authentication**, then **URL Configuration**.
2. Under **Redirect URLs**, click **Add URL** and add each line that is not there yet. The `/` at the end matters:

   ```
   https://citypretty.github.io/everyspace/host/
   https://everyspace-theta.vercel.app/host/
   https://www.milessilverman.com/everyspace/host/
   ```

3. Do not remove other lines: the password reset emails use them (see `docs/AUTH-URLS.md`).

## Part 5. Try it alone, before anyone else sees it

The button can be shown in your browser only.

1. Open <https://citypretty.github.io/everyspace/host/> in Chrome, signed out.
2. Open the menu **View > Developer > JavaScript Console**, type this line and press Enter
   (Chrome may first ask you to type `allow pasting`):

   ```
   localStorage.setItem('everyspace.google', 'on')
   ```

3. Reload the page. Press **Continue with Google** and choose your account. You should land in the Host Console, signed in.
4. Do the same on <https://everyspace-theta.vercel.app/host/>.

| What you see | What to do |
|---|---|
| "Google sign-in isn't ready yet" | Google is not turned on in Supabase. Redo Part 3 and press **Save**. |
| Google says `redirect_uri_mismatch` | The line in Part 2, step 4 is not exact. Fix it and wait: Google can take from 5 minutes to a few hours. |
| "Google sign-in didn't work" | Most often the secret was pasted wrongly. Make a new secret at Google and paste it again. |
| You end up on another copy of the site | An address in Part 4 is missing or has no `/` at the end. |

## Part 6. Open it to everyone

1. At Google, open **Google Auth Platform > Audience**. If it says **Testing**, click **Publish app**, then **Confirm**.
2. Tell the Everyspace team: "Google is ready, switch it on." They change one word in `host/google-signin.js`
   (`GOOGLE_SIGNIN_ENABLED = false` becomes `true`) and publish the site.

On the Google screen, people may see `hnzcwfvxpfsyjpbebevp.supabase.co` in place of "Everyspace". That is normal. To show the
name and logo, Google must check the brand (**Branding > Verify branding**). That needs a home page on a web domain you own
and a privacy policy page. It is optional and can wait. A custom Supabase address also fixes it, but it is a paid option.

## How to undo

- **Hide the button:** ask the team to change `true` back to `false`. People who joined with Google can still get in: they use
  "Forgot your password?" with the same email to choose a password.
- **Stop Google sign-in at once:** in Supabase, **Authentication > Providers > Google**, turn it off and save. The button then
  says "Google sign-in isn't ready yet". No account is deleted, and people already signed in stay signed in.
- **If the secret leaks:** at Google, **Clients > Everyspace website**, add a new secret, paste it in Supabase, then disable and delete the old one.
- **Hide it in your own browser:** `localStorage.removeItem('everyspace.google')` in the same console, then reload.

## What people see when they mix email and Google

Supabase gives one account to one email address.

| Situation | What happens |
|---|---|
| Joined by email, clicked the link, later presses Google (same email) | Same account, same places. Both ways work from then on. Nothing to do. |
| Joined by email, never clicked the link, later presses Google | They get in, because Google has proved the email is theirs. Supabase removes the unproven email sign-up, so the old password should no longer work. "Forgot your password?" sets a new one. This stops a stranger from preparing an account with someone else's email. |
| Joined with Google, later fills in "Create an account" with the same email | The page says to check their email, but Supabase sends none (it does not reveal that the account exists). The page adds: "No email? You may already have an account: try Continue with Google." |
| Joined with Google, tries an email and password | "That email and password don't match", with a reminder to press the Google button. |
| The Google email is different from the first one | A second, empty account. They should sign out and use the first email. |

## For developers

- Button, switch and wording: `host/google-signin.js`. Return address: `oauthReturn` in `host/auth-urls.js`. It returns to the
  copy of the site the person started on, unlike email links, so the place they were about to add is still in the tab.
- Test: `node tests/signin-google.e2e.mjs`. Google and Supabase are mocked, so real Google sign-in is only proven by Part 5.

Sources, read on 23 December 2026: Supabase [Login with Google](https://supabase.com/docs/guides/auth/social-login/auth-google),
[Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls), [Identities](https://supabase.com/docs/guides/auth/identities),
[Identity linking](https://supabase.com/docs/guides/auth/auth-identity-linking); Google
[Clients](https://support.google.com/cloud/answer/15549257), [Audience](https://support.google.com/cloud/answer/15549945),
[Branding](https://support.google.com/cloud/answer/15549049), [button rules](https://developers.google.com/identity/branding-guidelines).
