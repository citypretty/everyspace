-- AI manager, first slice: a rules-based manager (no model call, no cost) PROPOSES actions; the host's permissions decide
-- what may happen without a tap. NOT applied to the live project. Switched off for every host until they turn it on.
--
--   agent_settings     one row per host: enabled (default off), paused (the global pause switch)
--   agent_permissions  per action kind: 'never' | 'ask' (default) | 'allowed' (optionally up to a limit)
--   agent_proposals    the approval queue: pending -> approved -> executed / failed, or rejected / blocked / expired
--   agent_audit_log    append-only: every proposal, decision, refusal and effect, with who did it
--
-- Who is acting comes from the token: a token minted for the agent carries the claim everyspace_actor = 'agent'. A host's
-- own session has no such claim. Only the host can approve, reject, change permissions, turn the manager on or un-pause it.
-- Nothing executes unless (a) the host approved that proposal, or (b) the host set that action kind to 'allowed' and the
-- proposal is within the host's limit. A paused manager executes nothing. An unanswered proposal never executes; it expires.
-- What "executes" means in this slice is deliberately small and honest: Everyspace has no channel to send a message, no
-- way to spend money and no way to accept a booking on another site, so those record a decision and say what was not done.

create table public.agent_settings (
  host_id uuid primary key references public.profiles (id) on delete cascade,
  enabled boolean not null default false,
  paused boolean not null default false,
  updated_at timestamptz not null default now()
);

create table public.agent_permissions (
  host_id uuid not null references public.profiles (id) on delete cascade,
  action text not null check (action in ('reply_draft', 'send_message', 'price_change', 'accept_booking', 'decline_booking', 'cleaning_task', 'spend_money')),
  level text not null check (level in ('never', 'ask', 'allowed')),
  limit_cents bigint check (limit_cents >= 0),        -- spend_money: the most one action may spend
  limit_pct numeric check (limit_pct between 0 and 100), -- price_change: the largest change, in percent of the host's own price
  updated_at timestamptz not null default now(),
  primary key (host_id, action)
);

create table public.agent_proposals (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references public.profiles (id) on delete cascade,
  space_id uuid references public.spaces (id) on delete cascade,
  action text not null check (action in ('reply_draft', 'send_message', 'price_change', 'accept_booking', 'decline_booking', 'cleaning_task', 'spend_money')),
  dedupe_key text,
  payload jsonb not null default '{}'::jsonb check (length(payload::text) <= 8000),
  figures jsonb not null default '{}'::jsonb check (length(figures::text) <= 4000),
  reason text not null check (length(reason) between 1 and 600),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'executed', 'failed', 'blocked', 'expired')),
  created_by text not null default 'rules' check (created_by in ('rules', 'agent', 'host')),
  decided_by text check (decided_by in ('host', 'policy')),
  decided_at timestamptz,
  executed_at timestamptz,
  result jsonb,
  expires_at timestamptz not null default now() + interval '48 hours',
  created_at timestamptz not null default now()
);
create index on public.agent_proposals (host_id, status, created_at desc);
create index on public.agent_proposals (space_id);
create unique index agent_proposals_open_key on public.agent_proposals (host_id, dedupe_key) where dedupe_key is not null and status in ('pending', 'approved');

create table public.agent_audit_log (
  id bigint generated always as identity primary key,
  host_id uuid not null references public.profiles (id) on delete cascade,
  proposal_id uuid,
  actor text not null check (actor in ('host', 'agent', 'system')),
  event text not null,
  detail jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index on public.agent_audit_log (host_id, at desc);

-- append-only: no update ever; deletes only by the cascade when the host's account is deleted (RLS and grants stop the rest)
create function public.agent_audit_no_update() returns trigger language plpgsql as $$
begin raise exception 'The audit log cannot be changed.' using errcode = '42501'; end $$;
create trigger agent_audit_log_append_only before update on public.agent_audit_log for each row execute function public.agent_audit_no_update();

alter table public.agent_settings enable row level security;
alter table public.agent_permissions enable row level security;
alter table public.agent_proposals enable row level security;
alter table public.agent_audit_log enable row level security;
create policy "Hosts read their manager settings" on public.agent_settings for select to authenticated using (host_id = (select auth.uid()));
create policy "Hosts read their permissions" on public.agent_permissions for select to authenticated using (host_id = (select auth.uid()));
create policy "Hosts read their proposals" on public.agent_proposals for select to authenticated using (host_id = (select auth.uid()));
create policy "Hosts read their audit log" on public.agent_audit_log for select to authenticated using (host_id = (select auth.uid()));
-- every write goes through the functions below
revoke insert, update, delete on public.agent_settings, public.agent_permissions, public.agent_proposals, public.agent_audit_log from anon, authenticated, service_role;

-- ---------------------------------------------------------------- helpers
create function public.agent_actor() returns text language sql stable set search_path = '' as $$
  select case when coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'everyspace_actor' = 'agent' then 'agent' else 'host' end
$$;

create function public.agent_log(p_host uuid, p_proposal uuid, p_actor text, p_event text, p_detail jsonb default '{}'::jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.agent_audit_log (host_id, proposal_id, actor, event, detail) values (p_host, p_proposal, p_actor, p_event, coalesce(p_detail, '{}'::jsonb))
$$;

create function public.agent_default_level(p_action text) returns text language sql immutable as $$
  select case when p_action = 'spend_money' then 'never' else 'ask' end
$$;

create function public.agent_require_host() returns uuid language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if public.agent_actor() <> 'host' then raise exception 'Only the host can do this.' using errcode = '42501', hint = 'needs_host'; end if;
  return uid;
end $$;

-- ---------------------------------------------------------------- the host's switches
create function public.agent_set_enabled(p_enabled boolean) returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := public.agent_require_host();
begin
  insert into public.agent_settings (host_id, enabled) values (uid, coalesce(p_enabled, false))
  on conflict (host_id) do update set enabled = excluded.enabled, updated_at = now();
  perform public.agent_log(uid, null, 'host', case when p_enabled then 'manager_on' else 'manager_off' end);
end $$;

-- Pausing is allowed to the agent too (it can only make things safer); un-pausing is the host's.
create function public.agent_set_paused(p_paused boolean) returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); who text := public.agent_actor();
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if not coalesce(p_paused, false) and who <> 'host' then raise exception 'Only the host can resume the manager.' using errcode = '42501', hint = 'needs_host'; end if;
  insert into public.agent_settings (host_id, paused) values (uid, coalesce(p_paused, false))
  on conflict (host_id) do update set paused = excluded.paused, updated_at = now();
  perform public.agent_log(uid, null, who, case when p_paused then 'paused' else 'resumed' end);
end $$;

create function public.agent_set_permission(p_action text, p_level text, p_limit_cents bigint default null, p_limit_pct numeric default null) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := public.agent_require_host();
begin
  if p_action = 'spend_money' and p_level = 'allowed' and p_limit_cents is null then
    raise exception 'Set a limit before allowing spending.' using errcode = '22023';
  end if;
  insert into public.agent_permissions (host_id, action, level, limit_cents, limit_pct) values (uid, p_action, p_level, p_limit_cents, p_limit_pct)
  on conflict (host_id, action) do update set level = excluded.level, limit_cents = excluded.limit_cents, limit_pct = excluded.limit_pct, updated_at = now();
  perform public.agent_log(uid, null, 'host', 'permission_set', jsonb_build_object('action', p_action, 'level', p_level, 'limit_cents', p_limit_cents, 'limit_pct', p_limit_pct));
end $$;

-- ---------------------------------------------------------------- effects (only ever called by agent_propose / agent_decide)
create function public.agent_execute(p_id uuid, p_actor text) returns text language plpgsql security definer set search_path = '' as $$
declare p public.agent_proposals; st public.agent_settings; res jsonb; ok boolean := true; h record;
begin
  select * into p from public.agent_proposals where id = p_id for update;
  if p.status <> 'approved' then return p.status; end if;
  select * into st from public.agent_settings where host_id = p.host_id;
  if coalesce(st.paused, false) then
    perform public.agent_log(p.host_id, p.id, 'system', 'not_executed_paused');
    return p.status;
  end if;
  if p.action = 'reply_draft' then
    res := jsonb_build_object('draft', p.payload ->> 'text', 'sent', false, 'note', 'Saved as a draft. Nothing was sent.');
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
    if to_regclass('public.pricing_rules') is null then ok := false; res := jsonb_build_object('note', 'Prices cannot be stored here yet. Nothing changed.');
    elsif not public.owns_space(p.space_id) then ok := false; res := jsonb_build_object('note', 'That space is not this host''s.');
    else
      execute 'insert into public.pricing_rules (space_id, rule_type, unit, amount_cents, starts_on, ends_on, priority) values ($1, ''seasonal'', $2, $3, $4, $5, 10)'
        using p.space_id, coalesce(p.payload ->> 'unit', 'night'), (p.payload ->> 'new_cents')::bigint, (p.payload ->> 'starts_on')::date, (p.payload ->> 'ends_on')::date;
      res := jsonb_build_object('stored', true, 'note', 'Price saved in Everyspace. Change it on each site too: Everyspace cannot change prices on other sites.');
    end if;
  elsif p.action = 'cleaning_task' then
    if to_regclass('public.maintenance_tasks') is null or not public.owns_space(p.space_id) then res := jsonb_build_object('stored', false, 'note', 'Noted here only.');
    else
      execute 'insert into public.maintenance_tasks (property_id, space_id, kind, title, due_at) select s.property_id, s.id, ''turnover'', $2, $3 from public.spaces s where s.id = $1'
        using p.space_id, left(coalesce(p.payload ->> 'title', 'Turnover clean'), 120), (p.payload ->> 'due_at')::timestamptz;
      res := jsonb_build_object('stored', true, 'note', 'Task added. Nobody was contacted.');
    end if;
  end if;
  update public.agent_proposals set status = case when ok then 'executed' else 'failed' end, executed_at = now(), result = res where id = p.id;
  perform public.agent_log(p.host_id, p.id, p_actor, case when ok then 'executed' else 'failed' end, res);
  return case when ok then 'executed' else 'failed' end;
end $$;

-- ---------------------------------------------------------------- the queue
create function public.agent_expire() returns int language sql security definer set search_path = '' as $$
  with x as (update public.agent_proposals set status = 'expired' where host_id = auth.uid() and status = 'pending' and expires_at <= now() returning id, host_id)
  , l as (insert into public.agent_audit_log (host_id, proposal_id, actor, event) select host_id, id, 'system', 'expired' from x returning 1)
  select count(*)::int from x
$$;

create function public.agent_propose(p_action text, p_space uuid, p_payload jsonb, p_reason text, p_figures jsonb default '{}'::jsonb, p_key text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); who text := public.agent_actor(); st public.agent_settings; perm public.agent_permissions;
  lvl text; amount bigint; pct numeric; new_id uuid; within boolean := true; v_status text;
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select * into st from public.agent_settings where host_id = uid;
  if not coalesce(st.enabled, false) then raise exception 'The AI manager is off.' using errcode = 'P0001', hint = 'manager_off'; end if;
  if p_space is not null and not public.owns_space(p_space) then raise exception 'Space not found.' using errcode = '42501'; end if;
  perform public.agent_expire();
  if p_key is not null and exists (select 1 from public.agent_proposals where host_id = uid and dedupe_key = p_key and status in ('pending', 'approved', 'executed', 'rejected', 'blocked')) then
    return jsonb_build_object('status', 'duplicate');
  end if;
  select * into perm from public.agent_permissions where host_id = uid and action = p_action;
  lvl := coalesce(perm.level, public.agent_default_level(p_action));
  amount := nullif(p_payload ->> 'amount_cents', '')::bigint;
  pct := nullif(p_payload ->> 'change_pct', '')::numeric;
  if lvl = 'allowed' then
    if p_action = 'spend_money' then within := amount is not null and perm.limit_cents is not null and amount <= perm.limit_cents;
    elsif p_action = 'price_change' then within := pct is not null and (perm.limit_pct is null or abs(pct) <= perm.limit_pct);
    end if;
  end if;
  v_status := case when lvl = 'never' then 'blocked' when lvl = 'allowed' and within then 'approved' else 'pending' end;
  insert into public.agent_proposals (host_id, space_id, action, dedupe_key, payload, figures, reason, status, created_by, decided_by, decided_at)
  values (uid, p_space, p_action, p_key, coalesce(p_payload, '{}'::jsonb), coalesce(p_figures, '{}'::jsonb), p_reason, v_status,
          case when who = 'agent' then 'agent' else 'rules' end, case when v_status = 'approved' then 'policy' end, case when v_status = 'approved' then now() end)
  returning id into new_id;
  perform public.agent_log(uid, new_id, who, 'proposed', jsonb_build_object('action', p_action, 'level', lvl, 'within_limit', within));
  if v_status = 'blocked' then perform public.agent_log(uid, new_id, 'system', 'blocked_by_permission', jsonb_build_object('action', p_action));
  elsif v_status = 'approved' then perform public.agent_log(uid, new_id, 'system', 'approved_by_policy'); v_status := public.agent_execute(new_id, 'system');
  elsif lvl = 'allowed' then perform public.agent_log(uid, new_id, 'system', 'over_limit_needs_approval'); end if;
  return jsonb_build_object('id', new_id, 'status', v_status);
end $$;

create function public.agent_decide(p_proposal uuid, p_approve boolean) returns text language plpgsql security definer set search_path = '' as $$
declare uid uuid := public.agent_require_host(); p public.agent_proposals;
begin
  perform public.agent_expire();
  select * into p from public.agent_proposals where id = p_proposal and host_id = uid for update;
  if p.id is null then raise exception 'Proposal not found.' using errcode = 'P0002'; end if;
  if p.status = 'expired' then return 'expired'; end if; -- not an error: the expiry above must be kept
  if p.status <> 'pending' then raise exception 'This proposal is % and cannot be decided now.', p.status using errcode = 'P0001'; end if;
  if p_approve and p.action = 'spend_money' and coalesce((select level from public.agent_permissions where host_id = uid and action = 'spend_money'), 'never') = 'never' then
    raise exception 'Spending is set to never.' using errcode = '42501';
  end if;
  update public.agent_proposals set status = case when p_approve then 'approved' else 'rejected' end, decided_by = 'host', decided_at = now() where id = p.id;
  perform public.agent_log(uid, p.id, 'host', case when p_approve then 'approved' else 'rejected' end);
  if p_approve then return public.agent_execute(p.id, 'host'); end if;
  return 'rejected';
end $$;

-- Runs approved proposals that a pause held back (host only, after resuming).
create function public.agent_run_approved() returns int language plpgsql security definer set search_path = '' as $$
declare uid uuid := public.agent_require_host(); r record; n int := 0;
begin
  for r in select id from public.agent_proposals where host_id = uid and status = 'approved' order by created_at loop
    if public.agent_execute(r.id, 'host') in ('executed', 'failed') then n := n + 1; end if;
  end loop;
  return n;
end $$;

revoke execute on function public.agent_execute(uuid, text), public.agent_log(uuid, uuid, text, text, jsonb), public.agent_audit_no_update(), public.agent_require_host() from public, anon, authenticated, service_role;
revoke execute on function public.agent_set_enabled(boolean), public.agent_set_paused(boolean), public.agent_set_permission(text, text, bigint, numeric),
  public.agent_propose(text, uuid, jsonb, text, jsonb, text), public.agent_decide(uuid, boolean), public.agent_expire(), public.agent_run_approved() from public, anon;
grant execute on function public.agent_set_enabled(boolean), public.agent_set_paused(boolean), public.agent_set_permission(text, text, bigint, numeric),
  public.agent_propose(text, uuid, jsonb, text, jsonb, text), public.agent_decide(uuid, boolean), public.agent_expire(), public.agent_run_approved() to authenticated;
revoke execute on function public.agent_actor(), public.agent_default_level(text) from public, anon;
grant execute on function public.agent_actor(), public.agent_default_level(text) to authenticated;
