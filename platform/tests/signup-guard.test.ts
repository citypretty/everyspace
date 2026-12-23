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
  ['j.doe+a+b@googlemail.com', 'jdoe@gmail.com'],
  ['sample.person+home@example.com', 'sample.person@example.com'],
  ['Sample.Person@Example.com', 'sample.person@example.com'],
  ['j.doe@mail.gmail.com', 'j.doe@mail.gmail.com'],
  ['+sample@example.com', '+sample@example.com'],
  ['+tag@gmail.com', '+tag@gmail.com'],
  ['sample@b@example.com', 'sample@b@example.com'],
  ['no-at-sign', null],
  ['@example.com', null],
  ['sample@', null],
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
// Like Supabase Auth: the hook runs alone, then the account and its confirmation email share one transaction.
const signUp = async (email: string, { confirmed = true, mailFails = false, ...opts }: any = {}) => {
  const id = opts.id ?? randomUUID();
  const r = await hook(email, { ...opts, id });
  if (!r.error) {
    await db.exec('begin');
    await createUser(id, email, confirmed);
    await db.exec(mailFails ? 'rollback' : 'commit');
  }
  return { id, r };
};
const confirm = (id: string, at = 'now()') => asAuth(() => db.query(`update auth.users set email_confirmed_at = ${at} where id = $1`, [id]));
const duplicates = async () => (await db.query('select duplicate_user_id as extra, first_user_id as first from signup_guard.duplicate_accounts()')).rows;
const errors = async () => (await db.query('select source, code from signup_guard.errors order by at')).rows;
const activity = async () => {
  await db.exec('set role service_role');
  try { return (await one('select public.signup_activity() as a')).a; } finally { await db.exec('reset role'); }
};
// Runs fn and returns the warnings Postgres wrote to its log meanwhile.
const warnings = async (sql: string, params: any[]) => {
  const seen: string[] = [];
  const res = await asAuth(() => db.query(sql, params, { onNotice: (n: any) => { if (n.severity === 'WARNING') seen.push(n.message); } }));
  return { seen, rows: res.rows };
};
const REFUSED = { error: { http_code: 403, message: 'We could not create an account. If you already have one, sign in or reset your password with the exact email you first used. Otherwise, try another email, or try again in a few hours.' } };

test('email cleaning gives the same answer in SQL and TypeScript', async () => {
  for (const [raw, want] of VECTORS) {
    assert.equal(normalizeEmail(raw), want, `TS ${raw}`);
    assert.equal((await one('select signup_guard.normalize_email($1) as e', [raw])).e, want, `SQL ${raw}`);
  }
});

test('the throwaway list is the same in SQL and TypeScript', async () => {
  const rows = (await db.query('select domain from signup_guard.disposable_domains')).rows.map((r: any) => r.domain);
  assert.deepEqual(rows.sort(), [...DISPOSABLE_DOMAINS].sort());
  assert.ok(isDisposable('sample@x.MAILINATOR.com') && !isDisposable('sample@notmailinator.example') && !isDisposable('samplea@gmail.com'));
});

test('a second account for the same person is refused, by email or by Google', async () => {
  const first = await signUp('jdoe@gmail.com');
  assert.deepEqual(first.r, {});
  assert.deepEqual((await signUp('j.doe+1@gmail.com')).r, REFUSED);
  assert.deepEqual((await signUp('J.Doe@googlemail.com', { provider: 'google' })).r, REFUSED);
  assert.deepEqual((await signUp('sampleother@gmail.com')).r, {});
  assert.equal((await one(`select user_id from signup_guard.account_emails where normalized_email = 'jdoe@gmail.com'`)).user_id, first.id);
});

test('Google: the hook sees a temporary id; the final account still holds the email and is counted', async () => {
  assert.deepEqual(await hook('sampleowner@gmail.com', { provider: 'google' }), {});
  const real = randomUUID();
  await createUser(real, 'sampleowner@gmail.com', false); // Auth creates it, then confirms it
  await confirm(real);
  assert.deepEqual((await db.query('select user_id from signup_guard.account_emails where held_since is not null')).rows, [{ user_id: real }]);
  assert.deepEqual((await db.query('select outcome, match_hash from signup_guard.ip_signups')).rows, [{ outcome: 'created', match_hash: null }]);
  assert.deepEqual(await hook('sample.owner@gmail.com'), REFUSED);
});

test('squatting: an account that never confirmed never keeps the real person out, by email or by Google', async () => {
  for (const tag of ['x', 'y', 'z']) assert.deepEqual((await signUp(`jdoe+${tag}@gmail.com`, { confirmed: false })).r, {});
  assert.deepEqual(await hook('jdoe@gmail.com', { provider: 'google' }), {});
  assert.deepEqual((await signUp('jdoe@gmail.com')).r, {});
  assert.deepEqual(await hook('j.doe@gmail.com'), REFUSED, 'the real person holds it now');
  // The check alone holds nothing either.
  assert.deepEqual(await hook('sample@example.com'), {});
  assert.deepEqual(await hook('sample+1@example.com'), {});
});

test('late confirmation: never blocked, listed as a duplicate, and the first confirmed account stays first', async () => {
  const late = (await signUp('jdoe+x@gmail.com', { confirmed: false })).id;
  const real = (await signUp('jdoe@gmail.com', { confirmed: false })).id;
  await confirm(real, `now() - interval '1 hour'`);
  assert.deepEqual(await duplicates(), []);
  await confirm(late);
  assert.ok((await one('select email_confirmed_at as at from auth.users where id = $1', [late])).at, 'the confirmation went through');
  assert.deepEqual(await duplicates(), [{ extra: late, first: real }]);
  assert.equal((await activity()).duplicate_accounts, 1);
  assert.deepEqual(await hook('j.doe+3@gmail.com'), REFUSED);
  await db.query('delete from auth.users where id = $1', [real]);
  assert.deepEqual(await duplicates(), []);
  assert.deepEqual(await hook('j.doe+3@gmail.com'), REFUSED, 'the other confirmed account still holds it');
});

test('an unconfirmed account with a place holds its email; without the place it does not', async () => {
  const { id } = await signUp('samplehost@example.com', { confirmed: false });
  assert.deepEqual(await hook('samplehost+1@example.com'), {});
  await db.query(`insert into public.properties (host_id, title) values ($1, 'P')`, [id]);
  assert.deepEqual(await hook('samplehost+1@example.com'), REFUSED);
  await db.query('delete from public.properties where host_id = $1', [id]);
  assert.deepEqual(await hook('samplehost+1@example.com'), {});
  await db.query(`insert into public.properties (host_id, title) values ($1, 'P')`, [id]);
  await db.query('delete from auth.users where id = $1', [id]);
  assert.equal((await one('select count(*)::int as n from signup_guard.account_emails')).n, 0, 'deleting the account forgets it');
});

test('throwaway emails are refused, subdomains too; lookalikes are not', async () => {
  for (const e of ['sample@mailinator.com', 'sample@YOPMAIL.com', 'sample@x.mailinator.com']) assert.deepEqual(await hook(e), REFUSED, e);
  assert.deepEqual(await hook('sample@my-mailinator.example'), {});
});

test('every refusal looks the same: known email, throwaway email, too many tries', async () => {
  await signUp('jdoe@gmail.com');
  await db.exec('update signup_guard.settings set ip_per_hour = 1');
  await signUp('sample1@example.com', { ip: '203.0.113.9' });
  const answers = [await hook('j.doe@gmail.com'), await hook('sample@mailinator.com'), await hook('sample2@example.com', { ip: '203.0.113.9' })];
  assert.deepEqual(answers, [REFUSED, REFUSED, REFUSED]);
  // host/index.html turns "too many" into "wait a minute", which would be wrong here.
  assert.doesNotMatch(REFUSED.error.message, /too many|rate limit|already registered/i);
});

test('guessing is slowed: refusals count toward the limit, and a blocked address learns nothing', async () => {
  await signUp('jdoe@gmail.com');
  const ip = '203.0.113.9';
  for (let i = 0; i < 30; i++) assert.deepEqual(await hook(`jdoe+${i}@gmail.com`, { ip }), REFUSED);
  assert.deepEqual(await hook('sampleunknown@example.com', { ip }), REFUSED, 'an email nobody has gets the same answer');
  assert.equal((await one('select count(*)::int as n from signup_guard.ip_signups where outcome = $1', ['refused'])).n, 30, 'tries above the limit are not stored');
  assert.deepEqual(await hook('sampleunknown@example.com'), {}, 'others are not affected');
});

test('per-address limits: 30 an hour, 100 a day, only a hash is kept, rows expire', async () => {
  assert.deepEqual(await one('select ip_per_hour, ip_per_day from signup_guard.settings'), { ip_per_hour: 30, ip_per_day: 100 });
  const ip = '203.0.113.9';
  for (let i = 0; i < 30; i++) assert.deepEqual((await signUp(`sample${i}@example.com`, { ip })).r, {});
  assert.deepEqual(await hook('sample30@example.com', { ip }), REFUSED);
  assert.deepEqual(await hook('sample30@example.com', { ip: '203.0.113.10' }), {}, 'another address is fine');
  const { h } = await one(`select string_agg(ip_hash, ' ') as h from signup_guard.ip_signups`);
  assert.match(h, /^[0-9a-f]{64}( [0-9a-f]{64})*$/);
  assert.doesNotMatch(JSON.stringify((await db.query('select * from signup_guard.ip_signups')).rows), /203\.0|sample/);

  await db.exec(`delete from signup_guard.ip_signups where outcome = 'pending'; update signup_guard.ip_signups set created_at = now() - interval '2 hours'`);
  assert.deepEqual((await signUp('sample31@example.com', { ip })).r, {}, 'free again after the hour');
  await db.exec(`insert into signup_guard.ip_signups (ip_hash, created_at, outcome) select ip_hash, now() - interval '3 hours', 'created' from (select distinct ip_hash from signup_guard.ip_signups) x, generate_series(1, 68)`);
  assert.deepEqual((await signUp('sample32@example.com', { ip })).r, {}, 'number 100');
  assert.deepEqual(await hook('sample33@example.com', { ip }), REFUSED, 'daily limit');
  await db.exec(`update signup_guard.settings set ip_per_day = null`);
  assert.deepEqual(await hook('sample33@example.com', { ip }), {}, 'tunable without code');

  await db.exec(`update signup_guard.ip_signups set created_at = now() - interval '49 hours'`);
  await hook('sample34@example.com', { ip });
  assert.equal((await one('select count(*)::int as n from signup_guard.ip_signups')).n, 1, 'old rows are gone');
});

test('a confirmation email that fails to send costs the visitor nothing', async () => {
  const ip = '203.0.113.9';
  await db.exec('update signup_guard.settings set ip_per_hour = 2');
  const later = () => db.exec(`update signup_guard.ip_signups set created_at = created_at - interval '16 seconds'`);
  for (let i = 0; i < 5; i++) {
    assert.deepEqual((await signUp('sample@example.com', { ip, mailFails: true })).r, {}, `try ${i}`);
    await later();
  }
  assert.deepEqual((await signUp('sample@example.com', { ip })).r, {});
  assert.equal((await one(`select count(*)::int as n from signup_guard.ip_signups where outcome = 'created'`)).n, 1, 'five failures and one account: one counts');
  await later();
  assert.deepEqual((await signUp('sample2@example.com', { ip })).r, {});
  await later();
  assert.deepEqual(await hook('sample3@example.com', { ip }), REFUSED, 'real accounts keep counting');
});

test('a burst cannot slip past: unfinished sign-ups count for 15 seconds, and one address is checked one at a time', async () => {
  const ip = '203.0.113.9';
  await db.exec('update signup_guard.settings set ip_per_hour = 2; begin');
  assert.deepEqual(await hook('sample1@example.com', { ip }), {});
  assert.equal((await one(`select count(*)::int as n from pg_locks where locktype = 'advisory' and granted`)).n, 1, 'the per-address lock is held until the check is saved');
  await db.exec('commit');
  assert.deepEqual(await hook('sample2@example.com', { ip }), {});
  assert.deepEqual(await hook('sample3@example.com', { ip }), REFUSED);
});

test('IPv6 is counted per /64; a missing address is not counted', async () => {
  await db.exec('update signup_guard.settings set ip_per_hour = 5');
  for (let i = 0; i < 5; i++) await signUp(`sample${i}@example.com`, { ip: `2001:db8:1:2::${i + 1}` });
  assert.deepEqual(await hook('sample9@example.com', { ip: '2001:db8:1:2:ffff::1' }), REFUSED);
  assert.deepEqual(await hook('sample9@example.com', { ip: '2001:db8:1:3::1' }), {});
  assert.deepEqual(await hook('sample10@example.com', { ip: '' }), {});
});

test('accounts without an email pass; the off switch lets everyone in', async () => {
  const { id } = await signUp('');
  assert.deepEqual((await db.query('select outcome from signup_guard.ip_signups')).rows, [{ outcome: 'created' }], 'counted by id');
  assert.ok(id);
  await db.exec('update signup_guard.settings set guard_on = false');
  assert.deepEqual(await hook('sample@mailinator.com'), {});
  assert.deepEqual(await errors(), []);
});

test('a broken guard lets people in, warns in the log, and shows in the admin signal', async () => {
  assert.deepEqual([(await activity()).guard_errors, (await activity()).attention], [0, false]);
  await db.exec('alter table signup_guard.disposable_domains rename to gone');
  const { seen, rows } = await warnings(`select signup_guard.before_user_created('{"user":{"email":"sample@mailinator.com"}}') as r`, []);
  assert.deepEqual(rows, [{ r: {} }]);
  assert.deepEqual(seen, ['signup_guard: check skipped (SQLSTATE 42P01)']);
  assert.deepEqual(await errors(), [{ source: 'check', code: '42P01' }]);
  const a = await activity();
  assert.deepEqual([a.guard_errors, a.spike, a.attention], [1, false, true]);
  await db.exec(`update signup_guard.errors set at = now() - interval '25 hours'`);
  assert.equal((await activity()).attention, false);

  await db.exec('delete from signup_guard.settings');
  assert.deepEqual(await hook('sample@example.com'), {}, 'missing settings: let in, but not silently');
  assert.equal((await activity()).guard_errors, 1);
  await db.exec('drop table signup_guard.errors');
  assert.deepEqual(await hook('sample@example.com'), {}, 'even when the error cannot be written down');
});

test('a broken list never stops a sign-up, a confirmation, an email change, a new place or a deletion', async () => {
  await db.exec('alter table signup_guard.account_emails rename to gone');
  const id = randomUUID();
  const steps: [string, any[], string][] = [
    ['insert into auth.users (id, email) values ($1, $2)', [id, 'sample@example.com'], 'account'],
    ['update auth.users set email_confirmed_at = now() where id = $1', [id], 'account'],
    ['update auth.users set email = $2 where id = $1', [id, 'sample2@example.com'], 'account'],
  ];
  for (const [sql, params, what] of steps) assert.deepEqual((await warnings(sql, params)).seen, [`signup_guard: ${what} not recorded (SQLSTATE 42P01)`], sql);
  assert.equal((await one('select email from auth.users where id = $1 and email_confirmed_at is not null', [id])).email, 'sample2@example.com');
  await db.query(`insert into public.properties (host_id, title) values ($1, 'P')`, [id]);
  await db.query('delete from public.properties where host_id = $1', [id]);
  await db.query('delete from auth.users where id = $1', [id]);
  assert.equal((await one('select count(*)::int as n from auth.users')).n, 0);
  assert.deepEqual((await errors()).map((e: any) => e.source), ['account', 'account', 'account', 'place', 'place', 'account']);
  await db.exec('drop table signup_guard.errors');
  await createUser(randomUUID(), 'sample3@example.com');
});

test('email changes and deletions are followed', async () => {
  const { id } = await signUp('sampleold@example.com');
  await db.query(`update auth.users set email = 'samplenew@example.com' where id = $1`, [id]);
  assert.deepEqual(await hook('samplenew+1@example.com'), REFUSED);
  assert.deepEqual((await signUp('sampleold@example.com')).r, {});
  await db.query('delete from auth.users where id = $1', [id]);
  assert.deepEqual((await signUp('samplenew@example.com')).r, {});
});

test('backfill: only confirmed accounts hold an email, duplicates stay and are reported, a rerun corrects', async () => {
  const [a, b, c, old, host] = Array.from({ length: 5 }, () => randomUUID());
  await setUp(`insert into auth.users (id, email, email_confirmed_at, created_at) values
    ('${old}', 'jdoe+old@gmail.com', null, now() - interval '9 days'),
    ('${a}', 'jdoe@gmail.com', now() - interval '3 days', now() - interval '3 days'), ('${b}', 'j.doe+1@gmail.com', now() - interval '2 days', now() - interval '2 days'),
    ('${c}', 'samplesolo+1@example.com', null, now() - interval '1 day'), ('${host}', 'samplehost@example.com', null, now() - interval '1 day');
    insert into public.properties (host_id, title) values ('${host}', 'P');`);
  assert.equal((await one('select count(*)::int as n from signup_guard.account_emails')).n, 0, 'the migration does not run it');
  for (let run = 0; run < 2; run++) {
    assert.deepEqual((await db.query('select * from signup_guard.backfill_existing_users()')).rows, [{ duplicate_user_id: b, first_user_id: a }]);
    await db.exec('update signup_guard.account_emails set held_since = null');
  }
  await db.query('select * from signup_guard.backfill_existing_users()');
  assert.equal((await one('select count(*)::int as n from auth.users')).n, 5);
  assert.equal((await one('select count(*)::int as n from public.profiles')).n, 5);
  assert.deepEqual(await hook('jdoe+2@gmail.com'), REFUSED);
  assert.deepEqual(await hook('samplehost+2@example.com'), REFUSED, 'has a place');
  assert.deepEqual(await hook('samplesolo@example.com'), {}, 'never confirmed');
  await confirm(old);
  assert.deepEqual(await duplicates(), [{ extra: b, first: a }, { extra: old, first: a }]);
});

test('spike signal: quiet, busy, and closed to everyone but the service role', async () => {
  const add = (n: number, age: string) => db.query(`insert into auth.users (id, email, created_at) select gen_random_uuid(), 'sample-' || gen_random_uuid() || '@example.com', now() - $2::interval from generate_series(1, $1::int)`, [n, age]);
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
  const { id } = await signUp('samplehost@example.com');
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
  await createUser(randomUUID(), 'samplenext@example.com');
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
  const jobs = (await db.query('select command from cron.job order by jobid')).rows;
  assert.equal(jobs.length, 2);
  await db.exec(`insert into signup_guard.errors values (now() - interval '31 days', 'check', 'old'), (now(), 'check', 'new')`);
  await db.exec(`insert into signup_guard.ip_signups (ip_hash, created_at) values ('unfinished', now() - interval '2 hours')`);
  await db.exec(`insert into signup_guard.ip_signups (ip_hash, created_at, outcome) select h, t, 'created' from (values ('old', now() - interval '47 hours 1 minute'), ('new', now() - interval '1 hour')) as v(h, t)`);
  await db.exec(jobs[0].command);
  assert.deepEqual((await db.query('select ip_hash from signup_guard.ip_signups')).rows, [{ ip_hash: 'new' }]);
  assert.deepEqual((await errors()).map((e: any) => e.code), ['new']);
  const salt = async () => (await one('select ip_salt from signup_guard.settings')).ip_salt;
  const before = await salt();
  await db.exec(jobs[1].command);
  assert.notEqual(await salt(), before);
  assert.equal((await one('select count(*)::int as n from signup_guard.ip_signups')).n, 0);
  await db.exec(UNDO);
  assert.equal((await one('select count(*)::int as n from cron.job')).n, 0);
});

test('the account-limits section can be cut out', async () => {
  const cut = MIGRATION.replace(/^-- -+ BEGIN OPTIONAL SECTION[\s\S]*?^-- -+ END OPTIONAL SECTION.*$/m, '');
  assert.ok(cut.length < MIGRATION.length && !cut.includes('account_limits_on'));
  await db.exec(UNDO);
  await db.exec(cut);
  assert.deepEqual((await signUp('jdoe@gmail.com')).r, {});
  assert.deepEqual((await signUp('j.doe@gmail.com')).r, REFUSED);
  await db.exec(UNDO);
});
