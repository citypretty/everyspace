-- Schedules for "Book a 15-minute call". Run by hand, once, after migration 20261224010000_call_bookings.sql and after the
-- booking-admin function is deployed. NOT run yet. Everything here is free on Supabase (pg_cron, pg_net, Vault).
-- Safe to run twice: each schedule is added only if it is not there.
--
-- Before running: the owner saves the project's service key in Vault, in the dashboard, under the name
-- 'booking_service_key' (Database > Vault > New secret). Never write the key in this file.
create extension if not exists pg_net schema extensions;
create extension if not exists pg_cron;

-- Every minute: free the times whose 10-minute hold is over. (A stale hold never blocks a new pick; this keeps the table tidy.)
select cron.schedule('call-bookings-free-holds', '* * * * *', $$ select public.call_booking_rpc('expire_holds', '{}'::jsonb); $$)
where not exists (select 1 from cron.job where jobname = 'call-bookings-free-holds');

-- Every 5 minutes, the work that sends emails: the reminder to the owners 12 hours after a request, the kind "we ran out of
-- time" email with a link to pick again when a request is still unanswered 2 hours before the call, another try for
-- emails that failed or got stuck (after 5, then 30 minutes; stuck ones after 10; after 3 failures the Calls tab shows a warning),
-- and calendar events still to be removed.
select cron.schedule('call-bookings-jobs', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://hnzcwfvxpfsyjpbebevp.supabase.co/functions/v1/booking-admin',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'booking_service_key')),
    body := '{"action":"run_jobs"}'::jsonb,
    timeout_milliseconds := 60000);
$$)
where not exists (select 1 from cron.job where jobname = 'call-bookings-jobs');

-- Once a day (3:41 AM Los Angeles in winter): delete bookings 12 months after the call, and picks never confirmed after 2 days.
select cron.schedule('call-bookings-delete-old', '41 11 * * *', $$ select public.call_booking_rpc('purge', '{}'::jsonb); $$)
where not exists (select 1 from cron.job where jobname = 'call-bookings-delete-old');

-- Once a day (7:23 AM Los Angeles in winter): is Google still connected? Turns the flag in the admin page red if not, and keeps the
-- permission in use (Google drops one that is not used for 6 months). Needs the booking-google-connect function.
select cron.schedule('call-bookings-google-check', '23 15 * * *', $$
  select net.http_post(
    url := 'https://hnzcwfvxpfsyjpbebevp.supabase.co/functions/v1/booking-google-connect',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'booking_service_key')),
    body := '{"action":"health"}'::jsonb,
    timeout_milliseconds := 60000);
$$)
where not exists (select 1 from cron.job where jobname = 'call-bookings-google-check');

-- To stop everything:
--   select cron.unschedule(jobname) from cron.job where jobname like 'call-bookings-%';
