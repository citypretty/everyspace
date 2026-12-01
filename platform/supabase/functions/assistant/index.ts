// Host Console assistant: answers a signed-in host's questions about what and when to rent out, from that host's own data only.
//
// POST /functions/v1/assistant   JSON { question, history? }   (Authorization: Bearer <host's login token>)
// Answers 200 { answer, model, usage: { input_tokens, output_tokens } }
//   400 bad body · 401 not signed in · 405 not POST · 429 hourly limit · 502 upstream failed · 503 { error: 'assistant_not_configured' }
//
// The host's rows are read with a client that carries the caller's own JWT, so row-level security limits them to that host. The
// service role is never used. Only the digest built in _shared/assistant.ts (no guest names, links, tokens or street address) and
// the question leave the function, sent to the Claude Messages API. The digest does the arithmetic (booked days, open weekends,
// the weekends every space is open, bookings by site) and lists what is taken on each space for 60 days, with the site only.
//
// Secrets and settings (function env, never in a file): ANTHROPIC_API_KEY (required; without it the function answers 503),
// ASSISTANT_MODEL (default claude-sonnet-5-5), ASSISTANT_HOURLY_LIMIT (default 20 questions per user per rolling hour, counted in
// memory per function instance). Supabase provides SUPABASE_URL and SUPABASE_ANON_KEY.
//
// Logging: status codes and token counts only. Never the question, the digest, the answer or the key.
import { CORS, preflight } from '../_shared/cors.ts';
import {
  ANTHROPIC_BETA, ANTHROPIC_URL, ANTHROPIC_VERSION, CAPS, DEFAULT_HOURLY_LIMIT, DEFAULT_MODEL, MAX_BODY_BYTES, UPSTREAM_TIMEOUT_MS,
  buildDigest, buildRequest, dataWindow, makeLimiter, parseReply, validateBody,
} from '../_shared/assistant.ts';
import type { HostData, Limiter } from '../_shared/assistant.ts';

export type LoadResult = { data: HostData; cut: Partial<Record<keyof typeof CAPS, boolean>> };

export type AssistantDeps = {
  now(): Date;
  /** The Anthropic key, or undefined when the assistant is not set up. */
  apiKey: string | undefined;
  model?: string;
  hourlyLimit?: number;
  /** The signed-in user's id for this Authorization header, or null if the token is not valid. */
  userId(auth: string): Promise<string | null>;
  /** The caller's own rows, read with the caller's JWT (row-level security applies). */
  load(auth: string, window: ReturnType<typeof dataWindow>): Promise<LoadResult>;
  fetch: typeof fetch;
  limiter?: Limiter;
  timeoutMs?: number;
  /** Status codes and token counts only. Defaults to console.log. */
  log?(entry: Record<string, string | number>): void;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'Cache-Control': 'no-store' } });
const UNAVAILABLE = 'The assistant is not available right now.';

// One limiter per deps object (one per function instance in production), unless the deps bring their own.
const limiters = new WeakMap<AssistantDeps, Limiter>();
const limiterFor = (deps: AssistantDeps) => {
  if (deps.limiter) return deps.limiter;
  let l = limiters.get(deps);
  if (!l) { l = makeLimiter(deps.hourlyLimit && deps.hourlyLimit > 0 ? deps.hourlyLimit : DEFAULT_HOURLY_LIMIT); limiters.set(deps, l); }
  return l;
};

export async function handle(req: Request, deps: AssistantDeps): Promise<Response> {
  const log = deps.log ?? ((e) => console.log(JSON.stringify(e)));
  const done = (status: number, body: unknown, extra: Record<string, string | number> = {}) => { log({ fn: 'assistant', status, ...extra }); return json(body, status); };

  const pre = preflight(req); if (pre) return pre;
  if (req.method !== 'POST') return done(405, { error: 'Use POST.' });

  const auth = req.headers.get('Authorization') ?? '';
  if (!/^Bearer\s+\S+/i.test(auth)) return done(401, { error: 'Sign in first.' });
  let userId: string | null = null;
  try { userId = await deps.userId(auth); } catch { userId = null; }
  if (!userId) return done(401, { error: 'Sign in first.' });

  if (!deps.apiKey) return done(503, { error: 'assistant_not_configured' });

  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return done(400, { error: 'The question is too long.' });
  let text: string;
  try { text = await req.text(); } catch { return done(400, { error: 'The request could not be read.' }); }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return done(400, { error: 'The question is too long.' });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return done(400, { error: 'Send the question as JSON.' }); }
  const parsed = validateBody(body);
  if (!parsed.ok) return done(400, { error: parsed.message });

  const now = deps.now();
  if (!limiterFor(deps).take(userId, now.getTime())) {
    return done(429, { error: 'You have asked a lot of questions this hour. Try again later.' });
  }

  let loaded: LoadResult;
  try { loaded = await deps.load(auth, dataWindow(now)); } catch { return done(502, { error: UNAVAILABLE }, { stage: 'load' }); }

  const model = deps.model || DEFAULT_MODEL;
  const request = buildRequest({ model, digest: buildDigest(loaded.data, now, loaded.cut), now, question: parsed.question, history: parsed.history });

  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => { ctrl.abort(); resolve('timeout'); }, deps.timeoutMs ?? UPSTREAM_TIMEOUT_MS); });
  try {
    const call = (async () => {
      const res = await deps.fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': deps.apiKey!, 'anthropic-version': ANTHROPIC_VERSION, 'anthropic-beta': ANTHROPIC_BETA },
        body: JSON.stringify(request),
        signal: ctrl.signal,
      });
      return { status: res.status, body: res.ok ? await res.json().catch(() => null) : (await res.body?.cancel().catch(() => {}), null) };
    })();
    const out = await Promise.race([call, timeout]);
    if (out === 'timeout') return done(502, { error: UNAVAILABLE }, { stage: 'timeout' });
    if (out.status < 200 || out.status >= 300) return done(502, { error: UNAVAILABLE }, { upstream: out.status });
    const reply = parseReply(out.body, model);
    if (!reply) return done(502, { error: UNAVAILABLE }, { upstream: out.status, stage: 'parse' });
    return done(200, { answer: reply.answer, model: reply.model, usage: { input_tokens: reply.usage.input_tokens, output_tokens: reply.usage.output_tokens } }, {
      upstream: out.status, input_tokens: reply.usage.input_tokens, output_tokens: reply.usage.output_tokens,
      cache_read_input_tokens: reply.usage.cache_read_input_tokens ?? 0, cache_creation_input_tokens: reply.usage.cache_creation_input_tokens ?? 0,
    });
  } catch {
    return done(502, { error: UNAVAILABLE }, { stage: 'fetch' });
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- production wiring (Deno only)

export function productionDeps(): AssistantDeps {
  // deno-lint-ignore no-explicit-any
  const D = (globalThis as any).Deno;
  // deno-lint-ignore no-explicit-any
  let lib: Promise<{ createClient: any }> | null = null;
  const userClient = async (auth: string) => {
    const { createClient } = await (lib ??= import('npm:@supabase/supabase-js@2.45.4'));
    // The anon key plus the caller's JWT: every read below is limited by row-level security to this host's rows.
    return createClient(D.env.get('SUPABASE_URL')!, D.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } });
  };
  const limit = Number(D.env.get('ASSISTANT_HOURLY_LIMIT'));
  return {
    now: () => new Date(),
    apiKey: D.env.get('ANTHROPIC_API_KEY') || undefined,
    model: D.env.get('ASSISTANT_MODEL') || DEFAULT_MODEL,
    hourlyLimit: Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_HOURLY_LIMIT,
    fetch: (input, init) => fetch(input, init),
    async userId(auth) {
      const sb = await userClient(auth);
      const { data, error } = await sb.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
      return error || !data?.user?.id ? null : data.user.id;
    },
    async load(auth, w) {
      const sb = await userClient(auth);
      // Columns are listed on purpose. Never select: properties.address, calendar_imports.url, calendar_imports.last_error,
      // calendar_feeds.token, channel_listings.url, reservations.guest_name / summary / raw, booking_holds.guest_name.
      const [properties, spaces, listings, imports, feeds, reservations, holds] = await Promise.all([
        sb.from('properties').select('id, title, city, state, timezone').order('created_at').limit(CAPS.properties),
        sb.from('spaces').select('id, property_id, parent_space_id, category, title, quantity').order('created_at').limit(CAPS.spaces),
        sb.from('channel_listings').select('space_id, channel, status, booking_mode').order('created_at').limit(CAPS.listings),
        // only columns the live table has today (last_ok_at and consecutive_failures arrive with a migration that is not applied to it yet)
        sb.from('calendar_imports').select('space_id, channel, last_synced_at, last_status, event_count').limit(CAPS.imports),
        sb.from('calendar_feeds').select('space_id, for_channel, last_fetched_at').limit(CAPS.feeds),
        sb.from('reservations').select('space_id, channel, kind, status, starts_at, ends_at, all_day').eq('status', 'confirmed')
          .gte('ends_at', w.reservationsFrom).lte('starts_at', w.reservationsTo).order('starts_at').limit(CAPS.reservations),
        sb.from('booking_holds').select('space_id, channel, status, starts_at, ends_at, all_day, expires_at, released_reason, created_at')
          .gte('created_at', w.holdsFrom).order('created_at', { ascending: false }).limit(CAPS.holds),
      ]);
      for (const r of [properties, spaces, listings, imports, feeds, reservations, holds]) if (r.error) throw new Error('load_failed');
      const rows = (r: { data: unknown[] | null }) => (r.data ?? []) as never[];
      const data: HostData = {
        properties: rows(properties), spaces: rows(spaces), listings: rows(listings), imports: rows(imports), feeds: rows(feeds),
        reservations: rows(reservations), holds: rows(holds),
      };
      const cut = {
        properties: data.properties.length >= CAPS.properties, spaces: data.spaces.length >= CAPS.spaces, listings: data.listings.length >= CAPS.listings,
        imports: data.imports.length >= CAPS.imports, feeds: data.feeds.length >= CAPS.feeds,
        reservations: data.reservations.length >= CAPS.reservations, holds: data.holds.length >= CAPS.holds,
      };
      return { data, cut };
    },
  };
}

const deno = (globalThis as { Deno?: { serve?: (h: (r: Request) => Promise<Response>) => unknown } }).Deno;
if (typeof deno?.serve === 'function') { const deps = productionDeps(); deno.serve((req) => handle(req, deps)); }
