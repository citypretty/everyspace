// The owner's Google connection for "Book a 15-minute call". NOT deployed. Setup: docs/google-calls-setup.md.
//
//   POST /functions/v1/booking-google-connect   with the service key, like booking-admin:
//     { "action": "start", admin_email }       -> { authorize_url }  the admin server sends the owner's browser there
//     { "action": "disconnect", admin_email }  -> { connected: false, revoked }
//     { "action": "health" }                   -> { connected, checked_at, problem? }  the daily check
//   GET  /functions/v1/booking-google-connect/callback   where Google sends the owner's browser back
//
// config must set verify_jwt = false: Google's redirect cannot carry a login token. The callback is safe in the open because it does
// nothing without a one-time value that only "start" hands out, and it only accepts the one Google account in the secrets.
import { answer, ask, isServiceCall, readBody, serve, toError } from '../_shared/booking/core.ts';
import type { Deps } from '../_shared/booking/core.ts';
import { disconnect, finishConnect, startConnect } from '../_shared/booking/google/oauth.ts';
import type { ConnectResult } from '../_shared/booking/google/oauth.ts';
import { iso } from '../_shared/booking/time.ts';
import { BookingError, email, invalid, oneOf } from '../_shared/booking/validate.ts';

const WORDS: Record<ConnectResult, string> = {
  connected: 'Google is connected. You can close this page and go back to Calls, then Settings.',
  link_expired: 'This link was already used or is older than 10 minutes. Go back to Calls, then Settings, and press "Connect Google" again.',
  refused: 'Google was not connected, because the permission was not given. Nothing changed.',
  wrong_account: 'This is not the Google account that receives the calls. Nothing changed. Press "Connect Google" again and choose the right account.',
  missing_permission: 'One of the permissions was not ticked. Press "Connect Google" again and leave every box ticked.',
  failed: 'Google did not finish the connection. Nothing changed. Please try again in a few minutes.',
};
const note = (d: Deps, admin_email: string, action: string, outcome: string) =>
  ask(d, 'admin_log', { admin_email, action, outcome }).catch(() => d.log('admin_log_failed'));

async function callback(d: Deps, url: URL): Promise<Response> {
  let result: ConnectResult = 'failed';
  try {
    const r = await finishConnect(d.google!.google, d.secret, url.searchParams);
    result = r.result;
    if (r.admin_email) await note(d, r.admin_email, 'google_connect', result);
  } catch { d.log('google_connect_failed'); }
  const headers: Record<string, string> = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }; // the address holds a one-time code
  if (d.adminPage) {
    const back = new URL(d.adminPage); back.searchParams.set('google', result);
    return new Response(null, { status: 303, headers: { ...headers, location: back.href } });
  }
  return new Response(WORDS[result], { status: result === 'connected' ? 200 : 400, headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } });
}

export async function handle(req: Request, d: Deps | null): Promise<Response> {
  const log = d?.log ?? (() => {});
  try {
    if (!d?.google) throw new BookingError('UNAVAILABLE', {}, 'The Google secrets are not set yet.');
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname.endsWith('/booking-google-connect/callback')) return await callback(d, url);
    if (!isServiceCall(d, req)) throw invalid('authorization', 'Not allowed.', 401);
    if (req.method !== 'POST') throw invalid('method', 'Use POST.', 405);
    const body = await readBody(req, 4_000);
    const action = oneOf(body.action, 'action', ['start', 'disconnect', 'health']);
    if (action === 'health') {
      const h = await d.google.calendar.health();
      return answer(200, { connected: h.ok, checked_at: iso(d.now()), ...(h.problem ? { problem: h.problem } : {}) });
    }
    const admin = email(body.admin_email, 'admin_email');
    if (action === 'start') {
      const authorize_url = await startConnect(d.google.google, d.secret, admin);
      await note(d, admin, 'google_connect_start', 'ok');
      return answer(200, { authorize_url });
    }
    const { revoked } = await disconnect(d.google.google);
    await note(d, admin, 'google_disconnect', revoked ? 'ok' : 'not_revoked');
    return answer(200, { connected: false, revoked });
  } catch (e) {
    const err = toError(e, log);
    return answer(err.status, err.body());
  }
}

serve('booking-google-connect', handle);
