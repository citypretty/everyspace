-- A private place for hosts' receipts (photos and the details read from them). Nothing in it is public.
-- Every file lives under a folder named after its owner's user id, and each host can reach only their own folder.
-- Applied to the live project on 2026-12-01 with the owner's approval ("that's fine to build the new private storage bucket").
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 3145728, array['image/jpeg', 'application/json'])
on conflict (id) do nothing;

create policy "receipts: a host reads their own files" on storage.objects
  for select to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "receipts: a host adds files to their own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "receipts: a host changes their own files" on storage.objects
  for update to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "receipts: a host removes their own files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);
