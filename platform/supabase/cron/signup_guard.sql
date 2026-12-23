-- Runs once, by hand, after migration 20261223010000_signup_guard.sql and only with the owner's yes. Safe to run twice.
-- The sign-up hook already deletes old rows, but only when somebody signs up. This keeps the 48-hour promise on quiet days.
create extension if not exists pg_cron;
select cron.schedule('signup-guard-forget-addresses', '41 * * * *',
  $$ delete from signup_guard.ip_signups where created_at < now() - interval '47 hours'; $$);
