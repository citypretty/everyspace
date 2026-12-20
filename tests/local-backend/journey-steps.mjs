// The steps of the owner journey (run by owner-journey.mjs, which owns the browser and the local backend).
export async function run(J) {
  const { page, step, shot, expect, sql, outbox, host, OWNER } = J;
  const say = async () => (await page.locator('#authMsg').textContent())?.trim();

  // ---------------------------------------------------------------- 1. registration, confirmation, sign-in, password reset
  await step('1a open the Host Console: sign-in screen', async () => {
    await page.goto(host());
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    await shot('01-sign-in');
  });
  await step('1b create an account: form checks before anything is sent', async () => {
    await page.getByRole('link', { name: 'Create an account' }).click();
    await page.getByRole('heading', { name: 'Create your host account' }).waitFor();
    await page.getByRole('button', { name: 'Create account' }).click();
    expect(/Enter your email/.test(await say()), `empty form: "${await say()}"`);
    await page.getByLabel('Email').fill('not-an-email');
    await page.getByRole('button', { name: 'Create account' }).click();
    expect(/doesn't look right/.test(await say()), `bad email: "${await say()}"`);
    await page.getByLabel('Your name').fill(OWNER.name);
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill('short');
    await page.getByRole('button', { name: 'Create account' }).click();
    expect(/at least 8/.test(await say()), `short password: "${await say()}"`);
    expect((await sql('select count(*)::int n from local_auth.accounts'))[0].n === 0, 'nothing was created by the bad tries');
  });
  await step('1c create an account: "check your email", and the confirmation email is the only thing sent', async () => {
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByText('Check your email to confirm your account').waitFor();
    const mail = await outbox();
    expect(mail.length === 1 && mail[0].kind === 'confirm_signup' && mail[0].to === OWNER.email, JSON.stringify(mail.map((m) => m.kind)));
    const prof = await sql('select full_name from public.profiles');
    expect(prof.length === 1 && prof[0].full_name === OWNER.name, 'one profile with the name typed');
    await shot('02-check-email');
  });
  await step('1d signing in before confirming is refused with a plain sentence', async () => {
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForFunction(() => document.querySelector('#authMsg')?.textContent.trim());
    expect(/confirm your email/i.test(await say()), `"${await say()}"`);
  });
  await step('1e the confirmation link signs the owner in and opens onboarding', async () => {
    const link = (await outbox()).find((m) => m.kind === 'confirm_signup').link;
    await page.goto(link);
    await page.getByRole('heading', { name: /Hi Fictional/ }).waitFor();
    await shot('03-first-sign-in');
    // regression: with nothing connected, Today must not promise "No double bookings"
    expect(await page.getByText('No double bookings').count() === 0, 'a new account with no calendars is told "No double bookings"');
    expect(await page.locator('[data-nocal]').count() === 1, 'no "No calendars connected yet" note');
  });
  await step('1f sign out, wrong password refused, forgot password sends one reset email', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill('wrong-password-1');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForFunction(() => document.querySelector('#authMsg')?.textContent.trim());
    expect(/don't match/.test(await say()), `"${await say()}"`);
    await page.getByRole('link', { name: 'Forgot your password?' }).click();
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await page.getByText('a reset link is on its way').waitFor();
    // an address with no account gets the same answer and no email
    await page.getByLabel('Email').fill('nobody@example.test');
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await page.waitForTimeout(400);
    const kinds = (await outbox()).map((m) => `${m.kind}:${m.to}`);
    expect(kinds.filter((k) => k.startsWith('reset_password')).length === 1 && !kinds.some((k) => k.includes('nobody')), kinds.join());
  });
  await step('1g the reset link sets a new password; the old one stops working', async () => {
    const link = (await outbox()).find((m) => m.kind === 'reset_password').link;
    await page.goto(link);
    await page.getByRole('heading', { name: 'Choose a new password' }).waitFor(); // the dedicated reset page (host/reset/)
    await page.getByLabel('New password').fill(OWNER.newPassword);
    await page.getByLabel('Type it again').fill(OWNER.newPassword);
    await page.getByRole('button', { name: 'Save new password' }).click();
    await page.getByRole('heading', { name: /Hi Fictional/ }).waitFor();
    const r = await fetch(`${J.B}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: OWNER.email, password: OWNER.password }) });
    expect(r.status === 400, `old password status ${r.status}`);
  });

  if (process.env.JOURNEY_ONLY === '1') return;
  const { runProperties } = await import('./journey-properties.mjs');
  await runProperties(J);
}
