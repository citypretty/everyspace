-- Undo of 20261224010000_call_bookings.sql. Run by hand, never by the CLI (it only reads the folder above).
-- WARNING: this deletes every call booking, its emails, its settings and its counts. Take a backup first if any are real.
-- Remove the schedules first if they were set up: supabase/cron/call_bookings.sql lists the commands at the end.
drop function if exists public.call_booking_rpc(text, jsonb);
drop schema if exists call_booking cascade;
