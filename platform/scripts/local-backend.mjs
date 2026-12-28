// A local stand-in for the hosted backend, for testing the Host Console on this computer with made-up data.
//
//   cd platform && npm install && node scripts/local-backend.mjs [--port 9980] [--schema full|live] [--confirm-email required|auto]
//   then open http://127.0.0.1:9980/host/?backend=local
//
// What it is: one HTTP server on 127.0.0.1 that serves the site's files and answers the small part of the hosted API the
// Host Console uses, over an in-memory Postgres (PGlite) with this repo's real migrations applied:
//   /auth/v1/*      sign-up, email confirmation, sign-in, refresh, password reset, sign-out, account deletion (admin)
//   /rest/v1/*      table reads and writes and /rpc calls, run as the signed-in user so row-level security decides
//   /functions/v1/* booking-guard, calendar-sync, calendar-feed and delete-account, the repo's own handlers
//   /__local/*      test helpers: the "outbox" (emails that would have been sent) and made-up calendar feeds
// What it is not: Supabase. Only the query shapes the Host Console sends are understood. It never sends an email (links
// are written to the outbox instead), never fetches a calendar from the internet (feeds come from /__local/ical), and
// listens only on the loopback address. Keys are made up at start and never leave this process.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLATFORM = path.resolve(HERE, '..');
const ROOT = path.resolve(PLATFORM, '..');
const MIGRATIONS = path.join(PLATFORM, 'supabase/migrations');
const AUTH_STUB = path.join(PLATFORM, 'tests/helpers/auth_stub.sql');
// --schema live: the parts of the schema that are switched on for real hosts today. Payouts and expenses are; kept dates, guest
// messages, prices and the AI manager (the later files) are not. Add a file here when its part is switched on.
const LIVE = [/^20261116/, /^20261124010000_/, /^20261124020000_/, /^20261124030000_/, /^20261124040000_/];

// ------------------------------------------------------------------ options
export function parseArgs(argv) {
  // maxRows: like the hosted API's row cap (1000 by default there), a read returns at most this many rows whatever it asks for
  const o = { port: 9980, schema: 'full', confirmEmail: 'required', quiet: false, maxRows: 1000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') o.port = Number(argv[++i]);
    else if (a === '--schema') o.schema = argv[++i];
    else if (a === '--confirm-email') o.confirmEmail = argv[++i];
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--max-rows') o.maxRows = Number(argv[++i]);
  }
  if (!['full', 'live'].includes(o.schema)) throw new Error('--schema is full or live');
  if (!['required', 'auto'].includes(o.confirmEmail)) throw new Error('--confirm-email is required or auto');
  return o;
}

// ------------------------------------------------------------------ tokens (HS256, secret made up at start)
const b64u = (b) => Buffer.from(b).toString('base64url');
function signer(secret) {
  const sign = (claims) => {
    const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const body = b64u(JSON.stringify(claims));
    return `${head}.${body}.${crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
  };
  const verify = (token) => {
    const [h, b, s] = String(token ?? '').split('.');
    if (!h || !b || !s) return null;
    const want = crypto.createHmac('sha256', secret).update(`${h}.${b}`).digest();
    const got = Buffer.from(s, 'base64url');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    try { const c = JSON.parse(Buffer.from(b, 'base64url').toString()); return c.exp && c.exp * 1000 < Date.now() ? null : c; } catch { return null; }
  };
  return { sign, verify };
}

// ------------------------------------------------------------------ passwords
const hashPw = (pw) => { const salt = crypto.randomBytes(16); return `${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`; };
const pwOk = (pw, stored) => { const [s, h] = String(stored).split(':'); const got = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 32); return crypto.timingSafeEqual(got, Buffer.from(h, 'hex')); };

// ------------------------------------------------------------------ database
export async function openDb({ schema = 'full' } = {}) {
  const db = new PGlite();
  await db.exec(fs.readFileSync(AUTH_STUB, 'utf8'));
  // The hosted auth table has more columns; these are the ones this stand-in needs. Kept out of reach of the API roles.
  await db.exec(`create schema local_auth;
    create table local_auth.accounts (id uuid primary key references auth.users (id) on delete cascade, email text not null unique,
      pw_hash text not null, confirmed_at timestamptz, created_at timestamptz not null default now());
    revoke all on schema local_auth from public;`);
  const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort().filter((f) => schema === 'full' || LIVE.some((re) => re.test(f)));
  for (const f of files) {
    try { await db.exec(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8')); } catch (e) { e.message = `${f}: ${e.message}`; throw e; }
  }
  return { db, migrations: files };
}

// ------------------------------------------------------------------ a small PostgREST-like layer
const IDENT = /^[a-z_][a-z0-9_]*$/;
const q = (id) => { if (!IDENT.test(id)) throw apiError(400, 'PGRST100', `"${id}" is not a column name this server accepts`); return `"${id}"`; };
function apiError(status, code, message, extra = {}) { return Object.assign(new Error(message), { status, body: { code, message, details: extra.details ?? null, hint: extra.hint ?? null } }); }

/** Splits a select list at top-level commas: "id, a:t!fk(x, y)" -> ["id", "a:t!fk(x, y)"]. */
function splitTop(s) {
  const out = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
export function parseSelect(s) {
  return splitTop(String(s || '*').replace(/\s+/g, '')).map((item) => {
    const m = /^(?:([a-z_][a-z0-9_]*):)?([a-z_][a-z0-9_]*)(?:!([a-z_][a-z0-9_]*))?\((.*)\)$/s.exec(item);
    if (m) return { embed: true, alias: m[1] ?? m[2], table: m[2], hint: m[3] ?? null, select: parseSelect(m[4]) };
    if (item === '*') return { star: true };
    const c = /^(?:([a-z_][a-z0-9_]*):)?([a-z_][a-z0-9_]*)$/.exec(item);
    if (!c) throw apiError(400, 'PGRST100', `Could not read the select item "${item}"`);
    return { column: c[2], alias: c[1] ?? c[2] };
  });
}

function makeRest(db, { maxRows = 1000 } = {}) {
  const fkCache = new Map();
  async function fks(a, b) { // single-column foreign keys between tables a and b, in both directions
    const key = `${a}|${b}`;
    if (!fkCache.has(key)) {
      const r = await db.query(`select c.conname, cl.relname as from_table, ca.attname as from_col, rl.relname as to_table, ra.attname as to_col
        from pg_constraint c join pg_class cl on cl.oid = c.conrelid join pg_class rl on rl.oid = c.confrelid
        join pg_namespace n on n.oid = cl.relnamespace
        join pg_attribute ca on ca.attrelid = c.conrelid and ca.attnum = c.conkey[1]
        join pg_attribute ra on ra.attrelid = c.confrelid and ra.attnum = c.confkey[1]
        where c.contype = 'f' and n.nspname = 'public' and array_length(c.conkey, 1) = 1
          and ((cl.relname = $1 and rl.relname = $2) or (cl.relname = $2 and rl.relname = $1))`, [a, b]);
      fkCache.set(key, r.rows);
    }
    return fkCache.get(key);
  }
  let n = 0; const alias = () => `t${++n}`;

  /** SQL for the columns of `items` read from table alias `ta` of table `table`; appends inner-join conditions to `where`. */
  async function columnsSql(table, ta, items, where) {
    const parts = [];
    for (const it of items) {
      if (it.star) { parts.push(`${ta}.*`); continue; }
      if (!it.embed) { parts.push(`${ta}.${q(it.column)} as ${q(it.alias)}`); continue; }
      const rels = (await fks(table, it.table)).filter((r) => !it.hint || it.hint === 'inner' || r.conname === it.hint);
      if (rels.length !== 1) throw apiError(400, 'PGRST201', `Could not find one relationship between ${table} and ${it.table}`);
      const r = rels[0]; const ea = alias(); const inner = it.hint === 'inner';
      const sub = []; const cols = await columnsSql(it.table, ea, it.select, sub);
      if (r.from_table === table && r.to_table === it.table) { // many-to-one: an object
        const cond = `${ea}.${q(r.to_col)} = ${ta}.${q(r.from_col)}`;
        parts.push(`(select row_to_json(x) from (select ${cols} from public.${q(it.table)} ${ea} where ${[cond, ...sub].join(' and ')} limit 1) x) as ${q(it.alias)}`);
        if (inner) where.push(`exists (select 1 from public.${q(it.table)} ${ea} where ${[cond, ...sub].join(' and ')})`);
      } else { // one-to-many: an array
        const cond = `${ea}.${q(r.from_col)} = ${ta}.${q(r.to_col)}`;
        parts.push(`coalesce((select json_agg(x) from (select ${cols} from public.${q(it.table)} ${ea} where ${[cond, ...sub].join(' and ')}) x), '[]'::json) as ${q(it.alias)}`);
        if (inner) where.push(`exists (select 1 from public.${q(it.table)} ${ea} where ${[cond, ...sub].join(' and ')})`);
      }
    }
    return parts.join(', ') || `${ta}.*`;
  }

  const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);
  const OPS = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'like', ilike: 'ilike' };
  function filters(params, ta, args) {
    const out = [];
    for (const [k, v] of params) {
      if (RESERVED.has(k)) continue;
      const col = `${ta}.${q(k)}`;
      const m = /^(not\.)?([a-z]+)\.(.*)$/s.exec(v);
      if (!m) throw apiError(400, 'PGRST100', `Could not read the filter ${k}=${v}`);
      const [, not, op, val] = m; let sql;
      if (op === 'is') {
        const lit = { null: 'null', true: 'true', false: 'false' }[val.toLowerCase()];
        if (!lit) throw apiError(400, 'PGRST100', `is.${val} is not understood`);
        sql = `${col} is ${lit}`;
      } else if (op === 'in') {
        const vals = val.replace(/^\(|\)$/g, '').split(',').map((x) => x.replace(/^"|"$/g, ''));
        sql = vals.length ? `${col}::text in (${vals.map((x) => { args.push(x); return `$${args.length}`; }).join(', ')})` : 'false';
      } else if (OPS[op]) {
        args.push(op.endsWith('like') ? val.replace(/\*/g, '%') : val);
        sql = `${col} ${OPS[op]} $${args.length}`;
      } else throw apiError(400, 'PGRST100', `The operator ${op} is not supported here`);
      out.push(not ? `not (${sql})` : sql);
    }
    return out;
  }
  function orderSql(params, ta) {
    const o = params.get('order'); if (!o) return '';
    return ' order by ' + o.split(',').map((p) => {
      const [c, dir, nulls] = p.split('.');
      return `${ta}.${q(c)} ${dir === 'desc' ? 'desc' : 'asc'}${nulls === 'nullsfirst' ? ' nulls first' : nulls === 'nullslast' ? ' nulls last' : ''}`;
    }).join(', ');
  }
  async function checkTable(table) {
    const r = await db.query(`select 1 from information_schema.tables where table_schema = 'public' and table_name = $1`, [table]);
    if (!r.rows.length) throw apiError(404, '42P01', `relation "public.${table}" does not exist`);
  }
  async function read(table, params, extraWhere = null) {
    await checkTable(table);
    const ta = 't0'; const args = []; const where = filters(params, ta, args);
    if (extraWhere) where.push(extraWhere);
    const cols = await columnsSql(table, ta, parseSelect(params.get('select')), where);
    const asked = params.get('limit') ? Math.max(0, Number(params.get('limit')) | 0) : Infinity;
    const cap = Math.min(asked, maxRows > 0 ? maxRows : 100000, 100000);
    const lim = ` limit ${cap}`;
    const off = params.get('offset') ? ` offset ${Math.max(0, Number(params.get('offset')) | 0)}` : '';
    const sql = `select coalesce(json_agg(r), '[]'::json) as rows from (select ${cols} from public.${q(table)} ${ta}${where.length ? ` where ${where.join(' and ')}` : ''}${orderSql(params, ta)}${lim}${off}) r`;
    return (await db.query(sql, args)).rows[0].rows;
  }
  const project = (rows, params) => {
    if (!params.has('select')) return rows;
    const items = parseSelect(params.get('select'));
    if (items.some((i) => i.star)) return rows;
    return rows.map((r) => Object.fromEntries(items.filter((i) => !i.embed).map((i) => [i.alias, r[i.column]])));
  };
  async function insert(table, params, body, prefer) {
    await checkTable(table);
    const rows = Array.isArray(body) ? body : [body];
    const upsert = /resolution=merge-duplicates/.test(prefer); const ignore = /resolution=ignore-duplicates/.test(prefer);
    const conflict = (params.get('on_conflict') ?? '').split(',').filter(Boolean);
    const out = [];
    // rows grouped by their own keys, so a column a row leaves out takes its default
    const groups = new Map();
    for (const r of rows) { const k = Object.keys(r).sort().join(','); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    for (const [k, rs] of groups) {
      const cols = k.split(',').filter(Boolean);
      let sql = cols.length
        ? `insert into public.${q(table)} (${cols.map(q).join(', ')}) select ${cols.map(q).join(', ')} from json_populate_recordset(null::public.${q(table)}, $1::json)`
        : `insert into public.${q(table)} default values`;
      if ((upsert || ignore) && conflict.length) {
        const set = cols.filter((c) => !conflict.includes(c));
        sql += ` on conflict (${conflict.map(q).join(', ')}) do ${ignore || !set.length ? 'nothing' : `update set ${set.map((c) => `${q(c)} = excluded.${q(c)}`).join(', ')}`}`;
      }
      if (!cols.length && rs.length > 1) throw apiError(400, 'PGRST100', 'empty rows');
      const r = await db.query(`${sql} returning *`, cols.length ? [JSON.stringify(rs)] : []);
      out.push(...r.rows);
    }
    return project(out, params);
  }
  async function update(table, params, body) {
    await checkTable(table);
    const cols = Object.keys(body ?? {}); if (!cols.length) return [];
    const args = [JSON.stringify(body)]; const where = filters(params, 't0', args);
    const sql = `update public.${q(table)} t0 set ${cols.map((c) => `${q(c)} = r.${q(c)}`).join(', ')} from json_populate_record(null::public.${q(table)}, $1::json) r${where.length ? ` where ${where.join(' and ')}` : ''} returning t0.*`;
    return project((await db.query(sql, args)).rows, params);
  }
  async function remove(table, params) {
    await checkTable(table);
    const args = []; const where = filters(params, 't0', args);
    return project((await db.query(`delete from public.${q(table)} t0${where.length ? ` where ${where.join(' and ')}` : ''} returning t0.*`, args)).rows, params);
  }
  async function rpc(fn, body) {
    if (!IDENT.test(fn)) throw apiError(404, 'PGRST202', 'No such function');
    const r = await db.query(`select p.proretset, pg_get_function_result(p.oid) as result, p.proargnames,
        (select array_agg(format_type(t, null) order by i) from unnest(p.proargtypes::oid[]) with ordinality as a(t, i)) as argtypes
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [fn]);
    if (!r.rows.length) throw apiError(404, 'PGRST202', `Could not find the function public.${fn}`);
    const keys = Object.keys(body ?? {}).filter((k) => IDENT.test(k));
    const typeOf = (k) => { const i = (r.rows[0].proargnames ?? []).indexOf(k); return i >= 0 ? (r.rows[0].argtypes ?? [])[i] : null; };
    const args = keys.map((k) => { const v = body[k]; return v !== null && typeof v === 'object' ? JSON.stringify(v) : v; });
    // a JSON array for a Postgres array argument (text[], uuid[]) is turned into that array, as PostgREST does
    const ph = (k, i) => { const t = typeOf(k); return t && t.endsWith('[]') && Array.isArray(body[k]) ? `array(select jsonb_array_elements_text($${i + 1}::jsonb))::${t}` : `$${i + 1}`; };
    const call = `public.${q(fn)}(${keys.map((k, i) => `${q(k)} => ${ph(k, i)}`).join(', ')})`;
    const p = r.rows[0];
    if (p.proretset || /^TABLE\(/.test(p.result)) return (await db.query(`select coalesce(json_agg(x), '[]'::json) as v from ${call} x`, args)).rows[0].v;
    if (p.result === 'void') { await db.query(`select ${call}`, args); return null; }
    return (await db.query(`select to_json(${call}) as v`, args)).rows[0].v;
  }
  return { read, insert, update, remove, rpc };
}

// SQLSTATE -> HTTP status, close to PostgREST's own table
function pgStatus(code, role) {
  if (code === '42501') return role === 'anon' ? 401 : 403;
  if (/^23(505|503|P01)$/.test(code)) return 409;
  if (code === '42P01' || code === '42883') return 404;
  if (code === 'P0002') return 404;
  return 400;
}

// ------------------------------------------------------------------ the server
export async function startLocalBackend(opts = {}) {
  const o = { ...parseArgs([]), ...opts };
  const log = o.quiet ? () => {} : (...a) => console.log('[local-backend]', ...a);
  const { db, migrations } = await openDb({ schema: o.schema });
  const rest = makeRest(db, o);
  const jwt = signer(crypto.randomBytes(32));
  const now = () => Math.floor(Date.now() / 1000);
  const ANON_KEY = 'local-anon-key';
  const SERVICE_KEY = jwt.sign({ role: 'service_role', iss: 'local-backend', iat: now(), exp: now() + 30 * 86400 });
  const refreshTokens = new Map(); // token -> user id
  const outbox = []; // emails that would have been sent: { to, kind, link, at }
  const icalFeeds = new Map(); // made-up calendar feeds: url -> text
  const calls = []; // functions called, for tests
  // One request at a time: PGlite is one connection. Races are tested as interleavings of whole requests.
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  async function asRole(claims, fn) {
    return serial(() => db.transaction(async (tx) => {
      await tx.query(`select set_config('role', $1, true), set_config('request.jwt.claim.sub', $2, true), set_config('request.jwt.claims', $3, true)`,
        [claims.role, claims.sub ?? '', JSON.stringify(claims)]);
      const r = await fn(tx);
      await tx.query(`reset role`);
      return r;
    }));
  }
  const restOn = (tx) => makeRest(tx, o);

  const userRow = async (id) => (await serial(() => db.query(`select a.id, a.email, a.confirmed_at, a.created_at, u.raw_user_meta_data from local_auth.accounts a join auth.users u on u.id = a.id where a.id = $1`, [id]))).rows[0] ?? null;
  const userJson = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: u.confirmed_at, confirmed_at: u.confirmed_at,
    created_at: new Date(u.created_at).toISOString(), user_metadata: u.raw_user_meta_data ?? {}, app_metadata: { provider: 'email', providers: ['email'] }, identities: [] });
  function session(u, extra = {}) {
    const exp = now() + 3600;
    const access = jwt.sign({ sub: u.id, role: 'authenticated', aud: 'authenticated', email: u.email, iat: now(), exp, ...extra });
    const refresh = crypto.randomBytes(24).toString('base64url'); refreshTokens.set(refresh, u.id);
    return { access_token: access, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: refresh, user: userJson(u) };
  }
  const claimsOf = (req) => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const c = bearer && bearer !== ANON_KEY ? jwt.verify(bearer) : null;
    return c && ['authenticated', 'service_role'].includes(c.role) ? c : { role: 'anon' };
  };
  const linkFor = (origin, type, userId, redirect) => {
    const token = jwt.sign({ purpose: type, sub: userId, iat: now(), exp: now() + 3600 });
    return `${origin}/auth/v1/verify?type=${type}&token=${token}&redirect_to=${encodeURIComponent(redirect || `${origin}/host/`)}`;
  };
  const safeRedirect = (origin, r) => { try { const u = new URL(r, origin); return u.origin === origin ? u.href : `${origin}/host/`; } catch { return `${origin}/host/`; } };

  // ---------------------------------------------------------------- functions: the repo's handlers, wired to this server
  globalThis.Deno ??= { env: { get: (k) => ({ SUPABASE_URL: base(), SUPABASE_ANON_KEY: ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY })[k] } };
  const io = {
    resolve: async () => ['93.184.216.34'], // a public address: the safe-fetch checks run, then the fake fetch answers
    fetch: async (url) => { const t = icalFeeds.get(String(url)); return t == null ? new Response('not found', { status: 404 }) : new Response(t, { status: 200, headers: { 'content-type': 'text/calendar' } }); },
  };
  let fns = null;
  async function loadFunctions() {
    if (fns) return fns;
    // `npm:@supabase/supabase-js@x` (the Deno spelling) resolves to this folder's node_modules
    register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, next) { if (s.startsWith('npm:')) { const m = /^npm:(@?[^@]+)/.exec(s); return next(m[1], { ...c, parentURL: ${JSON.stringify(pathToFileURL(path.join(PLATFORM, 'package.json')).href)} }); } return next(s, c); }`)}`);
    const F = (p) => import(pathToFileURL(path.join(PLATFORM, 'supabase/functions', p)).href);
    const [guard, sync, feed, del] = await Promise.all([F('booking-guard/index.ts'), F('calendar-sync/index.ts'), F('calendar-feed/index.ts'), F('delete-account/index.ts')]);
    const g = guard.productionDeps(); const s = sync.productionDeps(); const f = feed.productionDeps(); const d = del.productionDeps();
    fns = { 'booking-guard': (r) => guard.handle(r, { ...g, io }), 'calendar-sync': (r) => sync.handle(r, { ...s, io }), 'calendar-feed': (r) => feed.handle(r, f),
      // the real function, with its real supabase-js calls (auth.getUser, auth.admin.deleteUser) answered by this server
      'delete-account': (r) => del.handle(r, d) };
    return fns;
  }

  // ---------------------------------------------------------------- HTTP
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
  const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type, prefer, accept, accept-profile, content-profile, range, x-supabase-api-version', 'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS', 'access-control-expose-headers': 'content-range' };
  const send = (res, status, body, headers = {}) => {
    if (body === undefined || status === 204) { res.writeHead(status, { ...CORS, ...headers }); return res.end(); }
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...CORS, ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const readBody = (req) => new Promise((ok, no) => { const b = []; req.on('data', (c) => b.push(c)); req.on('end', () => ok(Buffer.concat(b).toString('utf8'))); req.on('error', no); });
  const jsonBody = async (req) => { const t = await readBody(req); try { return t ? JSON.parse(t) : {}; } catch { throw apiError(400, 'PGRST102', 'The body is not JSON'); } };
  const authErr = (res, status, code, msg) => send(res, status, { code: status, error_code: code, msg, error: code, error_description: msg });
  const SUPABASE_UMD = path.join(PLATFORM, 'node_modules/@supabase/supabase-js/dist/umd');

  let server; const base = () => `http://127.0.0.1:${server.address().port}`;

  async function handleAuth(req, res, url) {
    const p = url.pathname.slice('/auth/v1'.length);
    if (p === '/settings') return send(res, 200, { external: { email: true }, disable_signup: false, mailer_autoconfirm: o.confirmEmail === 'auto' });
    if (p === '/signup' && req.method === 'POST') {
      const b = await jsonBody(req); const email = String(b.email ?? '').trim().toLowerCase(); const pw = String(b.password ?? '');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return authErr(res, 400, 'validation_failed', 'Unable to validate email address: invalid format');
      if (pw.length < 6) return authErr(res, 422, 'weak_password', 'Password should be at least 6 characters.');
      const existing = (await serial(() => db.query('select id from local_auth.accounts where email = $1', [email]))).rows[0];
      if (existing) {
        if (o.confirmEmail === 'auto') return authErr(res, 422, 'user_already_exists', 'User already registered');
        // as the hosted service does with confirmation on: an answer that does not say whether the address has an account
        return send(res, 200, { id: crypto.randomUUID(), aud: 'authenticated', role: '', email, identities: [], user_metadata: {}, app_metadata: {}, created_at: new Date().toISOString() });
      }
      const id = crypto.randomUUID(); const meta = b.data && typeof b.data === 'object' ? b.data : {};
      await serial(() => db.transaction(async (tx) => {
        await tx.query('insert into auth.users (id, raw_user_meta_data) values ($1, $2)', [id, JSON.stringify(meta)]);
        await tx.query('insert into local_auth.accounts (id, email, pw_hash, confirmed_at) values ($1, $2, $3, $4)', [id, email, hashPw(pw), o.confirmEmail === 'auto' ? new Date().toISOString() : null]);
      }));
      const u = await userRow(id);
      if (o.confirmEmail === 'auto') return send(res, 200, session(u));
      outbox.push({ to: email, kind: 'confirm_signup', link: linkFor(base(), 'signup', id, safeRedirect(base(), url.searchParams.get('redirect_to'))), at: new Date().toISOString() });
      log(`would send a confirmation email to ${email} (see /__local/outbox)`);
      return send(res, 200, userJson(u));
    }
    if (p === '/verify' && req.method === 'GET') {
      const c = jwt.verify(url.searchParams.get('token')); const type = url.searchParams.get('type');
      const redirect = safeRedirect(base(), url.searchParams.get('redirect_to'));
      if (!c || c.purpose !== type || !['signup', 'recovery'].includes(type)) { res.writeHead(303, { location: `${redirect}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired` }); return res.end(); }
      if (type === 'signup') await serial(() => db.query('update local_auth.accounts set confirmed_at = coalesce(confirmed_at, now()) where id = $1', [c.sub]));
      const u = await userRow(c.sub); if (!u) { res.writeHead(303, { location: `${redirect}#error=access_denied&error_code=user_not_found` }); return res.end(); }
      const s = session(u);
      res.writeHead(303, { location: `${redirect}#access_token=${s.access_token}&expires_at=${s.expires_at}&expires_in=3600&refresh_token=${s.refresh_token}&token_type=bearer&type=${type}` });
      return res.end();
    }
    if (p === '/token' && req.method === 'POST') {
      const b = await jsonBody(req); const grant = url.searchParams.get('grant_type');
      if (grant === 'password') {
        const a = (await serial(() => db.query('select id, pw_hash, confirmed_at from local_auth.accounts where email = $1', [String(b.email ?? '').trim().toLowerCase()]))).rows[0];
        if (!a || !pwOk(String(b.password ?? ''), a.pw_hash)) return authErr(res, 400, 'invalid_credentials', 'Invalid login credentials');
        if (!a.confirmed_at) return authErr(res, 400, 'email_not_confirmed', 'Email not confirmed');
        return send(res, 200, session(await userRow(a.id)));
      }
      if (grant === 'refresh_token') {
        const id = refreshTokens.get(b.refresh_token); refreshTokens.delete(b.refresh_token);
        const u = id && await userRow(id);
        if (!u) return authErr(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found');
        return send(res, 200, session(u));
      }
      return authErr(res, 400, 'unsupported_grant_type', 'unsupported grant type');
    }
    if (p === '/recover' && req.method === 'POST') {
      const b = await jsonBody(req); const email = String(b.email ?? '').trim().toLowerCase();
      const a = (await serial(() => db.query('select id from local_auth.accounts where email = $1', [email]))).rows[0];
      if (a) outbox.push({ to: email, kind: 'reset_password', link: linkFor(base(), 'recovery', a.id, safeRedirect(base(), url.searchParams.get('redirect_to'))), at: new Date().toISOString() });
      return send(res, 200, {});
    }
    if (p === '/user') {
      const c = claimsOf(req); if (c.role !== 'authenticated') return authErr(res, 401, 'no_authorization', 'This endpoint requires a valid Bearer token');
      if (req.method === 'PUT') {
        const b = await jsonBody(req);
        if (b.password != null) { if (String(b.password).length < 6) return authErr(res, 422, 'weak_password', 'Password should be at least 6 characters.'); await serial(() => db.query('update local_auth.accounts set pw_hash = $2 where id = $1', [c.sub, hashPw(String(b.password))])); }
        if (b.data && typeof b.data === 'object') await serial(() => db.query(`update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || $2::jsonb where id = $1`, [c.sub, JSON.stringify(b.data)]));
      }
      const u = await userRow(c.sub); return u ? send(res, 200, userJson(u)) : authErr(res, 404, 'user_not_found', 'User not found');
    }
    if (p === '/logout' && req.method === 'POST') { for (const [t, id] of refreshTokens) if (id === claimsOf(req).sub) refreshTokens.delete(t); return send(res, 204); }
    const adm = /^\/admin\/users\/([0-9a-f-]{36})$/.exec(p);
    if (adm && req.method === 'DELETE') {
      if (claimsOf(req).role !== 'service_role') return authErr(res, 403, 'not_admin', 'User not allowed');
      await serial(() => db.query('delete from auth.users where id = $1', [adm[1]]));
      for (const [t, id] of refreshTokens) if (id === adm[1]) refreshTokens.delete(t);
      return send(res, 200, {});
    }
    return authErr(res, 404, 'not_found', 'Not found');
  }

  async function handleRest(req, res, url) {
    const claims = claimsOf(req);
    const p = url.pathname.slice('/rest/v1/'.length);
    const prefer = req.headers.prefer ?? ''; const wantsObject = /vnd\.pgrst\.object/.test(req.headers.accept ?? '');
    const params = url.searchParams;
    const body = ['POST', 'PATCH'].includes(req.method) ? await jsonBody(req) : null;
    try {
      const out = await asRole(claims, async (tx) => {
        const R = restOn(tx);
        if (p.startsWith('rpc/')) return R.rpc(p.slice(4), body);
        if (!IDENT.test(p)) throw apiError(404, 'PGRST205', 'Not found');
        if (req.method === 'GET' || req.method === 'HEAD') return R.read(p, params);
        if (req.method === 'POST') return R.insert(p, params, body, prefer);
        if (req.method === 'PATCH') return R.update(p, params, body);
        if (req.method === 'DELETE') return R.remove(p, params);
        throw apiError(405, 'PGRST000', 'Method not allowed');
      });
      if (p.startsWith('rpc/')) return send(res, 200, JSON.stringify(out ?? null));
      const minimal = req.method !== 'GET' && !/return=representation/.test(prefer);
      if (wantsObject) {
        if (!Array.isArray(out) || out.length !== 1) return send(res, 406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${Array.isArray(out) ? out.length : 0} rows`, hint: null });
        return send(res, req.method === 'POST' ? 201 : 200, out[0]);
      }
      if (minimal) return send(res, req.method === 'POST' ? 201 : 204);
      return send(res, req.method === 'POST' ? 201 : 200, out, { 'content-range': `0-${Math.max(0, out.length - 1)}/*` });
    } catch (e) {
      if (e.body) return send(res, e.status, e.body);
      const code = e.code ?? 'XX000';
      return send(res, pgStatus(code, claims.role), { code, message: e.message, details: e.detail ?? null, hint: e.hint ?? null });
    }
  }

  async function handleFunction(req, res, url) {
    const name = url.pathname.split('/')[3];
    if (req.method === 'OPTIONS') return send(res, 204);
    if (name === 'ai-manager') return send(res, 404, { error: "The AI manager runs from the Host Console's rules in this version." });
    const f = (await loadFunctions())[name];
    if (!f) return send(res, 404, { error: 'Function not found' }); // as the hosted gateway does for a function that is not deployed
    calls.push(name);
    const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : undefined;
    const r = await f(new Request(`${base()}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body }));
    const headers = Object.fromEntries(r.headers); res.writeHead(r.status, { ...CORS, ...headers }); res.end(Buffer.from(await r.arrayBuffer()));
  }

  async function handleLocal(req, res, url) {
    const p = url.pathname.slice('/__local/'.length);
    if (p === 'outbox') return send(res, 200, outbox);
    if (p === 'calls') return send(res, 200, calls);
    if (p === 'ical' && req.method === 'POST') { const b = await jsonBody(req); if (!/^https:\/\//.test(b.url ?? '')) return send(res, 400, { error: 'url must be https' }); icalFeeds.set(b.url, String(b.body ?? '')); return send(res, 200, { ok: true }); }
    if (p === 'sql' && req.method === 'POST') { // read-only counts for tests: superuser, a single select only
      const b = await jsonBody(req); const sql = String(b.sql ?? '');
      if (!/^\s*select\b/i.test(sql) || /;/.test(sql.trim().replace(/;$/, ''))) return send(res, 400, { error: 'one select only' });
      return send(res, 200, (await serial(() => db.query(sql, b.params ?? []))).rows);
    }
    if (p === 'sync' && req.method === 'POST') { // the 15-minute schedule, run now (as the service role)
      const f = (await loadFunctions())['calendar-sync'];
      const r = await f(new Request(`${base()}/functions/v1/calendar-sync`, { method: 'POST', headers: { authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json' }, body: '{}' }));
      return send(res, r.status, await r.text());
    }
    if (p === 'config') return send(res, 200, { schema: o.schema, confirmEmail: o.confirmEmail, migrations });
    return send(res, 404, { error: 'not found' });
  }

  function handleStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel.startsWith('/__vendor/supabase-js/')) { const f = path.join(SUPABASE_UMD, path.basename(rel)); if (fs.existsSync(f)) { res.writeHead(200, { 'content-type': MIME['.js'] }); return fs.createReadStream(f).pipe(res); } }
    if (rel.endsWith('/')) rel += 'index.html';
    const f = path.join(ROOT, rel);
    if (!f.startsWith(ROOT + path.sep) || /[\\/](node_modules|\.git|\.env)/.test(f.slice(ROOT.length)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  }

  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'OPTIONS') return send(res, 204);
      if (url.pathname.startsWith('/auth/v1/')) return await handleAuth(req, res, url);
      if (url.pathname.startsWith('/rest/v1/')) return await handleRest(req, res, url);
      if (url.pathname.startsWith('/functions/v1/')) return await handleFunction(req, res, url);
      if (url.pathname.startsWith('/__local/')) return await handleLocal(req, res, url);
      return handleStatic(req, res, url);
    } catch (e) {
      log('error', req.method, url.pathname, e.message);
      if (!res.headersSent) send(res, e.status ?? 500, e.body ?? { error: 'local backend error', message: e.message });
    }
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(o.port, '127.0.0.1', ok); });
  log(`listening on ${base()} (schema: ${o.schema}, ${migrations.length} migrations; email confirmation: ${o.confirmEmail})`);
  log(`open ${base()}/host/?backend=local`);
  // tests only: a login token for a user with extra claims (for example everyspace_actor = 'agent', as an AI manager token would carry)
  const tokenFor = (userId, extra = {}) => jwt.sign({ sub: userId, role: 'authenticated', aud: 'authenticated', iat: now(), exp: now() + 600, ...extra });
  return { url: base(), server, db, outbox, icalFeeds, calls, tokenFor, close: () => new Promise((r) => server.close(r)), serviceQuery: (sql, params) => serial(() => db.query(sql, params)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  startLocalBackend(parseArgs(process.argv.slice(2))).catch((e) => { console.error(e); process.exit(1); });
}
