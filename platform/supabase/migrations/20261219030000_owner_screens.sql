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

-- The same function as in 20261219010000_ai_manager.sql, with two changes: an approved reply draft is saved as a draft in the
-- Inbox (attached to the guest message it answers), and a price the manager stores is marked set_by = 'manager'.
create or replace function public.agent_execute(p_id uuid, p_actor text) returns text language plpgsql security definer set search_path = '' as $$
declare p public.agent_proposals; st public.agent_settings; res jsonb; ok boolean := true; h record; m record;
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
    where c.id = nullif(p.payload ->> 'message_id', '')::uuid and c.direction = 'inbound' and c.space_id is not null and public.owns_space(c.space_id);
    if m.id is null then
      res := jsonb_build_object('draft', p.payload ->> 'text', 'sent', false, 'note', 'Kept with this suggestion only: the guest message was not found. Nothing was sent.');
    else
      insert into public.communications (org_id, space_id, channel_key, direction, body, status, reply_to, source)
      values (m.org_id, m.space_id, m.channel_key, 'outbound', left(coalesce(p.payload ->> 'text', ''), 20000), 'draft', m.id, 'manual');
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
    if not public.owns_space(p.space_id) then ok := false; res := jsonb_build_object('note', 'That space is not this host''s.');
    else
      insert into public.pricing_rules (space_id, rule_type, unit, amount_cents, starts_on, ends_on, priority, set_by)
      values (p.space_id, 'seasonal', coalesce(p.payload ->> 'unit', 'night'), (p.payload ->> 'new_cents')::bigint,
              (p.payload ->> 'starts_on')::date, (p.payload ->> 'ends_on')::date, 10, 'manager');
      res := jsonb_build_object('stored', true, 'note', 'Price saved in Everyspace. Change it on each site too: Everyspace cannot change prices on other sites.');
    end if;
  elsif p.action = 'cleaning_task' then
    if not public.owns_space(p.space_id) then res := jsonb_build_object('stored', false, 'note', 'Noted here only.');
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
