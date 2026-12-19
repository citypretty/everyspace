-- Deleting an account must remove everything in it. The personal organization made at sign-up keeps the host's name and
-- is the home of org-level records (expenses, messages and so on that are not tied to one property), but its
-- created_by is "on delete set null", so it outlived the account. Now it goes with the account, and its records with it.
-- Team organizations are left alone: they may have other members.
create function public.delete_personal_org() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.organizations where kind = 'personal' and created_by = old.id;
  return old;
end $$;
revoke execute on function public.delete_personal_org() from public, anon, authenticated, service_role;
create trigger profiles_delete_personal_org before delete on public.profiles
  for each row execute function public.delete_personal_org();
