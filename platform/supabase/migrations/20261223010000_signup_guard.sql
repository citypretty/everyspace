-- Sign-up guard: one account per real person, no throwaway emails, gentle limits per internet address, a spike signal.
-- NOT applied to the live project. See docs/signup-guard.md. Undo: undo/20261223010000_signup_guard.sql.
--
-- Applying this file refuses nobody. It only starts remembering the cleaned email of each NEW account. Sign-ups are
-- checked once the owner picks signup_guard.before_user_created in the dashboard (Authentication > Hooks).
-- Additive and safe to run twice: settings the owner changed are kept.
--
-- Everything lives in the schema signup_guard, which the API does not expose. One function is in public, for the
-- admin page: signup_activity(), service role only.

-- Creating a trigger on auth.users makes sign-ins wait for a moment. Give up after 3 seconds rather than hold them up.
set lock_timeout = '3s';

create schema if not exists signup_guard;
revoke all on schema signup_guard from public;

-- ---------------------------------------------------------------- settings
-- One row. Change a number with: update signup_guard.settings set ip_per_day = 60;  (null = no limit)
create table if not exists signup_guard.settings (
  id boolean primary key default true check (id),
  guard_on boolean not null default true,          -- false: the hook lets everyone through
  ip_per_hour int default 30 check (ip_per_hour > 0),
  ip_per_day int default 100 check (ip_per_day > 0),
  spike_min int not null default 10,               -- a spike needs at least this many sign-ups in the last hour...
  spike_factor numeric not null default 3,         -- ...and more than this many times the usual hour
  ip_salt text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
insert into signup_guard.settings default values on conflict (id) do nothing;

-- ---------------------------------------------------------------- when the guard itself breaks
-- Time, place and error code only: no email, no address. Shown as guard_errors in signup_activity().
create table if not exists signup_guard.errors (
  at timestamptz not null default now(),
  source text not null,
  code text not null
);
create index if not exists errors_time on signup_guard.errors (at);

-- ---------------------------------------------------------------- email cleaning
-- Same rules as functions/_shared/email-normalize.ts; both are tested with the same examples.
create or replace function signup_guard.normalize_email(p_email text) returns text
language sql immutable parallel safe set search_path = '' as $$
  with c as (select lower(btrim(p_email, E' \t\r\n')) as e),
  p as (select substring(e from '^(.+)@[^@]+$') as whole, substring(e from '^.+@([^@]+)$') as domain from c),
  l as (select whole, domain, split_part(whole, '+', 1) as local from p)
  select case
    when whole is null then null
    when domain in ('gmail.com', 'googlemail.com') then coalesce(nullif(replace(local, '.', ''), ''), whole) || '@gmail.com'
    else coalesce(nullif(local, ''), whole) || '@' || domain
  end from l
$$;

-- ---------------------------------------------------------------- who holds which cleaned email
-- One row per account. held_since is set once the account is real: its email is confirmed, or it has a place (a booking
-- always belongs to a place). While it is null the account holds nothing, so signing up with someone else's address and
-- never confirming cannot keep that person out. Not UNIQUE on purpose: a late confirmation is never blocked, because
-- that would lock a person out; the extra account is listed by duplicate_accounts() instead.
create table if not exists signup_guard.account_emails (
  user_id uuid primary key,
  normalized_email text not null,
  held_since timestamptz
);
create index if not exists account_emails_email on signup_guard.account_emails (normalized_email);

-- Sign-up attempts per internet address. Only salted hashes are kept, for 48 hours.
--   pending  the guard said yes, the account does not exist yet. Counts for 15 seconds only (so a burst cannot slip
--            past), then no more: a confirmation email that failed to send costs the visitor nothing.
--   created  the account exists. Written in the same transaction as the account, so it disappears if that fails.
--   refused  the guard said no. Counts, so guessing which emails have an account slows down.
create table if not exists signup_guard.ip_signups (
  id bigint generated always as identity primary key,
  ip_hash text not null,
  created_at timestamptz not null default now(),
  outcome text not null default 'pending' check (outcome in ('pending', 'created', 'refused')),
  match_hash text -- finds the attempt again when its account is created; emptied then
);
create index if not exists ip_signups_hash_time on signup_guard.ip_signups (ip_hash, created_at);
create index if not exists ip_signups_time on signup_guard.ip_signups (created_at);
create index if not exists ip_signups_match on signup_guard.ip_signups (match_hash) where outcome = 'pending';

create table if not exists signup_guard.disposable_domains (domain text primary key check (domain = lower(domain)));

-- IPv6 is counted per /64, because one home gets a whole /64. Null when the text is not an address.
create or replace function signup_guard.hash_ip(p_ip text, p_salt text) returns text
language plpgsql immutable set search_path = '' as $$
declare v_ip inet;
begin
  v_ip := p_ip::inet;
  if family(v_ip) = 6 then v_ip := network(set_masklen(v_ip, 64)); end if;
  return encode(sha256(convert_to(p_salt || host(v_ip), 'UTF8')), 'hex');
exception when others then
  return null;
end $$;

-- By email, because a Google sign-up reaches the hook with a temporary id; by id when there is no email.
create or replace function signup_guard.hash_match(p_email text, p_id text, p_salt text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(p_salt || coalesce(nullif(lower(p_email), ''), p_id), 'UTF8')), 'hex')
$$;

-- ---------------------------------------------------------------- the hook
-- One answer for every refusal (known email, throwaway email, too many tries), so the words and the code never say
-- which one it was. A hook can only allow or refuse, so it cannot copy the "check your inbox" answer Supabase gives for
-- an exact repeat; see "Good to know" in the doc for what still leaks.
create or replace function signup_guard.refuse() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message',
    'We could not create an account. If you already have one, sign in or reset your password with the exact email you first used. Otherwise, try another email, or try again in a few hours.'))
$$;

-- Supabase Auth calls this as supabase_auth_admin just before it creates a user: email, Google and invited accounts.
-- {} lets the sign-up through; {"error": {...}} refuses it and shows the message. Runs with the caller's own rights
-- (not SECURITY DEFINER), as Supabase advises. FAIL-OPEN: if the guard itself breaks, the sign-up goes through, with a
-- warning in the database log and a row in signup_guard.errors. A broken guard must not lock out real people.
--
-- The per-address limit is BEST EFFORT. Auth takes metadata.ip_address from the first entry of X-Forwarded-For, which a
-- client may be able to forge. Never the only protection: see "Can the internet address be trusted?" in the doc.
create or replace function signup_guard.before_user_created(event jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  s signup_guard.settings;
  v_user uuid;
  v_email text;
  v_domain text;
  v_ip text;
  v_hour int;
  v_day int;
begin
  select * into strict s from signup_guard.settings; -- a missing row is a broken guard, and is recorded as one
  if not s.guard_on then return '{}'::jsonb; end if;
  v_user := (event #>> '{user,id}')::uuid;
  v_email := signup_guard.normalize_email(event #>> '{user,email}');
  v_domain := split_part(v_email, '@', 2);

  delete from signup_guard.ip_signups
    where created_at < now() - interval '48 hours' or (outcome = 'pending' and created_at < now() - interval '1 hour');
  v_ip := signup_guard.hash_ip(event #>> '{metadata,ip_address}', s.ip_salt);
  if v_ip is not null then
    perform pg_advisory_xact_lock(hashtextextended('signup_guard:' || v_ip, 0)); -- two at once cannot both take the last place
    select count(*) filter (where created_at > now() - interval '1 hour'), count(*) into v_hour, v_day
      from signup_guard.ip_signups
      where ip_hash = v_ip and created_at > now() - interval '24 hours'
        and (outcome <> 'pending' or created_at > now() - interval '15 seconds');
    -- Before the email checks, so a blocked address learns nothing. Not counted again, so trying does not extend the wait.
    if v_hour >= s.ip_per_hour or v_day >= s.ip_per_day then return signup_guard.refuse(); end if;
  end if;

  if exists (select 1 from signup_guard.disposable_domains d
             where v_domain = d.domain or right(v_domain, length(d.domain) + 1) = '.' || d.domain)
     or exists (select 1 from signup_guard.account_emails a
                where a.normalized_email = v_email and a.held_since is not null and a.user_id is distinct from v_user) then
    if v_ip is not null then insert into signup_guard.ip_signups (ip_hash, outcome) values (v_ip, 'refused'); end if;
    return signup_guard.refuse();
  end if;

  if v_ip is not null then
    insert into signup_guard.ip_signups (ip_hash, match_hash)
      values (v_ip, signup_guard.hash_match(event #>> '{user,email}', v_user::text, s.ip_salt));
  end if;
  return '{}'::jsonb;
exception when others then
  raise warning 'signup_guard: check skipped (SQLSTATE %)', sqlstate;
  begin
    insert into signup_guard.errors (source, code) values ('check', sqlstate);
  exception when others then null;
  end;
  return '{}'::jsonb;
end $$;

-- ---------------------------------------------------------------- keep the list true
-- Writes down one account as it is now. Used by the triggers and by the backfill, so both follow the same rule.
create or replace function signup_guard.record_account(p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_email text;
  v_held timestamptz;
begin
  select signup_guard.normalize_email(to_jsonb(u) ->> 'email'), (to_jsonb(u) ->> 'email_confirmed_at')::timestamptz
    into v_email, v_held from auth.users u where u.id = p_user;
  if v_email is null then -- deleted, or no email
    delete from signup_guard.account_emails where user_id = p_user;
    return;
  end if;
  if v_held is null then select min(p.created_at) into v_held from public.properties p where p.host_id = p_user; end if;
  insert into signup_guard.account_emails as a (user_id, normalized_email, held_since) values (p_user, v_email, v_held)
    on conflict (user_id) do update set normalized_email = excluded.normalized_email, held_since = excluded.held_since
    where (a.normalized_email, a.held_since) is distinct from (excluded.normalized_email, excluded.held_since);
end $$;

-- New accounts, email changes, confirmations (early or late) and deletions. Never blocks: any problem is only a warning
-- and a row in signup_guard.errors.
create or replace function signup_guard.track_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := case when tg_op = 'DELETE' then old.id else new.id end;
begin
  if tg_op = 'INSERT' then -- the attempt became an account: count it (undone with the account if the email cannot be sent)
    update signup_guard.ip_signups set outcome = 'created', match_hash = null where id = (
      select i.id from signup_guard.ip_signups i, signup_guard.settings s
      where i.outcome = 'pending' and i.match_hash = signup_guard.hash_match(to_jsonb(new) ->> 'email', new.id::text, s.ip_salt)
      order by i.id desc limit 1);
  end if;
  perform signup_guard.record_account(v_user);
  return null;
exception when others then
  raise warning 'signup_guard: account not recorded (SQLSTATE %)', sqlstate;
  begin
    insert into signup_guard.errors (source, code) values ('account', sqlstate);
  exception when others then null;
  end;
  return null;
end $$;

-- An account with a place holds its email even if it never confirmed it.
create or replace function signup_guard.track_place() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'INSERT' then perform signup_guard.record_account(old.host_id); end if;
  if tg_op <> 'DELETE' then perform signup_guard.record_account(new.host_id); end if;
  return null;
exception when others then
  raise warning 'signup_guard: place not recorded (SQLSTATE %)', sqlstate;
  begin
    insert into signup_guard.errors (source, code) values ('place', sqlstate);
  exception when others then null;
  end;
  return null;
end $$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'signup_guard_track') then
    create trigger signup_guard_track after insert or delete on auth.users
      for each row execute function signup_guard.track_user();
  end if;
  -- The local test stand-in for auth.users has no email columns.
  if not exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'signup_guard_track_email')
     and (select count(*) = 2 from pg_attribute where attrelid = 'auth.users'::regclass
          and attname in ('email', 'email_confirmed_at') and not attisdropped) then
    create trigger signup_guard_track_email after update of email, email_confirmed_at on auth.users for each row
      when (old.email is distinct from new.email or old.email_confirmed_at is distinct from new.email_confirmed_at)
      execute function signup_guard.track_user();
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.properties'::regclass and tgname = 'signup_guard_track_place') then
    create trigger signup_guard_track_place after insert or delete or update of host_id on public.properties
      for each row execute function signup_guard.track_place();
  end if;
end $$;

-- ---------------------------------------------------------------- accounts that share a mailbox
-- Every real account beyond the first one confirmed for the same cleaned email. For the owner to look at; nothing is changed.
create or replace function signup_guard.duplicate_accounts()
returns table (duplicate_user_id uuid, first_user_id uuid)
language sql stable set search_path = '' as $$
  select d.user_id, d.first_id from (
    select a.user_id, a.held_since, first_value(a.user_id) over (partition by a.normalized_email order by a.held_since, a.user_id) as first_id
    from signup_guard.account_emails a where a.held_since is not null
  ) d where d.user_id <> d.first_id order by d.held_since, d.user_id
$$;

-- RUN ONLY WITH THE OWNER'S YES. This migration does not run it:
--     select * from signup_guard.backfill_existing_users();
-- Remembers the cleaned email of every existing account; only confirmed ones, or ones with a place, hold it. The answer
-- lists the duplicates. Nobody loses access and no account is changed. Running it again also corrects old rows.
create or replace function signup_guard.backfill_existing_users()
returns table (duplicate_user_id uuid, first_user_id uuid)
language plpgsql set search_path = '' as $$
begin
  perform signup_guard.record_account(u.id) from auth.users u;
  return query select * from signup_guard.duplicate_accounts();
end $$;

-- ---------------------------------------------------------------- spike signal for the admin page
-- Sign-ups in each of the last 48 hours, newest first (hours_ago 0 = the last 60 minutes), and whether the last hour is
-- unusual. guard_errors: how often the guard itself broke in the last 24 hours. attention: look now, for either reason.
-- Counts only: no names, no emails.
create or replace function public.signup_activity() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb;
  v_errors int;
begin
  with hours as (
    select h.n, (select count(*) from auth.users u where u.created_at > now() - make_interval(hours => h.n + 1)
                   and u.created_at <= now() - make_interval(hours => h.n)) as signups
    from generate_series(0, 47) as h(n)
  ), usual as (
    select percentile_cont(0.5) within group (order by signups) as median from hours where n > 0
  )
  select jsonb_build_object(
    'hours', (select jsonb_agg(jsonb_build_object('hours_ago', n, 'signups', signups) order by n) from hours),
    'last_hour', l.signups,
    'usual_hour', usual.median,
    'spike', l.signups >= coalesce(s.spike_min, 10) and l.signups > coalesce(s.spike_factor, 3) * usual.median)
  into v from usual cross join hours l left join signup_guard.settings s on true where l.n = 0;
  select count(*) into v_errors from signup_guard.errors where at > now() - interval '24 hours';
  return v || jsonb_build_object(
    'guard_errors', v_errors,
    'duplicate_accounts', (select count(*) from signup_guard.duplicate_accounts()),
    'attention', (v ->> 'spike')::boolean or v_errors > 0);
end $$;
revoke execute on function public.signup_activity() from public, anon, authenticated;
grant execute on function public.signup_activity() to service_role;

-- ---------------------------------------------------------------- throwaway services
-- Same list, source and license (CC0) as functions/_shared/disposable-domains.ts; a test keeps them equal.
insert into signup_guard.disposable_domains (domain)
select unnest(string_to_array(regexp_replace(btrim($list$
0-mail.com 0815.ru 0clickemail.com 0wnd.net 10mail.com 10mail.org 10mail.xyz 10minemail.com 10minutemail.co.uk
10minutemail.com 10minutemail.de 10minutemail.net 10minutemail.pro 10minutemail.us 1ce.us 1secmail.com 1secmail.net
1secmail.org 20mail.it 20minutemail.com 20minutemail.it 30minutemail.com altmails.com anonbox.net anonymbox.com
antispam.de any.pink armyspy.com binkmail.com bobmail.info bugfoo.com bugmenot.com bumpymail.com byom.de chammy.info
chitthi.in courriel.fr.nf crazymailing.com cuvox.de dayrep.com dcctb.com deadaddress.com despam.it devnullmail.com
discard.cf discard.email discard.ga discard.gq discard.ml discard.tk discardmail.com discardmail.de dispomail.eu
disposable-email.ml disposableaddress.com disposableemailaddresses.com disposableinbox.com dispose.it dispostable.com
dodgeit.com dodgit.com dontreg.com dontsendmespam.de drdrb.com drdrb.net dropmail.me dump-email.info dumpmail.de
easytrashmail.com einrot.com email-fake.com email60.com emailfake.com emailias.com emailigo.de emailinfive.com
emailisvalid.com emailmiser.com emailna.co emailondeck.com emailsensei.com emailtemporanea.com emailtemporanea.net
emailtemporario.com.br emailthe.net emailtmp.com emailto.de emailwarden.com emailxfer.com emlhub.com emlpro.com
emltmp.com esiix.com eyepaste.com fake-box.com fakeinbox.cf fakeinbox.com fakeinbox.ga fakeinbox.info fakeinbox.ml
fakeinbox.tk fakemail.fr fakemail.net fakemailgenerator.com fakemailz.com fastacura.com fexbox.org fexpost.com
fextemp.com filzmail.com fleckens.hu fudgerub.com generator.email getairmail.com getnada.com getonemail.com
getonemail.net great-host.in grr.la guerrillamail.biz guerrillamail.com guerrillamail.de guerrillamail.info
guerrillamail.net guerrillamail.org guerrillamailblock.com gufum.com gustr.com harakirimail.com hatespam.org
hidemail.de ieatspam.eu ieatspam.info imails.info inboxalias.com inboxbear.com inboxkitten.com incognitomail.com
incognitomail.net incognitomail.org instant-mail.de ipoo.org irish2me.com jetable.com jetable.fr.nf jetable.net
jetable.org jetable.pp.ua jourrapide.com kasmail.com killmail.com killmail.net klzlk.com kurzepost.de laafd.com
letthemeatspam.com linshiyouxiang.net lookugly.com lroid.com lyricspad.net mail-temporaire.com mail-temporaire.fr
mail4trash.com mailbidon.com mailbiz.biz mailblocks.com mailbox.in.ua mailbucket.org mailcat.biz mailcatch.com
mailde.de mailde.info maildrop.cc maileater.com mailed.ro mailexpire.com mailforspam.com mailfreeonline.com
mailimate.com mailin8r.com mailinater.com mailinator.com mailinator.net mailinator.org mailinator2.com mailismagic.com
mailme.lv mailme24.com mailmenot.io mailmetrash.com mailmoat.com mailnesia.com mailnull.com mailpoof.com mailsac.com
mailscrap.com mailshell.com mailslapping.com mailslurp.com mailtemp.info mailtemporaire.com mailtemporaire.fr
mailto.plus mailtothis.com mailtrash.net mailtrix.net mailtv.net mailzilla.com mailzilla.org meltmail.com merepost.com
mintemail.com minuteinbox.com moakt.cc moakt.co moakt.com moakt.ws mohmal.com mohmal.im mohmal.in mohmal.tech
moncourrier.fr.nf monemail.fr.nf monmail.fr.nf mt2009.com mt2014.com mt2015.com muellmail.com mytemp.email
mytempemail.com mytempmail.com mytrashmail.com nada.email nada.ltd no-spam.ws nobulk.com noclickemail.com nospam4.us
nospamfor.us notmailinator.com notsharingmy.info nowmymail.com objectmail.com obobbo.com oneoffemail.com
onewaymail.com owlpic.com pjjkp.com pokemail.net pookmail.com proxymail.eu putthisinyourspamdatabase.com
quickinbox.com reallymymail.com rhyta.com rmqkr.net rover.info rtrtr.com safersignup.de safetymail.info
selfdestructingmail.com sendspamhere.com sharklasers.com shieldemail.com shortmail.net smailpro.com sofort-mail.de
sogetthis.com soodonims.com spam.la spam.org.es spam.su spam4.me spamavert.com spambob.com spambob.net spambob.org
spambog.com spambog.de spambog.ru spambox.info spambox.us spamcero.com spamcorptastic.com spamcowboy.com spamday.com
spamfree24.com spamfree24.de spamfree24.eu spamfree24.org spamherelots.com spamhole.com spamify.com spaml.com spaml.de
spamobox.com spamslicer.com spamspot.com spamstack.net spamthis.co.uk spamtrail.com supergreatmail.com superrito.com
suremail.info tafmail.com teleworm.us temp-mail.com temp-mail.de temp-mail.org temp-mail.ru tempail.com tempemail.biz
tempemail.co.za tempemail.com tempemail.net tempinbox.co.uk tempinbox.com tempmail.co tempmail.de tempmail.eu
tempmail.it tempmail.us tempmail2.com tempmailer.com tempmailer.de tempmailo.com tempomail.fr temporarily.de
temporaryemail.net temporaryemail.us temporaryinbox.com temporarymailaddress.com tempr.email tempthe.net
thankyou2010.com thisisnotmyrealemail.com throwam.com throwawayemailaddress.com throwawaymail.com tmail.ws
tmailinator.com tmpbox.net tmpeml.com tmpmail.net tmpmail.org tradermail.info trash-mail.at trash-mail.cf
trash-mail.com trash-mail.de trash-mail.ga trash-mail.gq trash-mail.ml trash-mail.tk trash2009.com trashdevil.com
trashdevil.de trashmail.at trashmail.com trashmail.de trashmail.io trashmail.me trashmail.net trashmail.org
trashmail.ws trashmailer.com trashymail.com trashymail.net trbvm.com txcct.com tyldd.com veryrealemail.com vjuum.com
vomoto.com vusra.com wegwerf-email.de wegwerf-email.net wegwerf-emails.de wegwerfadresse.de wegwerfemail.com
wegwerfemail.de wegwerfmail.de wegwerfmail.net wegwerfmail.org wegwerpmailadres.nl wh4f.org whyspam.me
willselfdestruct.com wuzupmail.net wwjmp.com xagloo.com xemaps.com xents.com xmaily.com xojxe.com yep.it yoggm.com
yopmail.com yopmail.fr yopmail.net yuurok.com zehnminutenmail.de zetmail.com zipcatfish.com zippymail.info zoemail.net
zoemail.org
$list$, E' \n'), '\s+', ' ', 'g'), ' '))
on conflict do nothing;

-- ---------------------------------------------------------------- BEGIN OPTIONAL SECTION: account limits
-- Can be cut out, from BEGIN to END, without touching the rest. Off until the owner turns it on:
--     update signup_guard.settings set account_limits_on = true;
-- Only new rows are checked, so an account already above a limit keeps everything. No row-level security is changed.
alter table signup_guard.settings
  add column if not exists account_limits_on boolean not null default false,
  add column if not exists max_places int default 50,
  add column if not exists max_spaces int default 300,           -- all places of one account together
  add column if not exists max_photos_per_place int default 60;

create or replace function signup_guard.check_account_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  s signup_guard.settings;
  v_host uuid;
  v_count int;
begin
  select * into s from signup_guard.settings;
  if not found or not s.account_limits_on then return new; end if;
  if tg_table_name = 'properties' then
    select count(*) into v_count from public.properties where host_id = new.host_id;
    if v_count >= s.max_places then
      raise exception 'You have reached the limit of % places. Write to us if you need more.', s.max_places using errcode = 'P0001';
    end if;
  elsif tg_table_name = 'spaces' then
    select host_id into v_host from public.properties where id = new.property_id;
    select count(*) into v_count from public.spaces sp join public.properties p on p.id = sp.property_id where p.host_id = v_host;
    if v_count >= s.max_spaces then
      raise exception 'You have reached the limit of % spaces. Write to us if you need more.', s.max_spaces using errcode = 'P0001';
    end if;
  else
    select count(*) into v_count from public.property_photos where property_id = new.property_id;
    if v_count >= s.max_photos_per_place then
      raise exception 'You have reached the limit of % photos for this place.', s.max_photos_per_place using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['properties', 'spaces', 'property_photos'] loop
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and tgname = 'signup_guard_limit') then
      execute format('create trigger signup_guard_limit before insert on public.%I
        for each row execute function signup_guard.check_account_limit()', t);
    end if;
  end loop;
end $$;
-- ---------------------------------------------------------------- END OPTIONAL SECTION: account limits

-- ---------------------------------------------------------------- who may use what
-- Nobody but Supabase Auth, and only what the hook needs. (The role is missing in the local test stand-in.)
revoke all on all tables in schema signup_guard from public, anon, authenticated, service_role;
revoke execute on all functions in schema signup_guard from public, anon, authenticated, service_role;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    grant usage on schema signup_guard to supabase_auth_admin;
    grant select on signup_guard.settings, signup_guard.disposable_domains to supabase_auth_admin;
    grant select on signup_guard.account_emails to supabase_auth_admin;
    grant select, insert, delete on signup_guard.ip_signups to supabase_auth_admin;
    grant insert on signup_guard.errors to supabase_auth_admin;
    grant execute on function signup_guard.before_user_created(jsonb), signup_guard.refuse(), signup_guard.normalize_email(text),
      signup_guard.hash_ip(text, text), signup_guard.hash_match(text, text, text) to supabase_auth_admin;
  end if;
end $$;

reset lock_timeout;
