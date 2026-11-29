-- Buyer pages, gallery and branding (29 Nov 2026). A page keeps, privately, what it is made from: the logo's own copy
-- (in the owner's private models folder) and which renders and films the owner chose for its gallery. Publishing
-- copies them, with any of the owner's own materials the model uses, into the page's public folder; unpublishing
-- removes the public copies. The public read (buyer_page_public) does not return this column.
-- The public "buyer-pages" folder now takes only the kinds of file a page shows (the model, pictures and films).
-- Run once, after 20261129000019_buyer_leads.sql. Safe to run again.
alter table public.buyer_pages add column if not exists assets jsonb not null default '{}'::jsonb;
alter table public.buyer_pages drop constraint if exists buyer_pages_assets_size;
alter table public.buyer_pages add constraint buyer_pages_assets_size check (jsonb_typeof(assets) = 'object' and pg_column_size(assets) <= 64 * 1024);

update storage.buckets set allowed_mime_types = array['model/gltf-binary', 'image/png', 'image/jpeg', 'image/webp', 'video/mp4']
where id = 'buyer-pages';
