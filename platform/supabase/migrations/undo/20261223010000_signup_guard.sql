-- Undo of 20261223010000_signup_guard.sql. Run by hand, only with the owner's yes. Safe to run twice.
-- FIRST turn the hook off in the dashboard (Authentication > Hooks). While the hook is on and its function is gone,
-- every sign-up fails.
-- Removes the guard, its lists and its triggers. Accounts, places, spaces and photos are not touched.
set lock_timeout = '3s'; -- dropping triggers on auth.users makes sign-ins wait: give up rather than hold them up
do $$
begin
  if to_regclass('cron.job') is not null then -- the jobs from supabase/cron/signup_guard.sql
    perform cron.unschedule(jobid) from cron.job where jobname in ('signup-guard-forget-addresses', 'signup-guard-new-salt');
  end if;
end $$;
drop function if exists public.signup_activity();
drop schema if exists signup_guard cascade; -- also drops the guard's triggers, which use functions in this schema

-- Lets the migration be applied again later. Skipped where the CLI's history table does not exist.
do $$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261223010000';
  end if;
end $$;

reset lock_timeout;
