// Host Console optimizer: a signed-in host asks "what should I do next?" and gets a short list of PROPOSED actions to approve.
// It is script-first: the model picks which tools to run and writes the reasons; every figure comes from a tool
// that runs tested code over a data table (_shared/optimizer.ts explains the guard). It acts on nothing: no message is sent, no
// listing published, nothing bought. The host approves each proposal in the page.
//
// POST /functions/v1/optimizer   JSON { focus?: string, facts?: { <place id>: { kind, bedrooms | band, lat, lng, has } }, photos?: { <place id>: count } }   (Authorization: Bearer <host's login token>)
//   facts: what the page knows about the host's own places from the address lookup (checked in readFacts; see _shared/optimizer.ts)
//   photos: how many photos the page holds for each place (checked in readPhotos). Without a count, adding photos is never proposed.
// Answers 200 { proposals: [...], summary, model, usage, steps }
//   400 bad body · 401 not signed in · 405 not POST · 429 hourly limit · 502 upstream failed · 503 { error: 'optimizer_not_configured' }
//
// Secrets and settings (function env, never in a file): ANTHROPIC_API_KEY (required; without it the function answers 503),
// OPTIMIZER_MODEL (default claude-haiku-5-5), OPTIMIZER_HOURLY_LIMIT (default 6 runs per user per rolling hour, in memory per
// instance). Supabase provides SUPABASE_URL and SUPABASE_ANON_KEY. Rows are read with the caller's own JWT (row-level security);
// the service role is never used.
//
// Logging: status codes, step and proposal counts, token counts. Never a title, a reason, a photo or the key.
// The comparison code and its table are the site's own files under core/. They are loaded when the function starts, so a function
// that starts has them: if they were missing it would not start at all, and nothing could be invented in their place.
// @ts-ignore: plain JavaScript modules shared with the page
import { valueCards as coreValueCards } from '../../../../core/value-cards.js';
// @ts-ignore: generated data
import { FEATURE_VALUES_LA } from '../../../../core/data/feature-values-la.js';
import { CORS, preflight } from '../_shared/cors.ts';
import type { HostData } from '../_shared/assistant.ts';
import {
  ANTHROPIC_URL, ANTHROPIC_VERSION, DEFAULT_HOURLY_LIMIT, DEFAULT_MODEL, MAX_BODY_BYTES, MAX_STEPS, NO_PLACES_NOTE, UPSTREAM_TIMEOUT_MS,
  buildContext, buildRequest, closingNote, makeLimiter, parseStep, runTool, toolsFor, validateBody,
} from '../_shared/optimizer.ts';
import type { Facts, Known, Limiter, Message, Proposal, RunCtx, ValueResult } from '../_shared/optimizer.ts';

export type OptimizerDeps = {
  now(): Date;
  apiKey: string | undefined;
  model?: string;
  hourlyLimit?: number;
  userId(auth: string): Promise<string | null>;
  /** The caller's own rows (row-level security applies). */
  load(auth: string): Promise<HostData>;
  /** Facts about one of the caller's places from property_attributes (owner-confirmed first), or null when bedrooms or type are unknown. */
  facts(auth: string, propertyId: string): Promise<Facts | null>;
  /** core/value-cards.js over the Los Angeles table. */
  valueCards(subject: Facts): Promise<ValueResult>;
  fetch: typeof fetch;
  limiter?: Limiter;
  timeoutMs?: number;
  log?(entry: Record<string, string | number>): void;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'Cache-Control': 'no-store' } });
const UNAVAILABLE = 'Suggestions are not available right now.';

const limiters = new WeakMap<OptimizerDeps, Limiter>();
const limiterFor = (deps: OptimizerDeps) => {
  if (deps.limiter) return deps.limiter;
  let l = limiters.get(deps);
  if (!l) { l = makeLimiter(deps.hourlyLimit && deps.hourlyLimit > 0 ? deps.hourlyLimit : DEFAULT_HOURLY_LIMIT); limiters.set(deps, l); }
  return l;
};

export async function handle(req: Request, deps: OptimizerDeps): Promise<Response> {
  const log = deps.log ?? ((e) => console.log(JSON.stringify(e)));
  const done = (status: number, body: unknown, extra: Record<string, string | number> = {}) => { log({ fn: 'optimizer', status, ...extra }); return json(body, status); };

  const pre = preflight(req); if (pre) return pre;
  if (req.method !== 'POST') return done(405, { error: 'Use POST.' });

  const auth = req.headers.get('Authorization') ?? '';
  if (!/^Bearer\s+\S+/i.test(auth)) return done(401, { error: 'Sign in first.' });
  let userId: string | null = null;
  try { userId = await deps.userId(auth); } catch { userId = null; }
  if (!userId) return done(401, { error: 'Sign in first.' });

  if (!deps.apiKey) return done(503, { error: 'optimizer_not_configured' });

  let text: string;
  try { text = await req.text(); } catch { return done(400, { error: 'The request could not be read.' }); }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return done(400, { error: 'The request is too long.' });
  let body: unknown = null;
  if (text.trim()) { try { body = JSON.parse(text); } catch { return done(400, { error: 'Send JSON.' }); } }
  const parsed = validateBody(body);
  if (!parsed.ok) return done(400, { error: parsed.message });

  if (!limiterFor(deps).take(userId, deps.now().getTime())) return done(429, { error: 'You have asked for a lot of suggestions this hour. Try again later.' });

  let data: HostData;
  try { data = await deps.load(auth); } catch { return done(502, { error: UNAVAILABLE }, { stage: 'load' }); }
  const model = deps.model || DEFAULT_MODEL;
  // An account with no places has nothing to look at: the answer is written here and the model is not called.
  if (!data.properties.length) {
    return done(200, { proposals: [], summary: NO_PLACES_NOTE, model, usage: { input_tokens: 0, output_tokens: 0 }, steps: 0 }, { steps: 0, proposals: 0, input_tokens: 0, output_tokens: 0 });
  }

  // What is known about each place is worked out before the model is asked anything, and told to it: its kind and size, what it
  // already has, which amenities the comparison shows a clear difference for (names only, largest first; the figures stay with the
  // tool), and how many photos it has if the page said. What the page sent about a place is used first; the database is asked only
  // for a place the page said nothing about.
  const known: Required<Known> = { facts: {}, clear: {}, photos: {} };
  await Promise.all(data.properties.map(async (p) => {
    let f: Facts | null = null;
    try { f = parsed.facts[p.id] ?? await deps.facts(auth, p.id); } catch { f = null; }
    known.facts[p.id] = f;
    if (p.id in parsed.photos) known.photos[p.id] = parsed.photos[p.id];
    if (!f) return;
    try {
      const r = await deps.valueCards(f);
      known.clear[p.id] = r.ok ? [...r.cards].sort((x, y) => y.percent.estimate - x.percent.estimate).map((c) => c.key) : null;
    } catch { known.clear[p.id] = null; }
  }));
  const { text: contextText, refs } = buildContext(data, known);
  const ctx: RunCtx = { refs, photos: known.photos, facts: async (propertyId) => known.facts[propertyId] ?? null, valueCards: (s) => deps.valueCards(s), values: new Map(), proposals: [] };
  const tools = toolsFor(Object.keys(known.photos).length > 0);

  const rest: Message[] = [];
  let steps = 0, inTok = 0, outTok = 0, summary = '', usedModel = model;
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => { ctrl.abort(); resolve('timeout'); }, deps.timeoutMs ?? UPSTREAM_TIMEOUT_MS); });
  try {
    while (steps < MAX_STEPS) {
      steps++;
      // The last step is a wrap-up: no tool may be called, so the run ends with a closing note instead of a pending tool call.
      const wrapUp = steps === MAX_STEPS;
      const call = (async () => {
        const res = await deps.fetch(ANTHROPIC_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': deps.apiKey!, 'anthropic-version': ANTHROPIC_VERSION },
          body: JSON.stringify(buildRequest(model, contextText, parsed.focus, rest, { tools, wrapUp })),
          signal: ctrl.signal,
        });
        return { status: res.status, body: res.ok ? await res.json().catch(() => null) : (await res.body?.cancel().catch(() => {}), null) };
      })();
      const out = await Promise.race([call, timeout]);
      if (out === 'timeout') return done(502, { error: UNAVAILABLE }, { stage: 'timeout', steps });
      if (out.status < 200 || out.status >= 300) return done(502, { error: UNAVAILABLE }, { upstream: out.status, steps });
      const step = parseStep(out.body, model);
      if (!step) return done(502, { error: UNAVAILABLE }, { stage: 'parse', steps });
      inTok += step.usage.input_tokens; outTok += step.usage.output_tokens; usedModel = step.model;
      // Only the text of the turn that ends the run is the closing note; words written between tool calls are not.
      if (!step.toolUses.length || wrapUp) { summary = step.text; break; }
      rest.push({ role: 'assistant', content: step.content });
      const results = [];
      for (const t of step.toolUses) {
        let r;
        try { r = await runTool(t.name, t.input, ctx); } catch { r = { content: JSON.stringify({ error: 'the tool failed' }), isError: true }; }
        results.push({ type: 'tool_result', tool_use_id: t.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
      }
      rest.push({ role: 'user', content: results });
    }
  } catch {
    return done(502, { error: UNAVAILABLE }, { stage: 'fetch', steps });
  } finally {
    clearTimeout(timer);
  }
  const proposals: Proposal[] = ctx.proposals;
  // The closing note is the model's own free text: it is dropped if it carries a figure, like a title or a reason would be, and a
  // plain note written by this code takes its place, so the host never gets an empty one.
  return done(200, { proposals, summary: closingNote(summary, proposals.length), model: usedModel, usage: { input_tokens: inTok, output_tokens: outTok }, steps },
    { upstream: 200, steps, proposals: proposals.length, input_tokens: inTok, output_tokens: outTok });
}

// ---------------------------------------------------------------- production wiring (Deno only)

export function productionDeps(): OptimizerDeps {
  // deno-lint-ignore no-explicit-any
  const D = (globalThis as any).Deno;
  // deno-lint-ignore no-explicit-any
  let lib: Promise<{ createClient: any }> | null = null;
  const client = async (auth: string) => {
    const { createClient } = await (lib ??= import('npm:@supabase/supabase-js@2.45.4'));
    return createClient(D.env.get('SUPABASE_URL')!, D.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } });
  };
  const limit = Number(D.env.get('OPTIMIZER_HOURLY_LIMIT'));
  return {
    now: () => new Date(),
    apiKey: D.env.get('ANTHROPIC_API_KEY') || undefined,
    model: D.env.get('OPTIMIZER_MODEL') || DEFAULT_MODEL,
    hourlyLimit: Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_HOURLY_LIMIT,
    fetch: (input, init) => fetch(input, init),
    async userId(auth) {
      const sb = await client(auth);
      const { data, error } = await sb.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
      return error || !data?.user?.id ? null : data.user.id;
    },
    async load(auth) {
      const sb = await client(auth);
      // Columns are listed on purpose: never address, links, tokens, guest names.
      const [properties, spaces, listings, imports] = await Promise.all([
        sb.from('properties').select('id, title, city, state, timezone').order('created_at').limit(50),
        sb.from('spaces').select('id, property_id, parent_space_id, category, title, quantity').order('created_at').limit(300),
        sb.from('channel_listings').select('space_id, channel, status, booking_mode').order('created_at').limit(600),
        sb.from('calendar_imports').select('space_id, channel, last_synced_at, last_status').limit(600),
      ]);
      for (const r of [properties, spaces, listings, imports]) if (r.error) throw new Error('load_failed');
      return { properties: properties.data ?? [], spaces: spaces.data ?? [], listings: listings.data ?? [], imports: imports.data ?? [], feeds: [], reservations: [], holds: [] } as HostData;
    },
    async facts(auth, propertyId) {
      const sb = await client(auth);
      const { data, error } = await sb.from('property_attributes').select('key, value, provenance_tag, created_at')
        .eq('property_id', propertyId).is('superseded_at', null).in('key', ['property_type', 'bedrooms', 'pool_present']).order('created_at', { ascending: false });
      if (error || !data) return null;
      // owner-confirmed beats everything else; otherwise the newest row
      const pick = (key: string) => {
        const rows = (data as Array<{ key: string; value: unknown; provenance_tag: string }>).filter((r) => r.key === key && r.provenance_tag !== 'unavailable' && r.value != null);
        return (rows.find((r) => r.provenance_tag === 'owner_confirmed') ?? rows[0])?.value;
      };
      const type = pick('property_type'), beds = Number(pick('bedrooms'));
      const kind = type === 'single_family' || type === 'house' ? 'house' : type === 'condo' ? 'unit' : null;
      if (!kind || !Number.isFinite(beds) || beds < 0) return null;
      // No position, rate or booked nights are passed yet, so a proposal carries a percentage only: the page must not show dollars it was not given.
      return { kind, bedrooms: beds, has: pick('pool_present') === true ? ['private_pool'] : [] };
    },
    async valueCards(subject) { return coreValueCards(subject, FEATURE_VALUES_LA); },
  };
}

const deno = (globalThis as { Deno?: { serve?: (h: (r: Request) => Promise<Response>) => unknown } }).Deno;
if (typeof deno?.serve === 'function') { const deps = productionDeps(); deno.serve((req) => handle(req, deps)); }
