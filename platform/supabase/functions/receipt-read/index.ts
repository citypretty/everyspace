// Host Console receipt reader: a signed-in host sends one (already shrunk) photo of a receipt and gets back what is printed on
// it, so the page can fill in an expense record for the host to check, correct and save. Bookkeeping only: no tax advice.
//
// POST /functions/v1/receipt-read   JSON { image: { media_type, data(base64) } }   (Authorization: Bearer <host's login token>)
// Answers 200 { receipt: { vendor, date, total, tax, category, confidence }, model, usage }
//   date is YYYY-MM-DD or null; total and tax are dollars or null; category is from a fixed list or null; confidence is 0 to 1.
//   400 bad body · 401 not signed in · 405 not POST · 429 hourly limit · 502 upstream failed · 503 { error: 'receipt_read_not_configured' }
//
// The function reads no rows and writes none, and stores no file: the photo and the record are saved by the page, under the
// host's own login, in the private `receipts` bucket. The photo is sent to the Claude Messages API and never stored or logged here.
//
// Secrets and settings (function env, never in a file): ANTHROPIC_API_KEY (required; without it the function answers 503),
// RECEIPT_READ_MODEL (default claude-haiku-5-5), RECEIPT_READ_HOURLY_LIMIT (default 40 receipts per user per rolling hour, in
// memory per instance). Supabase provides SUPABASE_URL and SUPABASE_ANON_KEY.
//
// Logging: status codes and token counts only. Never a photo, a vendor, an amount, a date or the key.
import { CORS, preflight } from '../_shared/cors.ts';
import {
  ANTHROPIC_URL, ANTHROPIC_VERSION, RECEIPT_BODY_BYTES, RECEIPT_HOURLY_LIMIT, RECEIPT_MODEL, RECEIPT_TIMEOUT_MS,
  buildReceiptRequest, makeReceiptLimiter, parseReceiptReply, validateReceiptBody,
} from '../_shared/receipt.ts';
import type { ReceiptLimiter } from '../_shared/receipt.ts';

export type ReceiptReadDeps = {
  now(): Date;
  /** The Anthropic key, or undefined when the receipt reader is not set up. */
  apiKey: string | undefined;
  model?: string;
  hourlyLimit?: number;
  /** The signed-in user's id for this Authorization header, or null if the token is not valid. */
  userId(auth: string): Promise<string | null>;
  fetch: typeof fetch;
  limiter?: ReceiptLimiter;
  timeoutMs?: number;
  log?(entry: Record<string, string | number>): void;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'Cache-Control': 'no-store' } });
const UNAVAILABLE = 'The receipt reader is not available right now.';

const limiters = new WeakMap<ReceiptReadDeps, ReceiptLimiter>();
const limiterFor = (deps: ReceiptReadDeps) => {
  if (deps.limiter) return deps.limiter;
  let l = limiters.get(deps);
  if (!l) { l = makeReceiptLimiter(deps.hourlyLimit && deps.hourlyLimit > 0 ? deps.hourlyLimit : RECEIPT_HOURLY_LIMIT); limiters.set(deps, l); }
  return l;
};

export async function handle(req: Request, deps: ReceiptReadDeps): Promise<Response> {
  const log = deps.log ?? ((e) => console.log(JSON.stringify(e)));
  const done = (status: number, body: unknown, extra: Record<string, string | number> = {}) => { log({ fn: 'receipt-read', status, ...extra }); return json(body, status); };

  const pre = preflight(req); if (pre) return pre;
  if (req.method !== 'POST') return done(405, { error: 'Use POST.' });

  const auth = req.headers.get('Authorization') ?? '';
  if (!/^Bearer\s+\S+/i.test(auth)) return done(401, { error: 'Sign in first.' });
  let userId: string | null = null;
  try { userId = await deps.userId(auth); } catch { userId = null; }
  if (!userId) return done(401, { error: 'Sign in first.' });

  if (!deps.apiKey) return done(503, { error: 'receipt_read_not_configured' });

  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > RECEIPT_BODY_BYTES) return done(400, { error: 'That photo is too large.' });
  let text: string;
  try { text = await req.text(); } catch { return done(400, { error: 'The request could not be read.' }); }
  if (text.length > RECEIPT_BODY_BYTES) return done(400, { error: 'That photo is too large.' });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return done(400, { error: 'Send the photo as JSON.' }); }
  const parsed = validateReceiptBody(body);
  if (!parsed.ok) return done(400, { error: parsed.message });

  if (!limiterFor(deps).take(userId, deps.now().getTime())) {
    return done(429, { error: 'You have read a lot of receipts this hour. The reader will be back within the hour.' });
  }

  const model = deps.model || RECEIPT_MODEL;
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => { ctrl.abort(); resolve('timeout'); }, deps.timeoutMs ?? RECEIPT_TIMEOUT_MS); });
  try {
    const call = (async () => {
      const res = await deps.fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': deps.apiKey!, 'anthropic-version': ANTHROPIC_VERSION },
        body: JSON.stringify(buildReceiptRequest(parsed.image, model)),
        signal: ctrl.signal,
      });
      return { status: res.status, body: res.ok ? await res.json().catch(() => null) : (await res.body?.cancel().catch(() => {}), null) };
    })();
    const out = await Promise.race([call, timeout]);
    if (out === 'timeout') return done(502, { error: UNAVAILABLE }, { stage: 'timeout' });
    if (out.status < 200 || out.status >= 300) return done(502, { error: UNAVAILABLE }, { upstream: out.status });
    const reply = parseReceiptReply(out.body, model);
    if (!reply) return done(502, { error: UNAVAILABLE }, { upstream: out.status, stage: 'parse' });
    return done(200, { receipt: reply.receipt, model: reply.model, usage: reply.usage }, {
      upstream: out.status, input_tokens: reply.usage.input_tokens, output_tokens: reply.usage.output_tokens,
    });
  } catch {
    return done(502, { error: UNAVAILABLE }, { stage: 'fetch' });
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- production wiring (Deno only)

export function productionDeps(): ReceiptReadDeps {
  // deno-lint-ignore no-explicit-any
  const D = (globalThis as any).Deno;
  // deno-lint-ignore no-explicit-any
  let lib: Promise<{ createClient: any }> | null = null;
  const limit = Number(D.env.get('RECEIPT_READ_HOURLY_LIMIT'));
  return {
    now: () => new Date(),
    apiKey: D.env.get('ANTHROPIC_API_KEY') || undefined,
    model: D.env.get('RECEIPT_READ_MODEL') || RECEIPT_MODEL,
    hourlyLimit: Number.isInteger(limit) && limit > 0 ? limit : RECEIPT_HOURLY_LIMIT,
    fetch: (input, init) => fetch(input, init),
    async userId(auth) {
      const { createClient } = await (lib ??= import('npm:@supabase/supabase-js@2.45.4'));
      const sb = createClient(D.env.get('SUPABASE_URL')!, D.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } });
      const { data, error } = await sb.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
      return error || !data?.user?.id ? null : data.user.id;
    },
  };
}

const deno = (globalThis as { Deno?: { serve?: (h: (r: Request) => Promise<Response>) => unknown } }).Deno;
if (typeof deno?.serve === 'function') { const deps = productionDeps(); deno.serve((req) => handle(req, deps)); }
