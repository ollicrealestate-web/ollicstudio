-- Buyer pages, leads and numbers (29 Nov 2026). A buyer on a published page can ask to inspect the building (or ask a
-- question): name, phone or email, a day to visit, a message and the unit. The lead belongs to the page's owner and
-- only they can read it. Buyers never write to the table: the page posts through buyer_lead_submit(), which checks
-- the page is published, takes the unit's name from the owner's own units, and limits how often one visitor (a hash
-- of their address, never the address) and one page can send. The page's numbers (opened, walked in, WhatsApp,
-- calls, emails, inspections asked for) are counted per day by buyer_page_event(); only the owner reads them.
-- Run once, after 20261129000018_model_units.sql. Safe to run again.
create table if not exists public.buyer_leads (
  id          uuid primary key default gen_random_uuid(),
  page_id     uuid not null references public.buyer_pages (id) on delete cascade,
  owner_id    uuid not null references auth.users (id) on delete cascade,
  kind        text not null default 'inspection' check (kind in ('inspection', 'question')),
  name        text not null check (char_length(name) between 2 and 80),
  phone       text check (char_length(phone) <= 24),
  email       text check (char_length(email) <= 254),
  message     text check (char_length(message) <= 1000),
  unit_id     text check (char_length(unit_id) <= 80),
  unit_name   text check (char_length(unit_name) <= 120),
  visit_date  date,
  status      text not null default 'new' check (status in ('new', 'contacted', 'visited', 'closed')),
  ip_hash     text check (char_length(ip_hash) <= 64),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint buyer_leads_reach check (phone is not null or email is not null)
);
create index if not exists buyer_leads_page on public.buyer_leads (page_id, created_at desc);
create index if not exists buyer_leads_rate on public.buyer_leads (page_id, ip_hash, created_at);
drop trigger if exists buyer_leads_touch on public.buyer_leads;
create trigger buyer_leads_touch before update on public.buyer_leads for each row execute function public.touch_updated_at();

alter table public.buyer_leads enable row level security;
drop policy if exists "own leads: read" on public.buyer_leads;
drop policy if exists "own leads: update" on public.buyer_leads;
drop policy if exists "own leads: delete" on public.buyer_leads;
create policy "own leads: read" on public.buyer_leads for select to authenticated using (owner_id = (select auth.uid()));
create policy "own leads: update" on public.buyer_leads for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "own leads: delete" on public.buyer_leads for delete to authenticated using (owner_id = (select auth.uid()));
revoke all on public.buyer_leads from anon, authenticated;
grant select, delete on public.buyer_leads to authenticated;
grant update (status) on public.buyer_leads to authenticated;      -- the owner changes a lead's status only

-- the page's numbers, per day
create table if not exists public.buyer_page_stats (
  page_id  uuid not null references public.buyer_pages (id) on delete cascade,
  day      date not null,
  kind     text not null check (kind in ('view', 'enter', 'whatsapp', 'call', 'email', 'unit', 'lead')),
  n        integer not null default 0 check (n >= 0),
  primary key (page_id, day, kind)
);
alter table public.buyer_page_stats enable row level security;
drop policy if exists "own page numbers: read" on public.buyer_page_stats;
create policy "own page numbers: read" on public.buyer_page_stats for select to authenticated
  using (exists (select 1 from public.buyer_pages p where p.id = page_id and p.owner_id = (select auth.uid())));
revoke all on public.buyer_page_stats from anon, authenticated;
grant select on public.buyer_page_stats to authenticated;

-- a buyer's request, from the public page (anyone; checked here)
create or replace function public.buyer_lead_submit(p_slug text, p_kind text, p_name text, p_phone text, p_email text, p_message text,
                                                    p_unit_id text, p_visit_date date, p_ip_hash text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  pg public.buyer_pages%rowtype;
  unit_name text;
begin
  select * into pg from public.buyer_pages where slug = p_slug and published and glb_path is not null;
  if not found then return jsonb_build_object('ok', false, 'error', 'gone'); end if;
  -- one visitor: 3 in 10 minutes; one page: 300 a day
  if (select count(*) from public.buyer_leads where page_id = pg.id and ip_hash = p_ip_hash and created_at > now() - interval '10 minutes') >= 3
     or (select count(*) from public.buyer_leads where page_id = pg.id and created_at > now() - interval '1 day') >= 300 then
    return jsonb_build_object('ok', false, 'error', 'rate');
  end if;
  if p_unit_id is not null then
    select u ->> 'name' into unit_name from public.model_units mu, jsonb_array_elements(mu.units) u where mu.model_id = pg.model_id and u ->> 'id' = p_unit_id limit 1;
  end if;
  insert into public.buyer_leads (page_id, owner_id, kind, name, phone, email, message, unit_id, unit_name, visit_date, ip_hash)
  values (pg.id, pg.owner_id, coalesce(p_kind, 'inspection'), btrim(p_name), nullif(btrim(p_phone), ''), nullif(btrim(p_email), ''), nullif(btrim(p_message), ''),
          case when unit_name is null then null else p_unit_id end, unit_name,
          case when p_visit_date between current_date and current_date + 365 then p_visit_date end, p_ip_hash);
  insert into public.buyer_page_stats (page_id, day, kind, n) values (pg.id, current_date, 'lead', 1)
    on conflict (page_id, day, kind) do update set n = public.buyer_page_stats.n + 1;
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.buyer_lead_submit(text, text, text, text, text, text, text, date, text) from public;
grant execute on function public.buyer_lead_submit(text, text, text, text, text, text, text, date, text) to anon, authenticated;

-- one more of something on a published page (opened, walked in, WhatsApp, ...)
create or replace function public.buyer_page_event(p_slug text, p_kind text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare pid uuid;
begin
  if p_kind not in ('view', 'enter', 'whatsapp', 'call', 'email', 'unit') then return false; end if;
  select id into pid from public.buyer_pages where slug = p_slug and published;
  if pid is null then return false; end if;
  insert into public.buyer_page_stats (page_id, day, kind, n) values (pid, current_date, p_kind, 1)
    on conflict (page_id, day, kind) do update set n = public.buyer_page_stats.n + 1;
  return true;
end
$$;
revoke all on function public.buyer_page_event(text, text) from public;
grant execute on function public.buyer_page_event(text, text) to anon, authenticated;
