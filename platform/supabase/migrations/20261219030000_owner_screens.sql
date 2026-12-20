-- Owner screens (Host Console Inbox and Prices). NOT applied to the live project.
-- Needs 20261124040000_operations.sql (communications, pricing_rules) and 20261219010000_ai_manager.sql (agent_execute) first.
--
--   communications.status       'received' for a guest message the host added, 'draft' for a reply kept here, 'sent_elsewhere'
--                               for a reply the host says they sent themselves on the site. Everyspace never sends anything.
--   communications.reply_to     the guest message a reply answers (same organization and space).
--   communications.guest_label  how the host refers to the guest (a first name, "the Vrbo enquiry"); optional, never required.
--   pricing_rules.set_by        'owner' (typed on the Prices screen) or 'manager' (an approved AI manager suggestion).
--   pricing_rules.note          the host's own short note on a price change.
-- An approved "draft a reply" suggestion now saves the draft in the Inbox (still nothing is sent).
--
-- Also the fixes from an outside review (each has a test in platform/tests/owner_review.test.mjs):
--   1. a guest message with replies cannot move to another organization or space, or stop being a guest message, so a
--      delete can never cascade into another organization's replies;
--   2. a session acting as the AI manager (token claim everyspace_actor = 'agent') cannot write prices, messages, tasks,
--      expenses or payouts directly; "set by the manager" (pricing_rules.set_by / proposal_id, communications.proposal_id)
--      is written only by agent_execute, tied to the approved proposal;
--   3. agent_execute checks the permission each action needs (comms.write, space.write, task.write; booking.write for
--      requests) and a reply only attaches to a guest message at the proposal's own space;
--   4. the size of a price change is worked out here from the current base price and the proposed whole cents, checked
--      against the host's limit when proposed and again when carried out; a price changed since the suggestion stops it;
--  17. suggestion payloads are checked here (dates, whole-cent amounts, units, ids) before they are stored;
--  18. dates the owner keeps (reservations kind 'owner_block') close every unit of a space with quantity > 1, and keeping
--      dates is refused while any unit is in use (owner_hold_conflicts, used by create_booking and the Calendar screen).

alter table public.communications
  add column status text check (status in ('received', 'draft', 'sent_elsewhere')),
  add column reply_to uuid references public.communications (id) on delete cascade,
  add column guest_label text check (length(guest_label) <= 80);
alter table public.communications add constraint communications_status_direction
  check (status is null or (status = 'received') = (direction = 'inbound'));
create index on public.communications (reply_to) where reply_to is not null;

-- A reply belongs to a guest message of the same organization and space. Runs after communications_tenant_refs (names sort),
-- so org_id is already filled in from the space.
create function public.check_reply_to() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.reply_to is not null and not exists (
    select 1 from public.communications c
    where c.id = new.reply_to and c.org_id = new.org_id and c.space_id is not distinct from new.space_id and c.direction = 'inbound') then
    raise exception 'A reply must answer a guest message at the same space.' using errcode = '23503';
  end if;
  return new;
end $$;
create trigger communications_v_reply_to before insert or update of reply_to, space_id, org_id on public.communications
  for each row execute function public.check_reply_to();
revoke execute on function public.check_reply_to() from public, anon, authenticated;

alter table public.pricing_rules
  add column set_by text not null default 'owner' check (set_by in ('owner', 'manager')),
  add column note text check (length(note) <= 200);

-- ---------------------------------------------------------------- 1. a guest message with replies stays where it is
create function public.check_reply_parent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.org_id, new.space_id, new.direction) is distinct from (old.org_id, old.space_id, old.direction)
     and exists (select 1 from public.communications c where c.reply_to = old.id) then
    raise exception 'This guest message has replies, so it cannot move to another space or organization. Remove the replies first.' using errcode = '23503';
  end if;
  return new;
end $$;
create trigger communications_w_reply_parent before update of org_id, space_id, direction on public.communications
  for each row execute function public.check_reply_parent();
revoke execute on function public.check_reply_parent() from public, anon, authenticated;

-- ---------------------------------------------------------------- 2. the manager acts only through approved suggestions
alter table public.pricing_rules add column proposal_id uuid references public.agent_proposals (id) on delete set null;
alter table public.communications add column proposal_id uuid references public.agent_proposals (id) on delete set null;

-- Runs as the caller (not security definer), so inside agent_execute (which runs as its owner) it lets the approved write through.
create function public.guard_owner_writes() returns trigger language plpgsql set search_path = '' as $$
declare n jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end; o jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
begin
  if current_user in ('authenticated', 'anon') then
    if public.agent_actor() = 'agent' then
      raise exception 'The AI manager can only act through suggestions the host approves.' using errcode = '42501';
    end if;
    if n is not null and (
         (tg_op = 'INSERT' and (coalesce(n ->> 'set_by', 'owner') = 'manager' or n ->> 'proposal_id' is not null))
      or (tg_op = 'UPDATE' and ((n ->> 'set_by') is distinct from (o ->> 'set_by') or (n ->> 'proposal_id') is distinct from (o ->> 'proposal_id')))) then
      raise exception 'Only an approved suggestion of the AI manager can be marked as set by it.' using errcode = '42501';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger pricing_rules_owner_writes before insert or update or delete on public.pricing_rules for each row execute function public.guard_owner_writes();
create trigger communications_owner_writes before insert or update or delete on public.communications for each row execute function public.guard_owner_writes();
create trigger maintenance_tasks_owner_writes before insert or update or delete on public.maintenance_tasks for each row execute function public.guard_owner_writes();
create trigger expenses_owner_writes before insert or update or delete on public.expenses for each row execute function public.guard_owner_writes();
create trigger revenue_entries_owner_writes before insert or update or delete on public.revenue_entries for each row execute function public.guard_owner_writes();
revoke execute on function public.guard_owner_writes() from public, anon;

-- ---------------------------------------------------------------- 4. the price a change is measured against
-- The newest base price for every site of a space and unit (what the Prices screen shows as current), or null.
create function public.agent_base_price(p_space uuid, p_unit text) returns bigint language sql stable security definer set search_path = '' as $$
  select r.amount_cents from public.pricing_rules r
  where r.space_id = p_space and r.unit = p_unit and r.rule_type = 'base' and r.channel_key is null
  order by r.created_at desc, r.id desc limit 1
$$;
revoke execute on function public.agent_base_price(uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 17. what a suggestion may carry
-- Returns the payload as it will be stored, or raises 22023 naming what is wrong. Dates are YYYY-MM-DD, amounts whole cents.
create function public.agent_check_payload(p_action text, p_space uuid, p_payload jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare j jsonb := coalesce(p_payload, '{}'::jsonb); a date; b date;
  uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  bad text := null;
begin
  if jsonb_typeof(j) <> 'object' then bad := 'its details are not a list of fields';
  elsif p_action = 'price_change' then
    if p_space is null then bad := 'a price change needs a space';
    elsif coalesce(j ->> 'unit', 'night') not in ('hour', 'day', 'night', 'week', 'month') then bad := 'the unit is not hour, day, night, week or month';
    elsif jsonb_typeof(j -> 'new_cents') <> 'number' or (j ->> 'new_cents') !~ '^[0-9]{1,10}$' or (j ->> 'new_cents')::bigint not between 1 and 100000000 then bad := 'the new price is not a whole number of cents';
    elsif coalesce(j ->> 'starts_on', '') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(j ->> 'ends_on', '') !~ '^\d{4}-\d{2}-\d{2}$' then bad := 'the dates are not YYYY-MM-DD';
    else
      begin a := (j ->> 'starts_on')::date; b := (j ->> 'ends_on')::date; exception when others then bad := 'a date does not exist'; end;
      if bad is null and (b < a or b - a > 366) then bad := 'the last date is before the first, or more than a year after it'; end if;
    end if;
    if bad is null then j := j || jsonb_build_object('unit', coalesce(j ->> 'unit', 'night')); end if;
  elsif p_action = 'reply_draft' then
    if p_space is null then bad := 'a reply needs a space';
    elsif coalesce(j ->> 'message_id', '') !~ uuid_re then bad := 'the guest message is not named';
    elsif jsonb_typeof(j -> 'text') <> 'string' or length(j ->> 'text') not between 1 and 20000 then bad := 'the reply text is empty or too long';
    end if;
  elsif p_action = 'send_message' then
    if jsonb_typeof(j -> 'text') is distinct from 'string' or length(j ->> 'text') > 20000 then bad := 'the message text is missing or too long'; end if;
  elsif p_action in ('accept_booking', 'decline_booking') then
    if coalesce(j ->> 'hold_id', '') !~ uuid_re then bad := 'the request is not named'; end if;
  elsif p_action = 'cleaning_task' then
    if j ? 'title' and (jsonb_typeof(j -> 'title') <> 'string' or length(j ->> 'title') > 120) then bad := 'the task title is not text of up to 120 characters';
    elsif j ? 'due_at' and coalesce(j ->> 'due_at', '') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$' then bad := 'the due time is not a date and time';
    end if;
  elsif p_action = 'spend_money' then
    if jsonb_typeof(j -> 'amount_cents') <> 'number' or (j ->> 'amount_cents') !~ '^[0-9]{1,12}$' then bad := 'the amount is not a whole number of cents'; end if;
  end if;
  if bad is not null then raise exception 'This suggestion cannot be stored: %.', bad using errcode = '22023'; end if;
  return j;
end $$;
revoke execute on function public.agent_check_payload(text, uuid, jsonb) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- proposals: payload checked, price change measured here
create or replace function public.agent_propose(p_action text, p_space uuid, p_payload jsonb, p_reason text, p_figures jsonb default '{}'::jsonb, p_key text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); who text := public.agent_actor(); st public.agent_settings; perm public.agent_permissions;
  lvl text; amount bigint; pay jsonb; base_cents bigint; new_cents bigint; new_id uuid; within boolean := true; v_status text;
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select * into st from public.agent_settings where host_id = uid;
  if not coalesce(st.enabled, false) then raise exception 'The AI manager is off.' using errcode = 'P0001', hint = 'manager_off'; end if;
  if p_space is not null and not public.owns_space(p_space) then raise exception 'Space not found.' using errcode = '42501'; end if;
  pay := public.agent_check_payload(p_action, p_space, p_payload);
  perform public.agent_expire();
  if p_key is not null and exists (select 1 from public.agent_proposals where host_id = uid and dedupe_key = p_key and status in ('pending', 'approved', 'executed', 'rejected', 'blocked')) then
    return jsonb_build_object('status', 'duplicate');
  end if;
  if p_action = 'price_change' then
    -- measured against the current base price, never the figures the caller sent
    base_cents := public.agent_base_price(p_space, pay ->> 'unit');
    new_cents := (pay ->> 'new_cents')::bigint;
    pay := pay || jsonb_build_object('old_cents', base_cents,
      'change_pct', case when base_cents > 0 then round((new_cents - base_cents) * 100.0 / base_cents, 3) end);
  end if;
  select * into perm from public.agent_permissions where host_id = uid and action = p_action;
  lvl := coalesce(perm.level, public.agent_default_level(p_action));
  amount := nullif(pay ->> 'amount_cents', '')::bigint;
  if lvl = 'allowed' then
    if p_action = 'spend_money' then within := amount is not null and perm.limit_cents is not null and amount <= perm.limit_cents;
    elsif p_action = 'price_change' then
      within := base_cents > 0 and (perm.limit_pct is null or abs(new_cents - base_cents) * 100 <= perm.limit_pct * base_cents);
    end if;
  end if;
  v_status := case when lvl = 'never' then 'blocked' when lvl = 'allowed' and within then 'approved' else 'pending' end;
  insert into public.agent_proposals (host_id, space_id, action, dedupe_key, payload, figures, reason, status, created_by, decided_by, decided_at)
  values (uid, p_space, p_action, p_key, pay, coalesce(p_figures, '{}'::jsonb), p_reason, v_status,
          case when who = 'agent' then 'agent' else 'rules' end, case when v_status = 'approved' then 'policy' end, case when v_status = 'approved' then now() end)
  returning id into new_id;
  perform public.agent_log(uid, new_id, who, 'proposed', jsonb_build_object('action', p_action, 'level', lvl, 'within_limit', within));
  if v_status = 'blocked' then perform public.agent_log(uid, new_id, 'system', 'blocked_by_permission', jsonb_build_object('action', p_action));
  elsif v_status = 'approved' then perform public.agent_log(uid, new_id, 'system', 'approved_by_policy'); v_status := public.agent_execute(new_id, 'system');
  elsif lvl = 'allowed' then perform public.agent_log(uid, new_id, 'system', 'over_limit_needs_approval'); end if;
  return jsonb_build_object('id', new_id, 'status', v_status);
end $$;

-- ---------------------------------------------------------------- carrying out an approved suggestion
-- The same function as in 20261219010000_ai_manager.sql, with these changes: an approved reply draft is saved as a draft in the
-- Inbox (attached to the guest message it answers, at the proposal's own space, for a host with comms.write); a price needs
-- space.write, is checked again against the current price and the host's limit, and is stored as set_by = 'manager' with its
-- proposal; a cleaning task needs task.write. Each row it writes names the proposal.
create or replace function public.agent_execute(p_id uuid, p_actor text) returns text language plpgsql security definer set search_path = '' as $$
declare p public.agent_proposals; st public.agent_settings; perm public.agent_permissions; res jsonb; ok boolean := true; h record; m record;
  base_now bigint; new_cents bigint;
begin
  select * into p from public.agent_proposals where id = p_id for update;
  if p.status <> 'approved' then return p.status; end if;
  select * into st from public.agent_settings where host_id = p.host_id;
  if coalesce(st.paused, false) then
    perform public.agent_log(p.host_id, p.id, 'system', 'not_executed_paused');
    return p.status;
  end if;
  if p.action = 'reply_draft' then
    select c.id, c.org_id, c.space_id, c.channel_key into m from public.communications c
    where c.id = nullif(p.payload ->> 'message_id', '')::uuid and c.direction = 'inbound' and c.space_id = p.space_id
      and public.has_org_permission(c.org_id, 'comms.write');
    if m.id is null then
      ok := false; res := jsonb_build_object('draft', p.payload ->> 'text', 'sent', false, 'note', 'Not saved: the guest message is not at this space, or you cannot write messages there. Nothing was sent.');
    else
      insert into public.communications (org_id, space_id, channel_key, direction, body, status, reply_to, source, proposal_id)
      values (m.org_id, m.space_id, m.channel_key, 'outbound', left(coalesce(p.payload ->> 'text', ''), 20000), 'draft', m.id, 'manual', p.id);
      res := jsonb_build_object('draft', p.payload ->> 'text', 'sent', false, 'saved', true, 'note', 'Saved as a draft in the Inbox. Nothing was sent.');
    end if;
  elsif p.action = 'send_message' then
    ok := false; res := jsonb_build_object('sent', false, 'note', 'No message channel is connected, so nothing was sent.');
  elsif p.action = 'spend_money' then
    ok := false; res := jsonb_build_object('spent_cents', 0, 'note', 'Everyspace cannot spend money. Nothing was spent.');
  elsif p.action = 'decline_booking' then
    select b.id, b.status into h from public.booking_holds b where b.id = (p.payload ->> 'hold_id')::uuid and public.owns_space(b.space_id);
    if h.id is null then ok := false; res := jsonb_build_object('note', 'That request is not this host''s.');
    else update public.booking_holds set status = 'released', released_reason = 'declined' where id = h.id and status in ('holding', 'safe');
      res := jsonb_build_object('released', true, 'note', 'Released in Everyspace. Decline it on the site as well.'); end if;
  elsif p.action = 'accept_booking' then
    select b.id, b.status, b.expires_at into h from public.booking_holds b where b.id = (p.payload ->> 'hold_id')::uuid and public.owns_space(b.space_id);
    if h.id is null then ok := false; res := jsonb_build_object('note', 'That request is not this host''s.');
    elsif h.status <> 'safe' or h.expires_at <= now() then ok := false; res := jsonb_build_object('note', 'The dates are not cleared as safe to accept any more. Nothing was accepted.');
    else res := jsonb_build_object('cleared', true, 'note', 'Safe to accept. Accept it on the site: Everyspace cannot accept bookings on other sites.'); end if;
  elsif p.action = 'price_change' then
    base_now := public.agent_base_price(p.space_id, coalesce(p.payload ->> 'unit', 'night'));
    new_cents := (p.payload ->> 'new_cents')::bigint;
    if p.space_id is null or not public.has_space_permission(p.space_id, 'space.write') then
      ok := false; res := jsonb_build_object('note', 'Not stored: you cannot change prices for that space.');
    elsif base_now is null or base_now is distinct from nullif(p.payload ->> 'old_cents', '')::bigint then
      ok := false; res := jsonb_build_object('note', 'Not stored: your price changed since this was suggested. Ask for new suggestions.');
    else
      if p.decided_by = 'policy' then -- allowed without asking when proposed: check the host's limit again now
        select * into perm from public.agent_permissions where host_id = p.host_id and action = 'price_change';
        if coalesce(perm.level, 'ask') <> 'allowed' or (perm.limit_pct is not null and abs(new_cents - base_now) * 100 > perm.limit_pct * base_now) then
          update public.agent_proposals set status = 'pending', decided_by = null, decided_at = null where id = p.id;
          perform public.agent_log(p.host_id, p.id, 'system', 'over_limit_needs_approval');
          return 'pending';
        end if;
      end if;
      insert into public.pricing_rules (space_id, rule_type, unit, amount_cents, starts_on, ends_on, priority, set_by, proposal_id)
      values (p.space_id, 'seasonal', coalesce(p.payload ->> 'unit', 'night'), new_cents,
              (p.payload ->> 'starts_on')::date, (p.payload ->> 'ends_on')::date, 10, 'manager', p.id);
      res := jsonb_build_object('stored', true, 'note', 'Price saved in Everyspace. Change it on each site too: Everyspace cannot change prices on other sites.');
    end if;
  elsif p.action = 'cleaning_task' then
    if p.space_id is null or not exists (select 1 from public.spaces s where s.id = p.space_id and public.has_property_permission(s.property_id, 'task.write')) then
      ok := false; res := jsonb_build_object('stored', false, 'note', 'Not stored: you cannot add tasks for that space.');
    else
      insert into public.maintenance_tasks (property_id, space_id, kind, title, due_at)
      select s.property_id, s.id, 'turnover', left(coalesce(p.payload ->> 'title', 'Turnover clean'), 120), (p.payload ->> 'due_at')::timestamptz
      from public.spaces s where s.id = p.space_id;
      res := jsonb_build_object('stored', true, 'note', 'Task added. Nobody was contacted.');
    end if;
  end if;
  update public.agent_proposals set status = case when ok then 'executed' else 'failed' end, executed_at = now(), result = res where id = p.id;
  perform public.agent_log(p.host_id, p.id, p_actor, case when ok then 'executed' else 'failed' end, res);
  return case when ok then 'executed' else 'failed' end;
end $$;
revoke execute on function public.agent_execute(uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 18. dates the owner keeps close the whole space
-- The same function as in 20261124050000_availability.sql, except that on a space with quantity n an owner hold
-- (reservations kind 'owner_block') counts as all n units. core/availability.js mirrors this (parity test).
create or replace function public.availability_conflicts(p_space uuid, p_starts timestamptz, p_ends timestamptz, p_ignore uuid default null)
returns table (kind text, space_id uuid, reservation_id uuid, hold_id uuid, resource_id uuid, detail text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare qty int; v_setup int; v_clean int;
begin
  if p_starts is null or p_ends is null or p_ends <= p_starts then
    raise exception 'The end has to be after the start.' using errcode = '22023';
  end if;
  select s.quantity, s.setup_minutes, s.cleanup_minutes into qty, v_setup, v_clean from public.spaces s where s.id = p_space;
  if qty is null or not public.can_read_bookings(p_space) then raise exception 'Space not found.' using errcode = 'P0002'; end if;
  return query
  with cand as (
    select tstzrange(p_starts, p_ends) as raw,
           tstzrange(p_starts - v_setup * interval '1 minute', p_ends + v_clean * interval '1 minute') as buf
  ), blockers as (
    select b as sid from public.blocking_spaces(p_space) b
  ), mine as ( -- resources the candidate's space uses
    select sr.resource_id as rid, sr.units, r.capacity from public.space_resources sr
    join public.resources r on r.id = sr.resource_id where sr.space_id = p_space
  ), users as ( -- every space drawing on one of those resources
    select sr.resource_id as rid, sr.space_id as sid, sr.units from public.space_resources sr where sr.resource_id in (select rid from mine)
  ), occ as ( -- live occupancy on any space that matters here; w = units of the space it takes (an owner hold takes them all)
    select r.id as res_id, null::uuid as hld_id, r.space_id as sid, tstzrange(r.starts_at, r.ends_at) as raw,
           tstzrange(r.starts_at - s.setup_minutes * interval '1 minute', r.ends_at + s.cleanup_minutes * interval '1 minute') as buf,
           case when r.kind = 'owner_block' then greatest(s.quantity, 1) else 1 end as w
    from public.reservations r join public.spaces s on s.id = r.space_id
    where r.status = 'confirmed' and r.id is distinct from p_ignore
      and (r.space_id in (select sid from blockers) or r.space_id in (select sid from users))
    union all
    select null, h.id, h.space_id, tstzrange(h.starts_at, h.ends_at),
           tstzrange(h.starts_at - s.setup_minutes * interval '1 minute', h.ends_at + s.cleanup_minutes * interval '1 minute'), 1
    from public.booking_holds h join public.spaces s on s.id = h.space_id
    where h.status in ('holding', 'safe') and h.expires_at > now() and h.id is distinct from p_ignore
      and (h.space_id in (select sid from blockers) or h.space_id in (select sid from users))
  ), same as ( -- the space itself, buffered on both sides
    select o.* from occ o, cand c where o.sid = p_space and o.buf && c.buf
  ), same_peak as (
    select coalesce(max(run), 0) as peak from (
      select sum(d) over (order by t, d) as run from (
        select greatest(lower(o.buf), lower(c.buf)) as t, o.w as d from same o, cand c
        union all
        select least(upper(o.buf), upper(c.buf)), -o.w from same o, cand c) ev) x
  ), res_use as ( -- raw occupancy of each shared resource during the candidate
    select u.rid, u.units, o.res_id, o.hld_id, o.sid, o.raw from users u join occ o on o.sid = u.sid, cand c where o.raw && c.raw
  ), res_peak as (
    select rid, max(run) as peak from (
      select rid, sum(d) over (partition by rid order by t, d) as run from (
        select ru.rid, greatest(lower(ru.raw), lower(c.raw)) as t, ru.units as d from res_use ru, cand c
        union all
        select ru.rid, least(upper(ru.raw), upper(c.raw)), -ru.units from res_use ru, cand c) ev) x
    group by rid
  ), found as (
    -- 1. the space itself
    select case when o.hld_id is not null then 'hold' when o.raw && c.raw then 'overlap' else 'buffer' end as k,
           o.sid, o.res_id, o.hld_id, null::uuid as rsc,
           case when o.hld_id is not null then 'held for a pending request' when o.raw && c.raw then 'already booked'
                else 'inside setup or cleaning time' end as why
    from same o, cand c where qty <= 1
    union all
    select 'capacity', o.sid, o.res_id, o.hld_id, null, format('all %s units in use', qty)
    from same o, same_peak p where qty > 1 and p.peak + 1 > qty
    union all
    -- 2. related spaces, raw ranges only
    select case when o.hld_id is not null then 'hold' else 'overlap' end, o.sid, o.res_id, o.hld_id, null,
           case when o.hld_id is not null then 'related space held for a pending request' else 'related space booked' end
    from occ o, cand c where o.sid <> p_space and o.sid in (select sid from blockers) and o.raw && c.raw
    union all
    -- 3. shared resources, peak concurrent units
    select 'resource', ru.sid, ru.res_id, ru.hld_id, ru.rid, format('shared resource capacity %s reached', m.capacity)
    from res_use ru join res_peak p on p.rid = ru.rid join mine m on m.rid = ru.rid
    where p.peak + m.units > m.capacity
  )
  select f.k, f.sid, f.res_id, f.hld_id, f.rsc, f.why from found f
  order by f.k, f.sid, f.res_id nulls last, f.hld_id nulls last, f.rsc nulls last;
end $$;

-- What stands in the way of the owner keeping some dates: everything availability_conflicts finds, and on a space with
-- quantity > 1 also any unit in use then (keeping dates closes every unit, so one booked unit is enough to refuse).
create function public.owner_hold_conflicts(p_space uuid, p_starts timestamptz, p_ends timestamptz)
returns table (kind text, space_id uuid, reservation_id uuid, hold_id uuid, resource_id uuid, detail text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare qty int; n int;
begin
  select s.quantity into qty from public.spaces s where s.id = p_space;
  if qty is null or not public.can_read_bookings(p_space) then raise exception 'Space not found.' using errcode = 'P0002'; end if;
  return query select * from public.availability_conflicts(p_space, p_starts, p_ends);
  get diagnostics n = row_count;
  if n = 0 and qty > 1 then
    return query
      select 'capacity'::text, r.space_id, r.id, null::uuid, null::uuid, format('a unit is in use; keeping the dates closes all %s units', qty)
      from public.reservations r
      where r.space_id = p_space and r.status = 'confirmed' and tstzrange(r.starts_at, r.ends_at) && tstzrange(p_starts, p_ends)
      union all
      select 'capacity'::text, h.space_id, null::uuid, h.id, null::uuid, format('a unit is held for a request; keeping the dates closes all %s units', qty)
      from public.booking_holds h
      where h.space_id = p_space and h.status in ('holding', 'safe') and h.expires_at > now() and tstzrange(h.starts_at, h.ends_at) && tstzrange(p_starts, p_ends)
      order by 3 nulls last, 4 nulls last;
  end if;
end $$;
revoke execute on function public.owner_hold_conflicts(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.owner_hold_conflicts(uuid, timestamptz, timestamptz) to authenticated, service_role;

-- The same function as in 20261124050000_availability.sql, except that keeping dates (kind 'owner_block') is checked with
-- owner_hold_conflicts.
create or replace function public.create_booking(p_space uuid, p_starts timestamptz, p_ends timestamptz,
  p_kind text default 'booking', p_channel text default 'everyspace', p_guest_name text default null,
  p_guest_count int default null, p_payout_cents bigint default null, p_all_day boolean default false,
  p_summary text default null, p_external_uid text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare qty int; found_conflicts jsonb; v_id uuid;
begin
  if not public.can_book(p_space) then raise exception 'Space not found.' using errcode = '42501'; end if;
  select quantity into qty from public.spaces where id = p_space;
  if qty is null then raise exception 'Space not found.' using errcode = 'P0002'; end if;
  if p_kind is null or p_kind not in ('booking', 'block', 'owner_block') then
    raise exception 'Kind must be booking, block or owner_block.' using errcode = '22023';
  end if;
  if p_starts is null or p_ends is null or p_ends <= p_starts then
    raise exception 'The end has to be after the start.' using errcode = '22023';
  end if;
  perform public.lock_property(p_space);
  if p_kind = 'owner_block' then
    select coalesce(jsonb_agg(to_jsonb(a) order by a.kind, a.space_id, a.reservation_id, a.hold_id, a.resource_id), '[]'::jsonb)
      into found_conflicts from public.owner_hold_conflicts(p_space, p_starts, p_ends) a;
  else
    select coalesce(jsonb_agg(to_jsonb(a) order by a.kind, a.space_id, a.reservation_id, a.hold_id, a.resource_id), '[]'::jsonb)
      into found_conflicts from public.availability_conflicts(p_space, p_starts, p_ends) a;
  end if;
  if jsonb_array_length(found_conflicts) > 0 then
    raise exception 'Those times are not available (% conflict(s)).', jsonb_array_length(found_conflicts)
      using errcode = '23P01', detail = found_conflicts::text, hint = 'BOOKING_CONFLICT';
  end if;
  insert into public.reservations (space_id, channel, external_uid, kind, status, source, starts_at, ends_at, all_day,
    guest_name, guest_count, payout_cents, summary, exclusive)
  values (p_space, p_channel, coalesce(p_external_uid, 'es-' || gen_random_uuid()::text), p_kind, 'confirmed', 'everyspace',
    p_starts, p_ends, coalesce(p_all_day, false), p_guest_name, p_guest_count, p_payout_cents, p_summary, qty = 1)
  returning id into v_id;
  return v_id;
end $$;
