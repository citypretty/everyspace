// Sign-up guard: email cleaning (SQL and TS on the same examples), the before-user-created hook, backfill, spike, undo.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { freshDb, as } from './helpers/db.mjs';
import { normalizeEmail } from '../supabase/functions/_shared/email-normalize.ts';
import { DISPOSABLE_DOMAINS, isDisposable } from '../supabase/functions/_shared/disposable-domains.ts';

const FILE = '20261223010000_signup_guard.sql';
const DIR = new URL('../supabase/migrations/', import.meta.url);
const MIGRATION = readFileSync(new URL(FILE, DIR), 'utf8');
const UNDO = readFileSync(new URL(`undo/${FILE}`, DIR), 'utf8');

const VECTORS: [string | null, string | null][] = [
  ['j.doe+1@gmail.com', 'jdoe@gmail.com'],
  ['jdoe@gmail.com', 'jdoe@gmail.com'],
  ['  J.Doe@GMail.com \n', 'jdoe@gmail.com'],
  ['j.d.o.e+a+b@googlemail.com', 'jdoe@gmail.com'],
  ['jane.doe+home@example.com', 'jane.doe@example.com'],
  ['Jane.Doe@Example.com', 'jane.doe@example.com'],
  ['j.doe@mail.gmail.com', 'j.doe@mail.gmail.com'],
  ['+tag@example.com', '+tag@example.com'],
  ['+tag@gmail.com', '+tag@gmail.com'],
  ['a@b@example.com', 'a@b@example.com'],
  ['no-at-sign', null],
  ['@example.com', null],
  ['jane@', null],
  ['', null],
  [null, null],
];

// What the hosted project has and the shared stand-in lacks: the real auth.users columns and the Auth server's role.
const HOSTED = `
  create role supabase_auth_admin nologin;
  alter table auth.users add column email text, add column email_confirmed_at timestamptz, add column created_at timestamptz default now();
  grant usage on schema auth to supabase_auth_admin;
  grant all on auth.users to supabase_auth_admin;`;

let db: any, one: any;
const setUp = async (seed = '') => {
  ({ db, one } = await freshDb({ pause: { before: FILE.slice(0, 14), run: (d: any) => d.exec(HOSTED + seed) } }));
};
beforeEach(() => setUp());

let nextIp = 0;
const freshIp = () => `198.51.${Math.floor(++nextIp / 250)}.${nextIp % 250}`;
const asAuth = async (fn: () => Promise<any>) => {
  await db.exec('set role supabase_auth_admin');
  try { return await fn(); } finally { await db.exec('reset role'); }
};
const hook = (email: string, { ip = freshIp(), id = randomUUID(), provider = 'email' } = {}) => asAuth(async () => (await one(
  'select signup_guard.before_user_created($1::jsonb) as r', [JSON.stringify({
    metadata: { uuid: randomUUID(), time: new Date().toISOString(), name: 'before-user-created', ip_address: ip },
    user: { id, aud: 'authenticated', role: '', email, phone: '', app_metadata: { provider, providers: [provider] }, user_metadata: {}, identities: [], is_anonymous: false },
  })])).r);
const createUser = (id: string, email: string, confirmed = true, age = '0 hours') => asAuth(() => db.query(
  `insert into auth.users (id, email, email_confirmed_at, created_at) values ($1, $2, case when $3 then now() end, now() - $4::interval)`, [id, email, confirmed, age]));
const signUp = async (email: string, opts: any = {}) => {
  const id = opts.id ?? randomUUID();
  const r = await hook(email, { ...opts, id });
  if (!r.error) await createUser(id, email);
  return { id, r };
};
const EXISTS = { error: { http_code: 409, message: 'You already have an account. Sign in instead.' } };

test('email cleaning gives the same answer in SQL and TypeScript', async () => {
  for (const [raw, want] of VECTORS) {
    assert.equal(normalizeEmail(raw), want, `TS ${raw}`);
    assert.equal((await one('select signup_guard.normalize_email($1) as e', [raw])).e, want, `SQL ${raw}`);
  }
});

test('the throwaway list is the same in SQL and TypeScript', async () => {
  const rows = (await db.query('select domain from signup_guard.disposable_domains')).rows.map((r: any) => r.domain);
  assert.deepEqual(rows.sort(), [...DISPOSABLE_DOMAINS].sort());
  assert.ok(isDisposable('a@x.MAILINATOR.com') && !isDisposable('a@notmailinator.example') && !isDisposable('samplea@gmail.com'));
});

test('a second account for the same person is refused, by email or by Google', async () => {
  const first = await signUp('jdoe@gmail.com');
  assert.deepEqual(first.r, {});
  assert.deepEqual((await signUp('j.doe+1@gmail.com')).r, EXISTS);
  assert.deepEqual((await signUp('J.Doe@googlemail.com', { provider: 'google' })).r, EXISTS);
  assert.deepEqual((await signUp('sampleother@gmail.com')).r, {});
  assert.equal((await one(`select user_id from signup_guard.account_emails where normalized_email = 'jdoe@gmail.com'`)).user_id, first.id);
});

test('Google: the hook sees a temporary id; the final account still holds the email', async () => {
  assert.deepEqual(await hook('sampleowner@gmail.com', { provider: 'google' }), {});
  const real = randomUUID();
  await createUser(real, 'sampleowner@gmail.com');
  assert.deepEqual((await db.query('select user_id from signup_guard.account_emails')).rows, [{ user_id: real }]);
  await db.exec(`update signup_guard.account_emails set claimed_at = now() - interval '1 day'`);
  assert.deepEqual(await hook('s.ampleowner@gmail.com'), EXISTS);
});

test('a sign-up that failed after the check frees the email after a minute', async () => {
  assert.deepEqual(await hook('sam@example.com'), {});
  assert.equal((await hook('sam@example.com')).error.http_code, 429);
  await db.exec(`update signup_guard.account_emails set claimed_at = now() - interval '2 minutes'`);
  assert.deepEqual((await signUp('sam@example.com')).r, {});
});

test('someone who never confirms cannot keep another person out for more than a day', async () => {
  const squatter = randomUUID();
  await createUser(squatter, 'ana+x@example.com', false, '2 hours');
  assert.deepEqual(await hook('ana@example.com'), EXISTS);
  await db.query(`update auth.users set created_at = now() - interval '25 hours' where id = $1`, [squatter]);
  assert.deepEqual((await signUp('ana@example.com')).r, {});
});

test('throwaway emails are refused, subdomains too; lookalikes are not', async () => {
  for (const e of ['a@mailinator.com', 'a@YOPMAIL.com', 'a@x.mailinator.com']) assert.equal((await hook(e)).error.http_code, 403, e);
  assert.deepEqual(await hook('a@my-mailinator.example'), {});
});

test('per-address limits: 5 an hour, 20 a day, only a hash is kept, rows expire', async () => {
  const ip = '203.0.113.9';
  for (let i = 0; i < 5; i++) assert.deepEqual((await signUp(`p${i}@example.com`, { ip })).r, {});
  assert.equal((await hook('p5@example.com', { ip })).error.http_code, 429);
  assert.deepEqual(await hook('p5@example.com', { ip: '203.0.113.10' }), {}, 'another address is fine');
  const { h } = await one(`select string_agg(ip_hash, ' ') as h from signup_guard.ip_signups`);
  assert.match(h, /^[0-9a-f]{64}( [0-9a-f]{64})*$/);

  await db.exec(`update signup_guard.ip_signups set created_at = now() - interval '2 hours'`);
  assert.deepEqual(await hook('p6@example.com', { ip }), {}, 'free again after the hour');
  await db.exec(`insert into signup_guard.ip_signups select ip_hash, now() - interval '3 hours' from signup_guard.ip_signups, generate_series(1, 20)`);
  assert.equal((await hook('p7@example.com', { ip })).error.http_code, 429, 'daily limit');
  await db.exec(`update signup_guard.settings set ip_per_day = null`);
  assert.deepEqual(await hook('p7@example.com', { ip }), {}, 'tunable without code');

  await db.exec(`update signup_guard.ip_signups set created_at = now() - interval '49 hours'`);
  await hook('p8@example.com', { ip });
  assert.equal((await one('select count(*)::int as n from signup_guard.ip_signups')).n, 1, 'old rows are gone');
});

test('IPv6 is counted per /64; a missing address is not counted', async () => {
  for (let i = 0; i < 5; i++) await signUp(`v${i}@example.com`, { ip: `2001:db8:1:2::${i + 1}` });
  assert.equal((await hook('v9@example.com', { ip: '2001:db8:1:2:ffff::1' })).error.http_code, 429);
  assert.deepEqual(await hook('v9@example.com', { ip: '2001:db8:1:3::1' }), {});
  assert.deepEqual(await hook('v10@example.com', { ip: '' }), {});
});

test('accounts without an email pass; the off switch and a broken guard let everyone in', async () => {
  assert.deepEqual(await hook(''), {});
  await db.exec('update signup_guard.settings set guard_on = false');
  assert.deepEqual(await hook('a@mailinator.com'), {});
  await db.exec('update signup_guard.settings set guard_on = true; alter table signup_guard.disposable_domains rename to gone');
  assert.deepEqual(await hook('a@mailinator.com'), {});
});

test('email changes and deletions are followed', async () => {
  const { id } = await signUp('old@example.com');
  await db.query(`update auth.users set email = 'new@example.com' where id = $1`, [id]);
  assert.deepEqual(await hook('new+1@example.com'), EXISTS);
  assert.deepEqual((await signUp('old@example.com')).r, {});
  await db.query('delete from auth.users where id = $1', [id]);
  assert.deepEqual((await signUp('new@example.com')).r, {});
});

test('backfill: existing duplicates stay, are reported, and can be run again', async () => {
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  await setUp(`insert into auth.users (id, email, email_confirmed_at, created_at) values
    ('${a}', 'jdoe@gmail.com', now(), now() - interval '3 days'), ('${b}', 'j.doe+1@gmail.com', now(), now() - interval '2 days'),
    ('${c}', 'solo@example.com', now(), now() - interval '1 day');`);
  assert.equal((await one('select count(*)::int as n from signup_guard.account_emails')).n, 0, 'the migration does not run it');
  for (let run = 0; run < 2; run++) {
    assert.deepEqual((await db.query('select * from signup_guard.backfill_existing_users()')).rows, [{ duplicate_user_id: b, held_by_user_id: a }]);
  }
  assert.equal((await one('select count(*)::int as n from auth.users')).n, 3);
  assert.equal((await one('select count(*)::int as n from public.profiles')).n, 3);
  assert.deepEqual(await hook('jdoe+2@gmail.com'), EXISTS);
});

test('spike signal: quiet, busy, and closed to everyone but the service role', async () => {
  const activity = async () => { await db.exec('set role service_role'); try { return (await one('select public.signup_activity() as a')).a; } finally { await db.exec('reset role'); } };
  const add = (n: number, age: string) => db.query(`insert into auth.users (id, email, created_at) select gen_random_uuid(), gen_random_uuid() || '@example.com', now() - $2::interval from generate_series(1, $1::int)`, [n, age]);
  await add(9, '10 minutes');
  let a = await activity();
  assert.equal(a.hours.length, 48);
  assert.deepEqual([a.last_hour, a.usual_hour, a.spike], [9, 0, false]);
  await add(1, '10 minutes');
  assert.equal((await activity()).spike, true);
  for (let h = 1; h < 48; h++) await add(4, `${h * 60 + 30} minutes`);
  a = await activity();
  assert.deepEqual([a.last_hour, a.usual_hour, a.spike], [10, 4, false], '10 is not more than 3 x 4');
  await add(3, '10 minutes');
  assert.equal((await activity()).spike, true);
  for (const who of [null, randomUUID()]) await assert.rejects(as(db, who, () => db.query('select public.signup_activity()')), /permission denied/);
});

test('the guard is closed to the API roles', async () => {
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal((await one(`select has_schema_privilege($1, 'signup_guard', 'usage') as ok`, [role])).ok, false, role);
    assert.equal((await one(`select has_function_privilege($1, 'signup_guard.before_user_created(jsonb)', 'execute') as ok`, [role])).ok, false, role);
  }
});

test('account limits: off by default; when on, only new rows above the limit are refused', async () => {
  const { id } = await signUp('host@example.com');
  const place = () => one(`insert into public.properties (host_id, title) values ($1, 'P') returning id`, [id]);
  const p = (await place()).id;
  await db.exec('update signup_guard.settings set max_places = 1, max_spaces = 1, max_photos_per_place = 1');
  await place();
  await db.exec('update signup_guard.settings set account_limits_on = true');
  await assert.rejects(place(), /limit of 1 places/);
  const space = () => db.query(`insert into public.spaces (property_id, category, title) values ($1, 'pool', 'Pool')`, [p]);
  await space();
  await assert.rejects(space(), /limit of 1 spaces/);
  const photo = () => db.query(`insert into public.property_photos (property_id, storage_path) values ($1, 'x.jpg')`, [p]);
  await photo();
  await assert.rejects(photo(), /limit of 1 photos/);
  assert.equal((await one('select count(*)::int as n from public.properties')).n, 2, 'what was there stays');
});

// Every table, column, function, trigger, policy, grant and schema, so "no trace" means exactly that.
const snapshot = async () => JSON.stringify((await db.query(`
  select 'rel ' || c.oid::regclass || ' ' || coalesce(c.relacl::text, '') as x from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  union all select 'col ' || attrelid::regclass || '.' || attname from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and not attisdropped
  union all select 'fn ' || p.oid::regprocedure || ' ' || md5(prosrc) || coalesce(proacl::text, '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  union all select 'trg ' || tgrelid::regclass || '.' || tgname from pg_trigger where not tgisinternal
  union all select 'pol ' || polrelid::regclass || '.' || polname from pg_policy
  union all select 'ns ' || nspname || coalesce(nspacl::text, '') from pg_namespace where nspname !~ '^pg_'
  order by 1`)).rows);

test('running it twice changes nothing and keeps the owner\'s settings', async () => {
  await signUp('jdoe@gmail.com');
  await db.exec('update signup_guard.settings set ip_per_day = 7');
  const data = () => one(`select (select to_jsonb(s) from signup_guard.settings s) as s, (select jsonb_agg(a) from signup_guard.account_emails a) as a`);
  const [shape, rows] = [await snapshot(), await data()];
  await db.exec(MIGRATION);
  assert.equal(await snapshot(), shape);
  assert.deepEqual(await data(), rows);
});

test('undo leaves no trace, keeps the accounts, runs twice, and the migration can come back', async () => {
  let before = '';
  ({ db, one } = await freshDb({ pause: { before: FILE.slice(0, 14), run: async (d: any) => { await d.exec(HOSTED); db = d; before = await snapshot(); } } }));
  const after = await snapshot();
  assert.notEqual(after, before);
  await signUp('jdoe@gmail.com');
  await db.exec(UNDO);
  await db.exec(UNDO);
  assert.equal(await snapshot(), before);
  assert.equal((await one('select count(*)::int as n from auth.users')).n, 1);
  await createUser(randomUUID(), 'next@example.com');
  await db.exec(MIGRATION);
  assert.equal(await snapshot(), after);
});

test('the hourly cleanup forgets addresses within 48 hours, and undo stops it', async () => {
  // A small stand-in for pg_cron, which PGlite does not have.
  await db.exec(`create schema cron; create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $f$
      insert into cron.job (jobname, schedule, command) values (n, s, c) on conflict (jobname) do update set command = c returning jobid $f$;
    create function cron.unschedule(id bigint) returns boolean language sql as $f$ delete from cron.job where jobid = id returning true $f$;`);
  const cron = readFileSync(new URL('../supabase/cron/signup_guard.sql', import.meta.url), 'utf8').replace(/^create extension.*$/m, '');
  await db.exec(cron);
  await db.exec(cron);
  const jobs = (await db.query('select command from cron.job')).rows;
  assert.equal(jobs.length, 1);
  await db.exec(`insert into signup_guard.ip_signups values ('old', now() - interval '47 hours 1 minute'), ('new', now() - interval '1 hour')`);
  await db.exec(jobs[0].command);
  assert.deepEqual((await db.query('select ip_hash from signup_guard.ip_signups')).rows, [{ ip_hash: 'new' }]);
  await db.exec(UNDO);
  assert.equal((await one('select count(*)::int as n from cron.job')).n, 0);
});

test('the account-limits section can be cut out', async () => {
  const cut = MIGRATION.replace(/^-- -+ BEGIN OPTIONAL SECTION[\s\S]*?^-- -+ END OPTIONAL SECTION.*$/m, '');
  assert.ok(cut.length < MIGRATION.length && !cut.includes('account_limits_on'));
  await db.exec(UNDO);
  await db.exec(cut);
  assert.deepEqual((await signUp('jdoe@gmail.com')).r, {});
  assert.deepEqual((await signUp('j.doe@gmail.com')).r, EXISTS);
  await db.exec(UNDO);
});
