-- Buyer pages, units (29 Nov 2026): the flats (or shops) of a model, with their floor, bedrooms, size, price and
-- status (available, reserved, sold), edited in the Studio. Private to their owner. A published Buyer page shows them
-- live (no publishing again): buyer_page_public() now adds them, with the price only when the page shows prices and
-- the status only when it shows availability.
-- Run once, after 20261129000017_buyer_pages.sql. Safe to run again.
create table if not exists public.model_units (
  model_id    uuid primary key references public.building_models (id) on delete cascade,
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  units       jsonb not null default '[]'::jsonb check (jsonb_typeof(units) = 'array'),
  updated_at  timestamptz not null default now(),
  constraint model_units_size check (pg_column_size(units) <= 1024 * 1024)
);
drop trigger if exists model_units_touch on public.model_units;
create trigger model_units_touch before update on public.model_units for each row execute function public.touch_updated_at();

alter table public.model_units enable row level security;
drop policy if exists "own model units: read" on public.model_units;
drop policy if exists "own model units: create" on public.model_units;
drop policy if exists "own model units: update" on public.model_units;
drop policy if exists "own model units: delete" on public.model_units;
create policy "own model units: read" on public.model_units for select to authenticated using (owner_id = (select auth.uid()));
create policy "own model units: create" on public.model_units for insert to authenticated
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.building_models m where m.id = model_id and m.owner_id = (select auth.uid())));
create policy "own model units: update" on public.model_units for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "own model units: delete" on public.model_units for delete to authenticated using (owner_id = (select auth.uid()));
revoke all on public.model_units from anon;
grant select, insert, update, delete on public.model_units to authenticated;

-- the public read, now with the units (only what the page shows)
create or replace function public.buyer_page_public(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', p.slug, 'settings', p.settings, 'scene', p.scene, 'glb_path', p.glb_path, 'published_at', p.published_at,
    'units', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'id', x.u ->> 'id', 'name', x.u ->> 'name', 'floor', x.u ->> 'floor', 'bedrooms', x.u -> 'bedrooms', 'area', x.u -> 'area', 'spaces', x.u -> 'spaces',
               'status', case when coalesce((p.settings -> 'show' ->> 'availability')::boolean, true) then x.u ->> 'status' end,
               'price', case when coalesce((p.settings -> 'show' ->> 'prices')::boolean, false) then x.u -> 'price' end)) order by x.n)
      from public.model_units mu, jsonb_array_elements(mu.units) with ordinality as x (u, n)
      where mu.model_id = p.model_id), '[]'::jsonb))
  from public.buyer_pages p
  where p.slug = p_slug and p.published and p.glb_path is not null
  limit 1
$$;
revoke all on function public.buyer_page_public(text) from public;
grant execute on function public.buyer_page_public(text) to anon, authenticated;
