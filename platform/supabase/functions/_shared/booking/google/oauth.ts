// The owner's permission: asking for it once, keeping it encrypted, turning it into short-lived access tokens, giving it back.
// Google's pages this follows are listed, with dates, in docs/google-calls-setup.md.
import { hmac, randomHex, sameText, sha256 } from '../crypto.ts';
import type { Db } from '../ports.ts';
import { iso } from '../time.ts';
import { base64url, fromBase64url, open, readKeys, seal } from './crypto.ts';
import type { Sealed } from './crypto.ts';

export const SCOPE = {
  freebusy: 'https://www.googleapis.com/auth/calendar.freebusy',      // when the owner is busy, never why
  events: 'https://www.googleapis.com/auth/calendar.events.owned',    // create, change and remove events on the owner's own calendars
  send: 'https://www.googleapis.com/auth/gmail.send',                 // send, never read
} as const;
/** openid + email only tell us WHICH account said yes, so that a wrong one can be refused. */
export const SCOPES = ['openid', 'email', ...Object.values(SCOPE)];

const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';

export type GoogleConfig = {
  clientId: string; clientSecret: string;
  /** See crypto.ts. */
  keys: string;
  /** The only Google account that may connect, in lower case. */
  account: string;
  redirectUri: string;
  /** Also invited to every call. */
  guests: string[];
};
export type Google = {
  cfg: GoogleConfig; db: Db; now(): number;
  /** Short codes only. Never a token, an address or Google's own words. */
  log(code: string): void;
  fetch: typeof fetch;
  sleep(ms: number): Promise<void>;
  /** Called once when Google refuses the permission for good. */
  onBroken?: () => Promise<void>;
  /** The current access token, in this process's memory only. */
  cache?: { token: string; until: number; connected_at: string };
};

/** revoked = Google refused the permission for good; not_connected = there is none; key = we cannot open it; client = our client id or
 *  secret is wrong; refused = Google said no to this one call; down = no useful answer after a few tries. */
export type Trouble = 'revoked' | 'not_connected' | 'key' | 'client' | 'refused' | 'down';
export class GoogleError extends Error {
  code: Trouble; status: number;
  constructor(code: Trouble, status = 0) { super(`google_${code}`); this.code = code; this.status = status; }
}

type Json = any; // deno-lint-ignore-line no-explicit-any
export type Reply = { status: number; body: Json };

// ---------------------------------------------------------------- one request, with patience
const TRIES = 4;
const TIMEOUT_MS = 6000;
const PATIENCE_MS = 8000; // no new try after this: someone is waiting, and an accept is locked for only a minute
const RATE_REASONS = ['rateLimitExceeded', 'userRateLimitExceeded'];

/** Tries again after 429, 5xx, "rate limit" 403s and lost connections; any other answer is returned as it is.
 *  @param once a lost connection is not tried again: the message may have left. */
export async function request(g: Google, url: string, init: RequestInit, opts: { once?: boolean } = {}): Promise<Reply> {
  const started = g.now();
  for (let i = 0; ; i++) {
    let res: Response | null = null; let body: Json = null; let wait = 0;
    try {
      res = await g.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const raw = await res.text();
      try { body = raw ? JSON.parse(raw) : null; } catch { /* not JSON: the status says enough */ }
      wait = Number(res.headers.get('retry-after')) * 1000 || 0;
    } catch { if (opts.once) { g.log('google_lost'); throw new GoogleError('down'); } res = null; }
    const again = !res || res.status === 429 || res.status >= 500
      || (res.status === 403 && RATE_REASONS.includes(body?.error?.errors?.[0]?.reason));
    if (res && !again) return { status: res.status, body };
    const pause = Math.max(wait, 500 * 2 ** i + Math.random() * 250);
    if (i + 1 >= TRIES || g.now() - started + pause > PATIENCE_MS) { g.log(`google_down_${res?.status ?? 'lost'}`); throw new GoogleError('down', res?.status ?? 0); }
    await g.sleep(pause);
  }
}
const form = (values: Record<string, string>): RequestInit =>
  ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values).toString() });

// ---------------------------------------------------------------- the stored permission
type Connection = Sealed & { account_email: string; scopes: string[]; connected_at: string; broken_at: string | null };
const label = (account: string) => `google_connection:${account}`;
const ask = (g: Google, op: string, args: Record<string, unknown> = {}) => g.db(op, { now: iso(g.now()), ...args });

export async function connection(g: Google): Promise<Connection | null> {
  const c = await ask(g, 'google_get');
  return c?.token_hex ? c : null;
}

/** A working access token. The database is asked each time, so "disconnected" and "red" count at once in every running copy.
 *  @param opts.force ask Google for a new one even if the old one still works (this is what proves the permission is alive)
 *  @param opts.lastWords for the one alert: the access token may outlive the permission by some minutes */
export async function accessToken(g: Google, opts: { force?: boolean; lastWords?: boolean } = {}): Promise<{ token: string; account: string }> {
  const c = await connection(g);
  if (!c || c.account_email !== g.cfg.account) throw new GoogleError('not_connected');
  const kept = g.cache?.connected_at === c.connected_at && g.cache.until > g.now() ? { token: g.cache.token, account: c.account_email } : null;
  if (kept && (opts.lastWords || (!c.broken_at && !opts.force))) return kept;
  if (c.broken_at) throw new GoogleError('revoked');

  const refresh_token = await open(readKeys(g.cfg.keys) ?? [], c, label(c.account_email));
  if (!refresh_token) { g.log('google_key_does_not_open'); throw new GoogleError('key'); }
  const r = await request(g, TOKEN, form({ client_id: g.cfg.clientId, client_secret: g.cfg.clientSecret, grant_type: 'refresh_token', refresh_token }));
  if (r.status === 200 && typeof r.body?.access_token === 'string') {
    g.cache = { token: r.body.access_token, until: g.now() + (Number(r.body.expires_in) || 0) * 1000 - 60_000, connected_at: c.connected_at };
    return { token: g.cache.token, account: c.account_email };
  }
  if (r.body?.error !== 'invalid_grant') { g.log('google_client_refused'); throw new GoogleError('client', r.status); }
  g.log('google_permission_gone');
  const { first } = await ask(g, 'google_broken', { connected_at: c.connected_at, problem: 'revoked' });
  if (first) await g.onBroken?.().catch(() => g.log('google_alert_failed'));
  throw new GoogleError('revoked');
}

/** One call to a Google API as the owner. */
export async function api(g: Google, method: string, url: string, body?: unknown, opts: { once?: boolean; lastWords?: boolean } = {}): Promise<Reply> {
  const go = async (force: boolean) => {
    const { token } = await accessToken(g, { force, lastWords: opts.lastWords });
    return request(g, url, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, opts);
  };
  let r = await go(false);
  if (r.status === 401 && !opts.lastWords) r = await go(true);
  return r;
}
/** For answers that are not a success. */
export function refused(g: Google, what: string, r: Reply): GoogleError {
  g.log(`google_${what}_${r.status}`);
  return new GoogleError('refused', r.status);
}

// ---------------------------------------------------------------- connecting
// Both are worked out from the state and our secret, so the database never holds them and the address never shows them.
const verifierFor = (secret: string, state: string) => hmac(secret, `google-pkce:${state}`);
const nonceFor = (secret: string, state: string) => hmac(secret, `google-nonce:${state}`);

/** The address of Google's permission page, for one try within 10 minutes. */
export async function startConnect(g: Google, secret: string, admin_email: string): Promise<string> {
  const state = randomHex(32);
  await ask(g, 'google_state_new', { state_hash: await sha256(state), admin_email });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(await verifierFor(secret, state)));
  return `${AUTHORIZE}?${new URLSearchParams({
    client_id: g.cfg.clientId, redirect_uri: g.cfg.redirectUri, response_type: 'code', scope: SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', login_hint: g.cfg.account, state, nonce: await nonceFor(secret, state),
    code_challenge: base64url(new Uint8Array(digest)), code_challenge_method: 'S256',
  })}`;
}

export type ConnectResult = 'connected' | 'link_expired' | 'refused' | 'wrong_account' | 'missing_permission' | 'failed';

/** Google sent the owner back to us. Every refusal leaves an existing connection as it was. */
export async function finishConnect(g: Google, secret: string, q: URLSearchParams): Promise<{ result: ConnectResult; admin_email?: string }> {
  const state = q.get('state') ?? '';
  if (!/^[0-9a-f]{64}$/.test(state)) return { result: 'link_expired' };
  const used = await ask(g, 'google_state_use', { state_hash: await sha256(state) });
  if (used?.error) return { result: 'link_expired' };
  const end = (result: ConnectResult) => ({ result, admin_email: used.admin_email as string });
  const code = q.get('code');
  if (!code || q.get('error')) return end('refused');

  const r = await request(g, TOKEN, form({ client_id: g.cfg.clientId, client_secret: g.cfg.clientSecret, redirect_uri: g.cfg.redirectUri,
    grant_type: 'authorization_code', code, code_verifier: await verifierFor(secret, state) }));
  if (r.status !== 200) { g.log(`google_exchange_${r.status}`); return end('failed'); }
  const who = await readIdToken(g, r.body?.id_token, await nonceFor(secret, state));
  if (!who) { g.log('google_id_token'); return end('failed'); }
  if (who !== g.cfg.account) { // give back what the wrong account just allowed
    if (r.body.refresh_token) await revoke(g, r.body.refresh_token);
    return end('wrong_account');
  }
  // Google lets people untick single permissions.
  const scopes = String(r.body.scope ?? '').split(' ').filter(Boolean);
  if (!Object.values(SCOPE).every((s) => scopes.includes(s))) return end('missing_permission');
  const keys = readKeys(g.cfg.keys);
  if (!r.body.refresh_token || !keys) { g.log('google_no_refresh_token'); return end('failed'); }
  await ask(g, 'google_save', { account_email: who, scopes, ...await seal(keys, r.body.refresh_token, label(who)) });
  g.cache = undefined;
  return end('connected');
}

/** The verified address in Google's id token, or null. The token came straight from Google over HTTPS in answer to our client secret; for
 *  that case Google says the signature need not be checked. Everything else is. */
async function readIdToken(g: Google, token: unknown, nonce: string): Promise<string | null> {
  let c: Json;
  try { c = JSON.parse(new TextDecoder().decode(fromBase64url(String(token).split('.')[1]))); } catch { return null; }
  const ok = ['https://accounts.google.com', 'accounts.google.com'].includes(c?.iss) && c.aud === g.cfg.clientId && Number(c.exp) * 1000 > g.now()
    && typeof c.nonce === 'string' && sameText(c.nonce, nonce) && c.email_verified === true && typeof c.email === 'string';
  return ok ? c.email.toLowerCase() : null;
}

// ---------------------------------------------------------------- disconnecting
/** True when Google confirms the permission is gone (also when it already was). */
async function revoke(g: Google, token: string): Promise<boolean> {
  try {
    const r = await request(g, REVOKE, form({ token }));
    return r.status === 200 || (r.status === 400 && r.body?.error === 'invalid_token');
  } catch { return false; }
}
/** Our copy is wiped whatever Google answers. revoked = false: the owner should also remove it in their Google account. */
export async function disconnect(g: Google): Promise<{ revoked: boolean }> {
  const c = await connection(g);
  const token = c && await open(readKeys(g.cfg.keys) ?? [], c, label(c.account_email));
  const revoked = token ? await revoke(g, token) : !c;
  await ask(g, 'google_forget');
  g.cache = undefined;
  if (!revoked) g.log('google_not_revoked');
  return { revoked };
}
