-- Buyer pages (29 Nov 2026): a public, one-link 3D sales page made from a model. One page per model.
-- The page's own content (name, contact, setting, materials and light) is kept here; the 3D model is copied into the
-- public "buyer-pages" storage folder only while the page is published, under the page's unguessable slug.
-- Anyone can read a PUBLISHED page through buyer_page_public(slug), which returns only what the page shows:
-- never the owner, the project, the model or anything else.
-- Run once, after 20261124000016_model_cameras.sql. Safe to run again.
create table if not exists public.buyer_pages (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id    uuid not null references public.projects (id) on delete cascade,
  model_id      uuid not null unique references public.building_models (id) on delete cascade,
  slug          text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{7,79}$'),
  settings      jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  scene         jsonb not null default '{}'::jsonb check (jsonb_typeof(scene) = 'object'),
  glb_path      text check (glb_path is null or split_part(glb_path, '/', 1) = slug),
  published     boolean not null default false,
  published_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint buyer_pages_size check (pg_column_size(settings) + pg_column_size(scene) <= 2 * 1024 * 1024)
);
create index if not exists buyer_pages_owner_idx on public.buyer_pages (owner_id);
drop trigger if exists buyer_pages_touch on public.buyer_pages;
create trigger buyer_pages_touch before update on public.buyer_pages for each row execute function public.touch_updated_at();

alter table public.buyer_pages enable row level security;
drop policy if exists "own buyer pages: read" on public.buyer_pages;
drop policy if exists "own buyer pages: create" on public.buyer_pages;
drop policy if exists "own buyer pages: update" on public.buyer_pages;
drop policy if exists "own buyer pages: delete" on public.buyer_pages;
create policy "own buyer pages: read" on public.buyer_pages for select to authenticated using (owner_id = (select auth.uid()));
create policy "own buyer pages: create" on public.buyer_pages for insert to authenticated
  with check (owner_id = (select auth.uid())
              and exists (select 1 from public.building_models m where m.id = model_id and m.owner_id = (select auth.uid()) and m.project_id = buyer_pages.project_id));
create policy "own buyer pages: update" on public.buyer_pages for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "own buyer pages: delete" on public.buyer_pages for delete to authenticated using (owner_id = (select auth.uid()));
revoke all on public.buyer_pages from anon;
grant select, insert, update, delete on public.buyer_pages to authenticated;

-- the public read: a published page's content only
create or replace function public.buyer_page_public(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', p.slug, 'settings', p.settings, 'scene', p.scene, 'glb_path', p.glb_path, 'published_at', p.published_at)
  from public.buyer_pages p
  where p.slug = p_slug and p.published and p.glb_path is not null
  limit 1
$$;
revoke all on function public.buyer_page_public(text) from public;
grant execute on function public.buyer_page_public(text) to anon, authenticated;

-- the public storage folder: anyone with the (unguessable) link can read a published page's model; only the page's
-- owner can put files there or remove them, and only under their own page's slug. Nobody can list the folder.
insert into storage.buckets (id, name, public, file_size_limit)
values ('buyer-pages', 'buyer-pages', true, 157286400)
on conflict (id) do update set public = true;

drop policy if exists "buyer pages: owner reads" on storage.objects;
drop policy if exists "buyer pages: owner uploads" on storage.objects;
drop policy if exists "buyer pages: owner deletes" on storage.objects;
create policy "buyer pages: owner reads" on storage.objects for select to authenticated   -- storage needs it to delete
  using (bucket_id = 'buyer-pages'
         and exists (select 1 from public.buyer_pages p where p.slug = (storage.foldername(name))[1] and p.owner_id = (select auth.uid())));
create policy "buyer pages: owner uploads" on storage.objects for insert to authenticated
  with check (bucket_id = 'buyer-pages'
              and exists (select 1 from public.buyer_pages p where p.slug = (storage.foldername(name))[1] and p.owner_id = (select auth.uid())));
create policy "buyer pages: owner deletes" on storage.objects for delete to authenticated
  using (bucket_id = 'buyer-pages'
         and exists (select 1 from public.buyer_pages p where p.slug = (storage.foldername(name))[1] and p.owner_id = (select auth.uid())));
