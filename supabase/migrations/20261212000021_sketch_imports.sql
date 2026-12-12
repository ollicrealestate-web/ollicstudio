-- Ollic Sketch, Import plan (12 Dec 2026): the plans people bring into a sketch (pictures, PDF pages, CAD drawings)
-- are kept in a private storage folder of their own, "sketch-imports", one folder per person and sketch:
-- <owner id>/<sketch id>/<time>-<name>. Only the owner can read, add or remove their files. Nothing here is public.
-- Run once, after 20261129000020_buyer_gallery.sql. Safe to run again.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sketch-imports', 'sketch-imports', false, 52428800,
        array['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'image/vnd.dxf', 'application/dxf', 'text/plain'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "own sketch imports: read" on storage.objects;
drop policy if exists "own sketch imports: upload" on storage.objects;
drop policy if exists "own sketch imports: delete" on storage.objects;
create policy "own sketch imports: read" on storage.objects for select to authenticated
  using (bucket_id = 'sketch-imports' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own sketch imports: upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'sketch-imports' and (storage.foldername(name))[1] = (select auth.uid())::text
              and exists (select 1 from public.sketch_projects s where s.id::text = (storage.foldername(objects.name))[2] and s.owner_id = (select auth.uid())));
create policy "own sketch imports: delete" on storage.objects for delete to authenticated
  using (bucket_id = 'sketch-imports' and (storage.foldername(name))[1] = (select auth.uid())::text);
