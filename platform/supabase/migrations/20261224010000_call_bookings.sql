-- "Book a 15-minute call": the booking tables and the server-only functions behind them. NOT applied to the live project.
-- Plain summary: docs/booking-server.md. Undo: supabase/migrations/undo/20261224010000_call_bookings.sql.
--
-- Everything lives in a private schema, `call_booking`, that no API role can enter. The one door is
-- public.call_booking_rpc(op, args), which only the service role (the two Edge Functions) may call; it runs one of the
-- call_booking.op_* functions below. Nothing in `public` or `auth` is changed. Safe to run twice.
--
-- Decided by the database, so two requests at the same moment cannot both win:
--   * one active booking per start time: UNIQUE partial index bookings_one_active_per_start. Starts are always on a quarter
--     hour and a call lasts 15 minutes, so a different start never overlaps;
--   * the status machine: trigger bookings_status_guard;
--   * an accepted booking always has a calendar event and a video link: check constraint bookings_accepted_has_invitation;
--   * limits (codes, tries, holds, moves, open requests, calls a day, emails a day): counted under a lock. The numbers are in
--     booking_settings. Locks are always taken in this order: visitor, day, booking row, email, network address.
create schema if not exists call_booking;
revoke all on schema call_booking from public, anon, authenticated, service_role;

-- One inbox, one key: "+tag" is dropped everywhere, dots too at Gmail. Only for counting; mail goes to the address as typed.
create or replace function call_booking.email_key(p_email text) returns text language sql immutable set search_path = '' as $$
  select case when x.host in ('gmail.com', 'googlemail.com') then replace(x.name, '.', '') || '@gmail.com' else x.name || '@' || x.host end
  from (select coalesce(nullif(split_part(split_part(lower(p_email), '@', 1), '+', 1), ''), split_part(lower(p_email), '@', 1)) as name,
    split_part(lower(p_email), '@', 2) as host) x
$$;

-- ---------------------------------------------------------------- tables
create table if not exists call_booking.booking_settings (
  id boolean primary key default true check (id),                      -- one row only
  slot_minutes int not null default 15 check (slot_minutes = 15),
  days int[] not null default '{1,2,3,4,5}',                           -- 1 = Monday ... 7 = Sunday
  window_working_days int not null default 10 check (window_working_days between 1 and 60),
  min_notice_hours int not null default 12 check (min_notice_hours between 3 and 336),
  max_per_day int not null default 6 check (max_per_day between 1 and 50),
  hours jsonb not null default '[{"start":"12:00","end":"15:00"}]',
  tz text not null default 'America/Los_Angeles',
  days_off date[] not null default '{}',
  paused boolean not null default false,
  email_texts jsonb not null default '{}',                             -- owner's own wording; empty = the safe defaults
  owner_emails text[] not null default '{}',                           -- who hears about a new request (never in the code)
  contact_email text,                                                  -- shown to visitors when booking is paused or down
  max_emails_per_day int not null default 100 check (max_emails_per_day between 0 and 100),
  emails_reserved int not null default 40 check (emails_reserved between 0 and 100), -- of those, never used for codes: 100 - 40 = 60 codes a day
  codes_per_hour int not null default 20 check (codes_per_hour between 1 and 100),   -- all visitors together
  codes_per_hold int not null default 3 check (codes_per_hold between 1 and 10),
  codes_per_email_hour int not null default 3 check (codes_per_email_hour between 1 and 10),
  codes_per_email_day int not null default 5 check (codes_per_email_day between 1 and 20),
  codes_per_ip_hour int not null default 5 check (codes_per_ip_hour between 1 and 50),
  codes_per_ip_day int not null default 10 check (codes_per_ip_day between 1 and 50),
  requests_per_email_day int not null default 5 check (requests_per_email_day between 1 and 20), -- new requests and moves together
  requests_per_ip_day int not null default 6 check (requests_per_ip_day between 1 and 50),
  moves_per_booking int not null default 3 check (moves_per_booking between 0 and 10),
  holds_per_ip int not null default 3 check (holds_per_ip between 1 and 50),         -- at once, for all browsers on one network address
  holds_without_ip int not null default 3 check (holds_without_ip between 1 and 50), -- at once, for everyone whose address is unknown
  mail_cap_day date,                                                   -- the last UTC day on which the email limit was hit
  updated_at timestamptz not null default now(),
  updated_by text
);
insert into call_booking.booking_settings (id) values (true) on conflict (id) do nothing;

create table if not exists call_booking.bookings (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'held'
    check (status in ('held', 'requested', 'accepted', 'done', 'no_show', 'declined', 'expired', 'cancelled')),
  reason text check (reason in ('reschedule_offered', 'declined', 'rebooked', 'moved')),
  start_utc timestamptz not null check (mod(extract(epoch from start_utc), 900) = 0),
  visitor_tz text not null check (length(visitor_tz) <= 64),
  first_name text check (length(first_name) <= 80),
  last_name text check (length(last_name) <= 80),
  email text check (length(email) <= 254 and email !~ '[[:cntrl:][:space:]]'),
  email_key text generated always as (call_booking.email_key(email)) stored,
  role text check (role in ('homeowner', 'property_manager', 'host', 'other')),
  note text check (length(note) <= 500),
  estimate_address text check (length(estimate_address) <= 300),       -- only when the visitor ticked "Share my estimate"
  estimate_summary text check (length(estimate_summary) <= 1000),
  hold_token_hash text,
  hold_expires_at timestamptz,
  holder_hash text,                                                    -- the network it came from (hash of the address), to count holds; emptied when the hold ends
  browser_hash text,                                                   -- who holds it: hash of the browser's own random token, when it sends one
  manage_id uuid not null unique default gen_random_uuid(),            -- the emailed link carries this id and a signature
  created_at timestamptz not null default now(),
  requested_at timestamptz,
  decided_at timestamptz,
  decided_by text,
  action_key text,                                                     -- idempotency key of the last accept / decline
  accept_started_at timestamptz,                                       -- an accept is talking to the calendar right now
  calendar_maybe boolean not null default false,                       -- a failed accept may have left an event behind
  calendar_cancel_pending boolean not null default false,              -- the event must still be removed (job retries)
  event_id text,
  meet_url text,
  private_note text check (length(private_note) <= 2000),
  reminder_sent_at timestamptz,
  moving_for uuid references call_booking.bookings (id) on delete cascade, -- a short hold made while the owner moves a call
  rebooked_from uuid references call_booking.bookings (id) on delete set null,
  rebooked boolean not null default false,                             -- this one was replaced by a newer request
  rebook_count int not null default 0,                                 -- how many moves led here from the first booking
  constraint bookings_requested_has_person check (status in ('held', 'expired', 'cancelled')
    or (email is not null and first_name is not null and role is not null and requested_at is not null)),
  constraint bookings_held_has_expiry check (status <> 'held' or hold_expires_at is not null),
  constraint bookings_accepted_has_invitation check (status not in ('accepted', 'done', 'no_show')
    or (event_id is not null and coalesce(meet_url, '') <> ''))
);
create unique index if not exists bookings_one_active_per_start on call_booking.bookings (start_utc)
  where status in ('held', 'requested', 'accepted');
create index if not exists bookings_email on call_booking.bookings (email_key, requested_at) where email_key is not null;
create index if not exists bookings_holder on call_booking.bookings (holder_hash) where status = 'held';
create index if not exists bookings_browser on call_booking.bookings (browser_hash) where status = 'held';
create index if not exists bookings_status_start on call_booking.bookings (status, start_utc);
create index if not exists bookings_moving_for on call_booking.bookings (moving_for) where moving_for is not null;
create index if not exists bookings_rebooked_from on call_booking.bookings (rebooked_from) where rebooked_from is not null;

create table if not exists call_booking.booking_email_codes (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references call_booking.bookings (id) on delete cascade,
  email text not null,
  email_key text generated always as (call_booking.email_key(email)) stored,
  salt text not null,
  code_hash text not null,                                             -- never the code itself
  tries int not null default 0,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists booking_email_codes_email on call_booking.booking_email_codes (email_key, created_at);
create index if not exists booking_email_codes_booking on call_booking.booking_email_codes (booking_id, created_at);

create table if not exists call_booking.booking_outbox (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid references call_booking.bookings (id) on delete cascade,
  kind text not null,
  channel text not null default 'mail' check (channel in ('mail', 'calendar')), -- 'calendar' = the calendar sent it itself
  to_email text not null,
  subject text not null,
  body text not null,
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'blocked')), -- blocked = daily limit
  attempts int not null default 1,
  day date not null,                                                   -- UTC day it counts against
  dedupe text unique,                                                  -- the same message is never sent twice
  created_at timestamptz not null,
  last_try_at timestamptz,                                             -- still 'queued' long after this = the server stopped while sending
  sent_at timestamptz
);
create index if not exists booking_outbox_day on call_booking.booking_outbox (day) where channel = 'mail';
create index if not exists booking_outbox_booking on call_booking.booking_outbox (booking_id);

-- Our own counts: a number per day, no visitor data at all.
create table if not exists call_booking.booking_events (
  day date not null,
  event text not null check (event in ('button_click', 'time_picked', 'request', 'accepted', 'done')),
  n int not null default 0,
  primary key (day, event)
);

create table if not exists call_booking.booking_rate_limits (
  key text not null,                                                   -- action + salted hash of the network address
  window_start timestamptz not null,
  n int not null default 0,
  primary key (key, window_start)
);

create table if not exists call_booking.booking_admin_log (
  id bigint generated always as identity primary key,
  at timestamptz not null,
  admin_email text not null,
  action text not null,
  booking_id uuid,                                                     -- no foreign key: the log outlives the booking
  outcome text not null
);

-- The answer given to each admin write, so the same idempotency key gets the same answer and nothing happens twice.
create table if not exists call_booking.booking_admin_replies (
  key text primary key,
  fingerprint text not null,                                           -- hash of the request the key was first used for
  started_at timestamptz not null,
  answer jsonb                                                         -- null while the work is going on
);

-- The owner's Google connection (one row, or none). The function encrypts the permission (refresh token) before it gets here; the key is
-- a function secret, so a copy of the database alone opens nothing. Access tokens are never stored.
create table if not exists call_booking.google_connection (
  id boolean primary key default true check (id),
  account_email text not null,
  refresh_token_encrypted bytea not null,                              -- 12 random bytes, then AES-256-GCM
  token_key_id text not null,                                          -- which key opens it (lets the key be replaced)
  scopes text[] not null,
  connected_at timestamptz not null,
  broken_at timestamptz,                                               -- "red": Google refused the permission; only connecting again clears it
  last_checked_at timestamptz,
  last_problem text                                                    -- a short code, never Google's own words
);

-- One row while the owner is on Google's permission page: at most 10 minutes, used once. Only a hash of the value in the address.
create table if not exists call_booking.google_connect_states (
  state_hash text primary key,
  admin_email text not null,
  expires_at timestamptz not null
);

-- The pretend calendar (BOOKING_BACKEND=fake). kind 'busy' is a block of time the owner is not free.
create table if not exists call_booking.fake_calendar_events (
  event_id text primary key,
  kind text not null default 'call' check (kind in ('call', 'busy')),
  start_utc timestamptz not null,
  end_utc timestamptz not null check (end_utc > start_utc),
  title text not null default '',
  description text not null default '',
  attendee text,
  meet_url text,
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled'))
);

do $$
declare t text;
begin
  for t in select c.relname from pg_catalog.pg_class c
    where c.relnamespace = 'call_booking'::regnamespace and c.relkind = 'r' loop
    execute format('alter table call_booking.%I enable row level security', t); -- on, with no policy: nobody
    execute format('revoke all on call_booking.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- status machine
create or replace function call_booking.status_allowed(p_from text, p_to text) returns boolean
language sql immutable set search_path = '' as $$
  select (p_from, p_to) in (
    ('held', 'requested'), ('held', 'expired'), ('held', 'cancelled'),
    ('requested', 'accepted'), ('requested', 'declined'), ('requested', 'expired'), ('requested', 'cancelled'),
    ('accepted', 'done'), ('accepted', 'no_show'), ('accepted', 'cancelled'))
$$;

create or replace function call_booking.guard_status() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    -- A rebooking starts as a request: the visitor proved the email address the first time.
    if new.status = 'held' or (new.status = 'requested' and new.rebooked_from is not null) then return new; end if;
    raise exception 'illegal first status %', new.status using errcode = '23514';
  end if;
  if new.status <> old.status and not call_booking.status_allowed(old.status, new.status) then
    raise exception 'illegal status change % -> %', old.status, new.status using errcode = '23514';
  end if;
  if new.status <> 'held' then new.holder_hash := null; new.browser_hash := null; end if;
  return new;
end $$;
drop trigger if exists bookings_status_guard on call_booking.bookings;
create trigger bookings_status_guard before insert or update of status on call_booking.bookings
  for each row execute function call_booking.guard_status();

-- ---------------------------------------------------------------- helpers
create or replace function call_booking.at(a jsonb) returns timestamptz
language sql stable set search_path = '' as $$ select coalesce((a ->> 'now')::timestamptz, now()) $$;

create or replace function call_booking.err(p_code text) returns jsonb
language sql immutable set search_path = '' as $$ select jsonb_build_object('error', p_code) $$;

create or replace function call_booking.lock_on(p_key text) returns void
language sql volatile set search_path = '' as $$ select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('call_booking:' || p_key, 0)) $$;

create or replace function call_booking.owner_day(p_at timestamptz) returns date
language sql stable set search_path = '' as $$ select (p_at at time zone s.tz)::date from call_booking.booking_settings s $$;

create or replace function call_booking.bump(p_event text, p_at timestamptz) returns void
language sql volatile set search_path = '' as $$
  insert into call_booking.booking_events as e (day, event, n) values (call_booking.owner_day(p_at), p_event, 1)
  on conflict (day, event) do update set n = e.n + 1
$$;

-- Is the owner's day full? Counts what blocks a slot, except p_skip (the booking being replaced).
create or replace function call_booking.day_full(p_start timestamptz, p_now timestamptz, p_skip uuid) returns boolean
language sql stable set search_path = '' as $$
  select count(*) >= (select s.max_per_day from call_booking.booking_settings s)
  from call_booking.bookings b
  where b.id is distinct from p_skip and call_booking.owner_day(b.start_utc) = call_booking.owner_day(p_start)
    and (b.status in ('requested', 'accepted') or (b.status = 'held' and b.hold_expires_at > p_now))
$$;

-- "Open" = waiting for an answer, or accepted and still to come.
create or replace function call_booking.open_requests(p_email_key text, p_now timestamptz, p_skip uuid) returns int
language sql stable set search_path = '' as $$
  select count(*)::int from call_booking.bookings b
  where b.email_key = p_email_key and b.id is distinct from p_skip and b.status in ('requested', 'accepted') and b.start_utc > p_now
$$;

-- Counts per fixed window (an hour, a UTC day): how many so far, and one more.
create or replace function call_booking.used(p_key text, p_now timestamptz, p_seconds int) returns int
language sql stable set search_path = '' as $$
  select coalesce((select r.n from call_booking.booking_rate_limits r
    where r.key = p_key and r.window_start = to_timestamp(floor(extract(epoch from p_now) / p_seconds) * p_seconds)), 0)
$$;
create or replace function call_booking.use_one(p_key text, p_now timestamptz, p_seconds int) returns int
language sql volatile set search_path = '' as $$
  insert into call_booking.booking_rate_limits as r (key, window_start, n)
  values (p_key, to_timestamp(floor(extract(epoch from p_now) / p_seconds) * p_seconds), 1)
  on conflict (key, window_start) do update set n = r.n + 1 returning r.n
$$;

-- May this inbox and this network address start one more request today? A move counts as one. Every request sends an email to the
-- visitor and one to each owner, so this is what keeps one person from using up the emails. The caller has locked the inbox.
create or replace function call_booking.use_request(p_email_key text, p_holder text, p_now timestamptz) returns boolean
language plpgsql volatile set search_path = '' as $$
declare s call_booking.booking_settings; v_key text := 'requests:' || coalesce(p_holder, 'no-address');
begin
  select * into s from call_booking.booking_settings;
  if (select count(*) from call_booking.bookings b where b.email_key = p_email_key and b.requested_at > p_now - interval '24 hours')
      >= s.requests_per_email_day then return false; end if;
  perform call_booking.lock_on('address:' || v_key);
  if call_booking.used(v_key, p_now, 86400) >= s.requests_per_ip_day then return false; end if;
  perform call_booking.use_one(v_key, p_now, 86400);
  return true;
end $$;

create or replace function call_booking.free_stale_hold(p_start timestamptz, p_now timestamptz) returns void
language sql volatile set search_path = '' as $$
  update call_booking.bookings set status = 'expired'
  where status = 'held' and hold_expires_at <= p_now and start_utc = p_start
$$;

-- ---------------------------------------------------------------- visitor operations
create or replace function call_booking.op_rate_hit(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  return jsonb_build_object('ok', call_booking.use_one(a ->> 'key', call_booking.at(a), (a ->> 'window_s')::int) <= (a ->> 'limit')::int);
end $$;

create or replace function call_booking.op_track(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  if coalesce(a ->> 'event', '') not in ('button_click', 'time_picked') then return call_booking.err('VALIDATION'); end if;
  perform call_booking.bump(a ->> 'event', call_booking.at(a));
  return '{}'::jsonb;
end $$;

-- Leaves out what the asker would give up anyway: their own hold (browser) or the call they are moving (manage_id).
create or replace function call_booking.op_taken(a jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('starts', coalesce(jsonb_agg(b.start_utc order by b.start_utc), '[]'::jsonb))
  from call_booking.bookings b
  where b.start_utc >= (a ->> 'from')::timestamptz - interval '1 day' and b.start_utc < (a ->> 'to')::timestamptz + interval '1 day'
    and (b.status in ('requested', 'accepted') or (b.status = 'held' and b.hold_expires_at > call_booking.at(a)))
    and not (b.status = 'held' and coalesce(b.browser_hash = a ->> 'browser', false))
    and b.manage_id is distinct from (a ->> 'manage_id')::uuid
$$;

-- Holds a start time. No "is it free?" check: the unique index decides, whatever arrives at the same moment.
-- One browser holds one time: a new pick frees the one before, in the same step, so a refused pick changes nothing. Only the browser's
-- own token frees a hold: people who share a network address never free each other's, they share a small number of holds instead.
-- Visitors whose address is unknown ('no-address') all share one such number.
create or replace function call_booking.op_hold(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); v_start timestamptz := (a ->> 'start_utc')::timestamptz; b call_booking.bookings;
  v_holder text := coalesce(a ->> 'holder', 'no-address'); v_browser text := a ->> 'browser';
begin
  if (select s.paused from call_booking.booking_settings s) then return call_booking.err('PAUSED'); end if;
  perform call_booking.lock_on('holder:' || v_holder);
  if v_browser is not null then perform call_booking.lock_on('browser:' || v_browser); end if;
  if (select count(*) from call_booking.bookings x where x.status = 'held' and x.holder_hash = v_holder
      and x.hold_expires_at > v_now and (v_browser is null or x.browser_hash is distinct from v_browser))
      >= (select case when v_holder = 'no-address' then s.holds_without_ip else s.holds_per_ip end from call_booking.booking_settings s)
    then return call_booking.err('RATE_LIMITED'); end if;
  perform call_booking.lock_on('day:' || call_booking.owner_day(v_start));
  begin
    update call_booking.bookings x set status = 'cancelled' where x.status = 'held' and x.moving_for is null and x.browser_hash = v_browser;
    perform call_booking.free_stale_hold(v_start, v_now);
    if call_booking.day_full(v_start, v_now, null) then raise unique_violation; end if;
    insert into call_booking.bookings (status, start_utc, visitor_tz, hold_token_hash, hold_expires_at, created_at, holder_hash, browser_hash)
    values ('held', v_start, a ->> 'tz', a ->> 'token_hash', v_now + interval '10 minutes', v_now, v_holder, v_browser) returning * into b;
  exception when unique_violation then return call_booking.err('SLOT_TAKEN');
  end;
  return to_jsonb(b);
end $$;

-- "Change time": gives the time back at once. Says nothing about whether the hold existed.
create or replace function call_booking.op_release(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  update call_booking.bookings set status = 'cancelled'
  where id = (a ->> 'hold_id')::uuid and hold_token_hash = a ->> 'token_hash' and status = 'held' and moving_for is null;
  return '{}'::jsonb;
end $$;

create or replace function call_booking.op_issue_code(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); b call_booking.bookings; s call_booking.booking_settings;
  v_key text := call_booking.email_key(a ->> 'email'); v_ip text := 'codes:' || coalesce(a ->> 'holder', 'no-address'); v_hour int; v_day int;
begin
  select * into s from call_booking.booking_settings;
  select * into b from call_booking.bookings
  where id = (a ->> 'hold_id')::uuid and hold_token_hash = a ->> 'token_hash' and moving_for is null for update;
  if not found or b.status <> 'held' or b.hold_expires_at <= v_now then return call_booking.err('HOLD_EXPIRED'); end if;
  if (select count(*) from call_booking.booking_email_codes c where c.booking_id = b.id) >= s.codes_per_hold then
    return call_booking.err('TOO_MANY_CODES');
  end if;
  perform call_booking.lock_on('email:' || v_key);
  select count(*) filter (where c.created_at > v_now - interval '1 hour'), count(*) into v_hour, v_day
  from call_booking.booking_email_codes c where c.email_key = v_key and c.created_at > v_now - interval '24 hours';
  if v_hour >= s.codes_per_email_hour or v_day >= s.codes_per_email_day then return call_booking.err('TOO_MANY_CODES'); end if;
  perform call_booking.lock_on('address:' || v_ip);
  if call_booking.used(v_ip || ':h', v_now, 3600) >= s.codes_per_ip_hour or call_booking.used(v_ip || ':d', v_now, 86400) >= s.codes_per_ip_day then
    return call_booking.err('RATE_LIMITED');
  end if;
  perform call_booking.use_one(v_ip || ':h', v_now, 3600); perform call_booking.use_one(v_ip || ':d', v_now, 86400);
  update call_booking.bookings set first_name = a ->> 'first_name', last_name = a ->> 'last_name', email = a ->> 'email',
    role = a ->> 'role', note = a ->> 'note', estimate_address = a ->> 'estimate_address', estimate_summary = a ->> 'estimate_summary'
  where id = b.id returning * into b;
  insert into call_booking.booking_email_codes (booking_id, email, salt, code_hash, created_at, expires_at)
  values (b.id, b.email, a ->> 'salt', a ->> 'code_hash', v_now, v_now + interval '10 minutes');
  return to_jsonb(b);
end $$;

-- Uses up one try BEFORE the code is compared, so many guesses at once still get five in total. Only the newest code counts.
create or replace function call_booking.op_code_attempt(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); b call_booking.bookings; c call_booking.booking_email_codes;
begin
  select * into b from call_booking.bookings
  where id = (a ->> 'hold_id')::uuid and hold_token_hash = a ->> 'token_hash' and moving_for is null for update;
  if not found then return call_booking.err('HOLD_EXPIRED'); end if;
  if b.status = 'requested' then return jsonb_build_object('already', to_jsonb(b)); end if; -- a repeated click
  if b.status <> 'held' or b.hold_expires_at <= v_now then return call_booking.err('HOLD_EXPIRED'); end if;
  select * into c from call_booking.booking_email_codes where booking_id = b.id order by created_at desc, id desc limit 1 for update;
  if not found or c.used_at is not null or c.expires_at <= v_now or c.tries >= 5 or c.email <> b.email then
    return call_booking.err('CODE_EXPIRED');
  end if;
  update call_booking.booking_email_codes set tries = tries + 1 where id = c.id returning * into c;
  return jsonb_build_object('code_id', c.id, 'salt', c.salt, 'code_hash', c.code_hash, 'tries_left', 5 - c.tries);
end $$;

-- The address is proven here, so this is also where the "Change or cancel" link begins to exist: any earlier id stops working.
create or replace function call_booking.op_confirm_request(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); b call_booking.bookings;
begin
  select * into b from call_booking.bookings
  where id = (a ->> 'hold_id')::uuid and hold_token_hash = a ->> 'token_hash' for update;
  if not found or b.status <> 'held' or b.hold_expires_at <= v_now then return call_booking.err('HOLD_EXPIRED'); end if;
  if not exists (select 1 from call_booking.booking_email_codes c where c.id = (a ->> 'code_id')::uuid
      and c.booking_id = b.id and c.email = b.email and c.used_at is null) then return call_booking.err('CODE_EXPIRED'); end if;
  perform call_booking.lock_on('email:' || b.email_key);
  if call_booking.open_requests(b.email_key, v_now, b.id) >= 2 then return call_booking.err('TOO_MANY_REQUESTS'); end if;
  if not call_booking.use_request(b.email_key, a ->> 'holder', v_now) then return call_booking.err('DAY_LIMIT'); end if;
  update call_booking.booking_email_codes set used_at = v_now where id = (a ->> 'code_id')::uuid;
  update call_booking.bookings set status = 'requested', requested_at = v_now, manage_id = gen_random_uuid() where id = b.id returning * into b;
  perform call_booking.bump('request', v_now);
  return to_jsonb(b);
end $$;

create or replace function call_booking.op_get(a jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((select to_jsonb(b) || jsonb_build_object('moves_left', greatest(0, (select s.moves_per_booking from call_booking.booking_settings s) - b.rebook_count))
    from call_booking.bookings b where b.moving_for is null and
    (b.id = (a ->> 'booking_id')::uuid or b.manage_id = (a ->> 'manage_id')::uuid)), call_booking.err('NOT_FOUND'))
$$;

-- Cancel by the visitor (manage_id; only before the call starts) or the owner (booking_id). An event that exists, or may exist, is marked for removal.
create or replace function call_booking.op_cancel(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); b call_booking.bookings; v_was text;
begin
  select * into b from call_booking.bookings where moving_for is null
    and (id = (a ->> 'booking_id')::uuid or manage_id = (a ->> 'manage_id')::uuid) for update;
  if not found then return call_booking.err('NOT_FOUND'); end if;
  v_was := b.status;
  if v_was <> 'cancelled' then
    if not call_booking.status_allowed(v_was, 'cancelled') or (a ? 'manage_id' and b.start_utc <= v_now) then return call_booking.err('ILLEGAL'); end if;
    update call_booking.bookings set status = 'cancelled', decided_at = v_now, decided_by = coalesce(a ->> 'by', 'visitor'),
      calendar_cancel_pending = (status = 'accepted' or accept_started_at is not null or calendar_maybe)
    where id = b.id returning * into b;
  end if;
  return to_jsonb(b) || jsonb_build_object('was', v_was);
end $$;

-- Change the time: a new request takes the new time first, and only then does the old one go. All or nothing.
create or replace function call_booking.op_rebook(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); v_start timestamptz := (a ->> 'start_utc')::timestamptz;
  o call_booking.bookings; b call_booking.bookings;
begin
  if (select s.paused from call_booking.booking_settings s) then return call_booking.err('PAUSED'); end if;
  perform call_booking.lock_on('day:' || call_booking.owner_day(v_start));
  select * into o from call_booking.bookings where manage_id = (a ->> 'manage_id')::uuid and moving_for is null for update;
  if not found then return call_booking.err('NOT_FOUND'); end if;
  if o.rebooked or o.requested_at is null or not (o.status in ('requested', 'accepted', 'expired')
      or (o.status = 'declined' and o.reason = 'reschedule_offered')) then return call_booking.err('ILLEGAL'); end if;
  if o.status in ('requested', 'accepted') and o.start_utc <= v_now then return call_booking.err('ILLEGAL'); end if; -- it has started
  if o.rebook_count >= (select s.moves_per_booking from call_booking.booking_settings s) then return call_booking.err('TOO_MANY_MOVES'); end if;
  perform call_booking.lock_on('email:' || o.email_key);
  if call_booking.open_requests(o.email_key, v_now, o.id) >= 2 then return call_booking.err('TOO_MANY_REQUESTS'); end if;
  begin
    perform call_booking.free_stale_hold(v_start, v_now);
    if call_booking.day_full(v_start, v_now, o.id) then raise unique_violation; end if;
    if not call_booking.use_request(o.email_key, a ->> 'holder', v_now) then return call_booking.err('DAY_LIMIT'); end if; -- given back if the time is taken
    insert into call_booking.bookings (status, start_utc, visitor_tz, first_name, last_name, email, role, note,
      estimate_address, estimate_summary, created_at, requested_at, rebooked_from, rebook_count)
    values ('requested', v_start, a ->> 'tz', o.first_name, o.last_name, o.email, o.role, o.note,
      o.estimate_address, o.estimate_summary, v_now, v_now, o.id, o.rebook_count + 1) returning * into b;
  exception when unique_violation then return call_booking.err('SLOT_TAKEN');
  end;
  if o.status in ('requested', 'accepted') then
    update call_booking.bookings set status = 'cancelled', reason = 'rebooked', decided_at = v_now, decided_by = 'visitor',
      calendar_cancel_pending = (status = 'accepted' or accept_started_at is not null or calendar_maybe) where id = o.id returning * into o;
  end if;
  update call_booking.bookings set rebooked = true where id = o.id;
  perform call_booking.bump('request', v_now);
  return jsonb_build_object('booking', to_jsonb(b), 'old', to_jsonb(o));
end $$;

-- ---------------------------------------------------------------- owner operations
create or replace function call_booking.op_admin_log(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  insert into call_booking.booking_admin_log (at, admin_email, action, booking_id, outcome)
  values (call_booking.at(a), a ->> 'admin_email', a ->> 'action', (a ->> 'booking_id')::uuid, a ->> 'outcome');
  return '{}'::jsonb;
end $$;

-- Claims a key. Answers: {} = go ahead; {answer} = done before; an error = still going on, or used for something else.
create or replace function call_booking.op_admin_claim(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); r call_booking.booking_admin_replies;
begin
  insert into call_booking.booking_admin_replies (key, fingerprint, started_at) values (a ->> 'key', a ->> 'fingerprint', v_now)
  on conflict (key) do nothing;
  if found then return '{}'::jsonb; end if;
  select * into r from call_booking.booking_admin_replies where key = a ->> 'key' for update;
  if not found then return call_booking.err('IN_PROGRESS'); end if;
  if r.fingerprint <> a ->> 'fingerprint' then return call_booking.err('KEY_REUSED'); end if;
  if r.answer is not null then return jsonb_build_object('answer', r.answer); end if;
  if r.started_at > v_now - interval '1 minute' then return call_booking.err('IN_PROGRESS'); end if;
  update call_booking.booking_admin_replies set started_at = v_now where key = r.key; -- the first try never came back
  return '{}'::jsonb;
end $$;

-- Keeps the answer; with no answer (the action failed) the key is free for another try.
create or replace function call_booking.op_admin_reply(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  if a ? 'answer' then update call_booking.booking_admin_replies set answer = a -> 'answer' where key = a ->> 'key';
  else delete from call_booking.booking_admin_replies where key = a ->> 'key' and answer is null; end if;
  return '{}'::jsonb;
end $$;

-- The account with this email address, if any. plpgsql on purpose: auth.users is only looked at when this runs.
create or replace function call_booking.account_for(p_email text) returns uuid
language plpgsql stable set search_path = '' as $$
begin
  return (select u.id from auth.users u where lower(u.email) = p_email order by u.id limit 1);
end $$;

create or replace function call_booking.op_list(a jsonb) returns jsonb
language sql stable set search_path = '' as $$
  with picked as (
    select b.* from call_booking.bookings b
    where b.requested_at is not null and b.moving_for is null and case a ->> 'tab'
      when 'new' then b.status = 'requested'
      when 'upcoming' then b.status = 'accepted' and b.start_utc + interval '15 minutes' > call_booking.at(a)
      else b.status not in ('requested', 'accepted') or (b.status = 'accepted' and b.start_utc + interval '15 minutes' <= call_booking.at(a)) end
    order by case when a ->> 'tab' = 'past' then b.start_utc end desc, b.start_utc
    limit 500)
  select jsonb_build_object('bookings', coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('account_id', call_booking.account_for(p.email))
    order by case when a ->> 'tab' = 'past' then p.start_utc end desc, p.start_utc), '[]'::jsonb))
  from picked p
$$;

create or replace function call_booking.op_accept_begin(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); b call_booking.bookings;
begin
  select * into b from call_booking.bookings where id = (a ->> 'booking_id')::uuid and moving_for is null for update;
  if not found then return call_booking.err('NOT_FOUND'); end if;
  if b.status = 'accepted' and b.action_key = a ->> 'key' then return to_jsonb(b) || '{"replay": true}'; end if;
  if b.status <> 'requested' or b.start_utc <= v_now then return call_booking.err('ILLEGAL'); end if;
  if b.accept_started_at > v_now - interval '1 minute' then return call_booking.err('IN_PROGRESS'); end if;
  update call_booking.bookings set accept_started_at = v_now, action_key = a ->> 'key',
    calendar_maybe = calendar_maybe or accept_started_at is not null, -- an accept that never came back may have made an event
    event_id = 'es' || replace(id::text, '-', '')                     -- always the same id, so a retry cannot invite twice
  where id = b.id returning * into b;
  return to_jsonb(b);
end $$;

create or replace function call_booking.op_accept_finish(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); b call_booking.bookings;
begin
  update call_booking.bookings set status = 'accepted', meet_url = a ->> 'meet_url', event_id = a ->> 'event_id',
    decided_at = v_now, decided_by = a ->> 'by', accept_started_at = null, calendar_maybe = false
  where id = (a ->> 'booking_id')::uuid and status = 'requested' and action_key = a ->> 'key' returning * into b;
  if not found then return call_booking.err('ILLEGAL'); end if;
  perform call_booking.bump('accepted', v_now);
  return to_jsonb(b);
end $$;

create or replace function call_booking.op_accept_fail(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  update call_booking.bookings set accept_started_at = null, calendar_maybe = calendar_maybe or (a ->> 'maybe')::boolean
  where id = (a ->> 'booking_id')::uuid and status = 'requested' and action_key = a ->> 'key';
  return '{}'::jsonb;
end $$;

create or replace function call_booking.op_decline(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); b call_booking.bookings;
begin
  select * into b from call_booking.bookings where id = (a ->> 'booking_id')::uuid and moving_for is null for update;
  if not found then return call_booking.err('NOT_FOUND'); end if;
  if b.status = 'declined' and b.action_key = a ->> 'key' and b.reason = a ->> 'reason' then return to_jsonb(b); end if;
  if b.status <> 'requested' then return call_booking.err('ILLEGAL'); end if;
  if b.accept_started_at > v_now - interval '1 minute' then return call_booking.err('IN_PROGRESS'); end if;
  update call_booking.bookings set status = 'declined', reason = a ->> 'reason', action_key = a ->> 'key', decided_at = v_now,
    decided_by = a ->> 'by', calendar_cancel_pending = calendar_maybe or accept_started_at is not null
  where id = b.id returning * into b;
  return to_jsonb(b);
end $$;

-- Moving a call: a short hold takes the new time, the calendar is updated, then the call takes the hold's place. If the
-- calendar says no, the hold is dropped and the call keeps its old time.
create or replace function call_booking.op_move_begin(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); v_start timestamptz := (a ->> 'start_utc')::timestamptz; b call_booking.bookings; v_hold uuid;
begin
  select * into b from call_booking.bookings where id = (a ->> 'booking_id')::uuid and moving_for is null for update;
  if not found then return call_booking.err('NOT_FOUND'); end if;
  if b.status not in ('requested', 'accepted') then return call_booking.err('ILLEGAL'); end if;
  if b.accept_started_at > v_now - interval '1 minute' then return call_booking.err('IN_PROGRESS'); end if;
  begin
    perform call_booking.free_stale_hold(v_start, v_now);
    insert into call_booking.bookings (status, start_utc, visitor_tz, hold_expires_at, created_at, moving_for)
    values ('held', v_start, b.visitor_tz, v_now + interval '2 minutes', v_now, b.id) returning id into v_hold;
  exception when unique_violation then return call_booking.err('SLOT_TAKEN');
  end;
  return to_jsonb(b) || jsonb_build_object('move_id', v_hold);
end $$;

create or replace function call_booking.op_move_finish(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare h call_booking.bookings; b call_booking.bookings;
begin
  select * into b from call_booking.bookings where id = (a ->> 'booking_id')::uuid for update;
  select * into h from call_booking.bookings where id = (a ->> 'move_id')::uuid and moving_for = b.id for update;
  if h.id is null or b.status not in ('requested', 'accepted') then return call_booking.err('ILLEGAL'); end if;
  if h.status <> 'held' then return call_booking.err('SLOT_TAKEN'); end if;
  delete from call_booking.bookings where id = h.id;
  update call_booking.bookings set start_utc = h.start_utc where id = b.id returning * into b;
  return to_jsonb(b);
end $$;

create or replace function call_booking.op_move_abort(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  delete from call_booking.bookings where id = (a ->> 'move_id')::uuid and moving_for is not null;
  return '{}'::jsonb;
end $$;

create or replace function call_booking.op_mark(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); b call_booking.bookings;
begin
  if coalesce(a ->> 'outcome', '') not in ('done', 'no_show') then return call_booking.err('VALIDATION'); end if;
  select * into b from call_booking.bookings where id = (a ->> 'booking_id')::uuid and moving_for is null for update;
  if not found then return call_booking.err('NOT_FOUND'); end if;
  if b.status = a ->> 'outcome' and b.action_key = a ->> 'key' then return to_jsonb(b); end if;
  if b.status <> 'accepted' or b.start_utc > v_now then return call_booking.err('ILLEGAL'); end if;
  update call_booking.bookings set status = a ->> 'outcome', action_key = a ->> 'key', private_note = coalesce(a ->> 'private_note', private_note),
    decided_at = v_now, decided_by = a ->> 'by' where id = b.id returning * into b;
  if b.status = 'done' then perform call_booking.bump('done', v_now); end if;
  return to_jsonb(b);
end $$;

-- mails_not_sent is the flag for the owner: emails of the last 7 days that no job will try again (3 failures, or too old).
create or replace function call_booking.op_settings_get(a jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select to_jsonb(s) || jsonb_build_object('mail_cap_reached', coalesce(s.mail_cap_day = (call_booking.at(a) at time zone 'utc')::date, false),
    'mails_not_sent', (select count(*) from call_booking.booking_outbox o where o.status <> 'sent' and o.channel = 'mail' and o.kind <> 'code'
      and o.created_at > call_booking.at(a) - interval '7 days' and (o.created_at <= call_booking.at(a) - interval '26 hours'
        or (o.attempts >= 3 and (o.status = 'failed' or o.last_try_at <= call_booking.at(a) - interval '10 minutes')))))
  from call_booking.booking_settings s
$$;

-- p: only the fields to change, already checked by the function that calls this.
create or replace function call_booking.op_settings_set(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare p jsonb := a -> 'patch';
begin
  update call_booking.booking_settings s set
    days = case when p ? 'days' then array(select x::int from jsonb_array_elements_text(p -> 'days') x) else s.days end,
    window_working_days = coalesce((p ->> 'window_working_days')::int, s.window_working_days),
    min_notice_hours = coalesce((p ->> 'min_notice_hours')::int, s.min_notice_hours),
    max_per_day = coalesce((p ->> 'max_per_day')::int, s.max_per_day),
    hours = coalesce(p -> 'hours', s.hours),
    tz = coalesce(p ->> 'tz', s.tz),
    days_off = case when p ? 'days_off' then array(select x::date from jsonb_array_elements_text(p -> 'days_off') x) else s.days_off end,
    paused = coalesce((p ->> 'paused')::boolean, s.paused),
    email_texts = coalesce(p -> 'email_texts', s.email_texts),
    owner_emails = case when p ? 'owner_emails' then array(select x from jsonb_array_elements_text(p -> 'owner_emails') x) else s.owner_emails end,
    contact_email = case when p ? 'contact_email' then p ->> 'contact_email' else s.contact_email end,
    updated_at = call_booking.at(a), updated_by = a ->> 'by';
  return call_booking.op_settings_get(a);
end $$;

create or replace function call_booking.op_counts(a jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('days', coalesce(jsonb_agg(d.j order by d.day desc), '[]'::jsonb)) from (
    select e.day, jsonb_build_object('date', e.day,
      'button_clicks', coalesce(sum(e.n) filter (where e.event = 'button_click'), 0),
      'times_picked', coalesce(sum(e.n) filter (where e.event = 'time_picked'), 0),
      'requests', coalesce(sum(e.n) filter (where e.event = 'request'), 0),
      'accepted', coalesce(sum(e.n) filter (where e.event = 'accepted'), 0),
      'done', coalesce(sum(e.n) filter (where e.event = 'done'), 0)) as j
    from call_booking.booking_events e where e.day > call_booking.owner_day(call_booking.at(a)) - 90 group by e.day) d
$$;

-- ---------------------------------------------------------------- emails
-- Writes the message down BEFORE it is sent. Refuses a second copy, and refuses past the daily limit (and raises the flag). Codes go
-- to addresses nobody has proven, so they have their own smaller limits: the last emails_reserved emails of a day are never codes.
create or replace function call_booking.op_mail_reserve(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); v_day date := (v_now at time zone 'utc')::date; v_full boolean; v_id uuid; v_was text;
  s call_booking.booking_settings; v_code boolean := a ->> 'kind' = 'code'; v_all int; v_codes int; v_codes_hour int;
begin
  perform call_booking.lock_on('mail');
  select o.status into v_was from call_booking.booking_outbox o where o.dedupe = a ->> 'dedupe';
  if found then return jsonb_build_object('duplicate', true, 'sent', v_was = 'sent'); end if;
  select * into s from call_booking.booking_settings;
  select count(*) filter (where o.day = v_day), count(*) filter (where o.day = v_day and o.kind = 'code'),
    count(*) filter (where o.kind = 'code' and o.created_at > v_now - interval '1 hour') into v_all, v_codes, v_codes_hour
  from call_booking.booking_outbox o where o.day >= v_day - 1 and o.channel = 'mail' and o.status <> 'blocked';
  v_full := v_all >= s.max_emails_per_day or (v_code and v_codes >= s.max_emails_per_day - s.emails_reserved);
  if v_full then update call_booking.booking_settings set mail_cap_day = v_day; end if;
  v_full := v_full or (v_code and v_codes_hour >= s.codes_per_hour);
  insert into call_booking.booking_outbox (booking_id, kind, to_email, subject, body, status, day, dedupe, created_at, last_try_at)
  values ((a ->> 'booking_id')::uuid, a ->> 'kind', a ->> 'to', a ->> 'subject', a ->> 'body',
    case when v_full then 'blocked' else 'queued' end, v_day, a ->> 'dedupe', v_now, v_now) returning id into v_id;
  return jsonb_build_object('id', v_id, 'blocked', v_full);
end $$;

create or replace function call_booking.op_mail_done(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  update call_booking.booking_outbox set status = case when (a ->> 'ok')::boolean then 'sent' else 'failed' end,
    sent_at = case when (a ->> 'ok')::boolean then call_booking.at(a) end
  where id = (a ->> 'id')::uuid and status <> 'sent'; -- a late "it failed" never causes a second copy
  return '{}'::jsonb;
end $$;

-- Hands out messages for another go (never a code: it is too old by then). At most 3 goes, within a day: 5 minutes after the first
-- failure, 30 after the second. Blocked ones go as soon as the day has room. One still 'queued' after 10 minutes is one whose
-- server stopped while sending; it may have left, so in rare cases somebody gets it twice, which is better than never.
create or replace function call_booking.op_mail_retry(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); v_day date := (v_now at time zone 'utc')::date; v_room int; r jsonb;
begin
  perform call_booking.lock_on('mail');
  select (select s.max_emails_per_day from call_booking.booking_settings s) - count(*) into v_room
  from call_booking.booking_outbox o where o.day = v_day and o.channel = 'mail' and o.status <> 'blocked';
  with again as (
    update call_booking.booking_outbox o set status = 'queued', attempts = o.attempts + (o.status <> 'blocked')::int, day = v_day, last_try_at = v_now
    where o.id in (select x.id from call_booking.booking_outbox x where x.status <> 'sent' and x.channel = 'mail'
      and (x.status = 'blocked' or x.last_try_at <= v_now - case when x.attempts > 1 then interval '30 minutes'
        when x.status = 'queued' then interval '10 minutes' else interval '5 minutes' end)
      and x.kind <> 'code' and x.attempts < 3 and x.created_at > v_now - interval '26 hours' order by x.created_at limit greatest(v_room, 0))
    returning o.id, o.to_email, o.subject, o.body)
  select coalesce(jsonb_agg(to_jsonb(again)), '[]'::jsonb) into r from again;
  return jsonb_build_object('mails', r);
end $$;

-- ---------------------------------------------------------------- scheduled work
create or replace function call_booking.op_expire_holds(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare n int;
begin
  update call_booking.bookings set status = 'expired' where status = 'held' and hold_expires_at <= call_booking.at(a);
  get diagnostics n = row_count;
  return jsonb_build_object('n', n);
end $$;

create or replace function call_booking.op_expire_requests(a jsonb) returns jsonb
language sql volatile set search_path = '' as $$
  with gone as (update call_booking.bookings b set status = 'expired', decided_at = call_booking.at(a), decided_by = 'system',
      calendar_cancel_pending = (b.calendar_maybe or b.accept_started_at is not null)
    where b.status = 'requested' and b.start_utc <= call_booking.at(a) + interval '2 hours'
      and coalesce(b.accept_started_at, '-infinity') <= call_booking.at(a) - interval '1 minute' returning b.*)
  select jsonb_build_object('bookings', coalesce(jsonb_agg(to_jsonb(gone)), '[]'::jsonb)) from gone
$$;

create or replace function call_booking.op_due_reminders(a jsonb) returns jsonb
language sql volatile set search_path = '' as $$
  with due as (update call_booking.bookings b set reminder_sent_at = call_booking.at(a)
    where b.status = 'requested' and b.reminder_sent_at is null and b.requested_at <= call_booking.at(a) - interval '12 hours' returning b.*)
  select jsonb_build_object('bookings', coalesce(jsonb_agg(to_jsonb(due)), '[]'::jsonb)) from due
$$;

create or replace function call_booking.op_calendar_cancel_list(a jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('bookings', coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb))
  from call_booking.bookings b where b.calendar_cancel_pending and b.event_id is not null
$$;

create or replace function call_booking.op_calendar_cancelled(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  update call_booking.bookings set calendar_cancel_pending = false where id = (a ->> 'booking_id')::uuid;
  return '{}'::jsonb;
end $$;

-- An invitation was created for a call that had just been cancelled: mark it for removal (again).
create or replace function call_booking.op_calendar_orphan(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare b call_booking.bookings;
begin
  update call_booking.bookings set calendar_cancel_pending = true
  where id = (a ->> 'booking_id')::uuid and status in ('cancelled', 'declined', 'expired') returning * into b;
  return coalesce(to_jsonb(b), '{}'::jsonb);
end $$;

-- Bookings go 12 months after the call (their emails go with them). A pick that was never confirmed goes after 2 days
-- (its codes are still counted during the first).
create or replace function call_booking.op_purge(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); n int;
begin
  delete from call_booking.bookings b where b.start_utc < v_now - interval '12 months'
    or (b.requested_at is null and b.status <> 'held' and b.created_at < v_now - interval '2 days');
  get diagnostics n = row_count;
  delete from call_booking.booking_email_codes where created_at < v_now - interval '2 days';
  delete from call_booking.booking_rate_limits where window_start < v_now - interval '2 days';
  delete from call_booking.booking_admin_replies where started_at < v_now - interval '30 days';
  delete from call_booking.booking_admin_log where at < v_now - interval '12 months';
  delete from call_booking.fake_calendar_events where end_utc < v_now - interval '12 months';
  return jsonb_build_object('n', n);
end $$;

-- ---------------------------------------------------------------- the owner's Google connection
create or replace function call_booking.op_google_get(a jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((select to_jsonb(g) - 'id' - 'refresh_token_encrypted' || jsonb_build_object('token_hex', encode(g.refresh_token_encrypted, 'hex'))
    from call_booking.google_connection g), '{}'::jsonb)
$$;

create or replace function call_booking.op_google_save(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  insert into call_booking.google_connection as g (account_email, refresh_token_encrypted, token_key_id, scopes, connected_at)
  values (a ->> 'account_email', decode(a ->> 'token_hex', 'hex'), a ->> 'token_key_id',
    array(select jsonb_array_elements_text(a -> 'scopes')), call_booking.at(a))
  on conflict (id) do update set account_email = excluded.account_email, refresh_token_encrypted = excluded.refresh_token_encrypted,
    token_key_id = excluded.token_key_id, scopes = excluded.scopes, connected_at = excluded.connected_at,
    broken_at = null, last_checked_at = null, last_problem = null;
  return '{}'::jsonb;
end $$;

-- Marks the connection red. "first" is true once, so one alert is written. connected_at: a late answer about an older permission
-- must not break a new one.
create or replace function call_booking.op_google_broken(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  update call_booking.google_connection set broken_at = call_booking.at(a), last_problem = a ->> 'problem'
  where broken_at is null and connected_at = (a ->> 'connected_at')::timestamptz;
  return jsonb_build_object('first', found);
end $$;

create or replace function call_booking.op_google_checked(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  update call_booking.google_connection set last_checked_at = call_booking.at(a), last_problem = a ->> 'problem';
  return '{}'::jsonb;
end $$;

create or replace function call_booking.op_google_forget(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  delete from call_booking.google_connection;
  delete from call_booking.google_connect_states;
  return '{}'::jsonb;
end $$;

create or replace function call_booking.op_google_state_new(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  delete from call_booking.google_connect_states where expires_at <= call_booking.at(a);
  insert into call_booking.google_connect_states (state_hash, admin_email, expires_at)
  values (a ->> 'state_hash', a ->> 'admin_email', call_booking.at(a) + interval '10 minutes');
  return '{}'::jsonb;
end $$;

-- Uses the row up, whatever happens next.
create or replace function call_booking.op_google_state_use(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v call_booking.google_connect_states;
begin
  delete from call_booking.google_connect_states where state_hash = a ->> 'state_hash' returning * into v;
  if v.state_hash is null or v.expires_at <= call_booking.at(a) then return call_booking.err('NOT_FOUND'); end if;
  return jsonb_build_object('admin_email', v.admin_email);
end $$;

-- ---------------------------------------------------------------- the pretend calendar
create or replace function call_booking.op_fake_free_busy(a jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('busy', coalesce(jsonb_agg(jsonb_build_object('start', e.start_utc, 'end', e.end_utc) order by e.start_utc), '[]'::jsonb))
  from call_booking.fake_calendar_events e
  where e.status = 'confirmed' and e.end_utc > (a ->> 'from')::timestamptz and e.start_utc < (a ->> 'to')::timestamptz
$$;

-- Create, move or cancel an event. Each real change also records the message the calendar itself would send.
create or replace function call_booking.op_fake_event(a jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_now timestamptz := call_booking.at(a); v_kind text := a ->> 'do'; e call_booking.fake_calendar_events; v_changed boolean;
begin
  if v_kind = 'create' then
    insert into call_booking.fake_calendar_events (event_id, start_utc, end_utc, title, description, attendee, meet_url)
    values (a ->> 'event_id', (a ->> 'start_utc')::timestamptz, (a ->> 'end_utc')::timestamptz, a ->> 'title', a ->> 'description',
      a ->> 'attendee', 'https://meet.example.test/' || (a ->> 'event_id'))
    on conflict (event_id) do update set start_utc = excluded.start_utc, end_utc = excluded.end_utc
      where call_booking.fake_calendar_events.start_utc <> excluded.start_utc;
  elsif v_kind = 'update' then
    update call_booking.fake_calendar_events set start_utc = (a ->> 'start_utc')::timestamptz, end_utc = (a ->> 'end_utc')::timestamptz
    where event_id = a ->> 'event_id' and status = 'confirmed';
  else
    update call_booking.fake_calendar_events set status = 'cancelled' where event_id = a ->> 'event_id' and status = 'confirmed';
  end if;
  v_changed := found;
  select * into e from call_booking.fake_calendar_events where event_id = a ->> 'event_id';
  if v_changed then
    insert into call_booking.booking_outbox (booking_id, kind, channel, to_email, subject, body, status, day, created_at, sent_at)
    select b.id, 'calendar_' || v_kind, 'calendar', e.attendee, e.title, e.description, 'sent', (v_now at time zone 'utc')::date, v_now, v_now
    from (select 1) one left join call_booking.bookings b on b.event_id = e.event_id;
  end if;
  return jsonb_build_object('found', e.event_id is not null, 'event_id', e.event_id, 'meet_url', e.meet_url);
end $$;

-- ---------------------------------------------------------------- the one door
create or replace function public.call_booking_rpc(p_op text, p_args jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r jsonb;
begin
  if coalesce(current_setting('role', true), '') in ('authenticated', 'anon') then
    raise exception 'permission denied: service role only' using errcode = '42501';
  end if;
  if not exists (select 1 from pg_catalog.pg_proc p where p.pronamespace = 'call_booking'::regnamespace
      and p.proname = 'op_' || p_op) then
    raise exception 'unknown booking operation' using errcode = '22023';
  end if;
  execute format('select call_booking.%I($1)', 'op_' || p_op) using p_args into r;
  return r;
end $$;

revoke execute on all functions in schema call_booking from public, anon, authenticated, service_role;
revoke execute on function public.call_booking_rpc(text, jsonb) from public, anon, authenticated;
grant execute on function public.call_booking_rpc(text, jsonb) to service_role;
