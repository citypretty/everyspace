-- Runs once, by hand, after migration 20261223010000_signup_guard.sql and only with the owner's yes. Safe to run twice.
-- The sign-up hook already deletes old rows, but only when somebody signs up. This keeps the 48-hour promise on quiet days.
create extension if not exists pg_cron;
select cron.schedule('signup-guard-forget-addresses', '41 * * * *',
  $$ delete from signup_guard.ip_signups where created_at < now() - interval '47 hours'
       or (outcome = 'pending' and created_at < now() - interval '1 hour');
     delete from signup_guard.errors where at < now() - interval '30 days'; $$);
-- A new salt every week, so old codes in a leaked backup cannot be matched. The counts per address start again from zero.
select cron.schedule('signup-guard-new-salt', '17 4 * * 1',
  $$ update signup_guard.settings set ip_salt = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
     delete from signup_guard.ip_signups; $$);
