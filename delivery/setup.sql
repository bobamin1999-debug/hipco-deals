-- HIPCO Delivery: database setup. Paste all of this into Supabase -> SQL Editor -> New query -> Run.
-- Same Supabase project as HIPCO Deals, but its own tables: delivery people never see deals data, and deals people
-- don't see delivery data unless they are added here too. Safe to run more than once.

-- 1. Team list -------------------------------------------------------------------------------
create table if not exists public.dlv_members (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  email      text not null,
  name       text not null default '',
  role       text not null check (role in ('editor', 'viewer')),   -- editor: adds orders and moves stages; viewer: looks only
  created_at timestamptz not null default now()
);
alter table public.dlv_members enable row level security;

create or replace function public.dlv_is_member() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.dlv_members where user_id = auth.uid());
$$;
create or replace function public.dlv_is_editor() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.dlv_members where user_id = auth.uid() and role = 'editor');
$$;

drop policy if exists "dlv team sees team" on public.dlv_members;
create policy "dlv team sees team" on public.dlv_members for select to authenticated
  using (user_id = auth.uid() or public.dlv_is_member());          -- names in the order history

-- 2. Orders and settings ----------------------------------------------------------------------
create table if not exists public.dlv_kv (
  col        text not null,                      -- orders, settings
  id         text not null,                      -- e.g. dl01001645, trucks
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (col, id)
);
alter table public.dlv_kv enable row level security;
alter table public.dlv_kv replica identity full;

drop policy if exists "dlv team reads"     on public.dlv_kv;
drop policy if exists "dlv editors add"    on public.dlv_kv;
drop policy if exists "dlv editors change" on public.dlv_kv;
drop policy if exists "dlv editors delete" on public.dlv_kv;
create policy "dlv team reads"     on public.dlv_kv for select to authenticated using (public.dlv_is_member());
create policy "dlv editors add"    on public.dlv_kv for insert to authenticated with check (public.dlv_is_editor());
create policy "dlv editors change" on public.dlv_kv for update to authenticated using (public.dlv_is_editor()) with check (public.dlv_is_editor());
create policy "dlv editors delete" on public.dlv_kv for delete to authenticated using (public.dlv_is_editor());

create or replace function public.dlv_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); new.updated_by = coalesce(auth.uid(), new.updated_by); return new; end $$;
drop trigger if exists dlv_touch on public.dlv_kv;
create trigger dlv_touch before insert or update on public.dlv_kv for each row execute function public.dlv_touch();

create or replace function public.dlv_merge(p_col text, p_id text, p_patch jsonb) returns boolean
  language plpgsql security invoker set search_path = public as $$
declare n int;
begin
  if not public.dlv_is_editor() then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.dlv_kv set data = data || p_patch where col = p_col and id = p_id;
  get diagnostics n = row_count;
  return n > 0;
end $$;

grant select on public.dlv_members to authenticated;
grant select, insert, update, delete on public.dlv_kv to authenticated;
revoke all on public.dlv_kv, public.dlv_members from anon;
revoke execute on function public.dlv_merge(text, text, jsonb) from anon;
grant execute on function public.dlv_merge(text, text, jsonb) to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.dlv_kv;
exception when duplicate_object then null; end $$;

-- 3. Client tracking page ------------------------------------------------------------------------
-- Each order carries a sealed copy of what its client may see (encrypted with the client's tracking code in the app).
-- This table keeps only those sealed copies; the public page can fetch one by its id and nothing else.
-- It updates the moment an order changes, so clients see changes instantly.
create table if not exists public.dlv_track (
  id         text primary key,
  iv         text not null,
  ct         text not null,
  order_id   text not null,
  updated_at timestamptz not null default now()
);
alter table public.dlv_track enable row level security;           -- no policies: nobody reads it directly
revoke all on public.dlv_track from anon, authenticated;

create or replace function public.dlv_track_sync() returns trigger
  language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.col, old.col) <> 'orders' then return null; end if;
  if tg_op in ('UPDATE', 'DELETE') then delete from public.dlv_track where order_id = old.id; end if;
  if tg_op in ('INSERT', 'UPDATE') and new.data ? 'trk' and (new.data->'trk'->>'id') is not null then
    insert into public.dlv_track (id, iv, ct, order_id, updated_at)
    values (new.data->'trk'->>'id', new.data->'trk'->>'iv', new.data->'trk'->>'ct', new.id, now())
    on conflict (id) do update set iv = excluded.iv, ct = excluded.ct, order_id = excluded.order_id, updated_at = now();
  end if;
  return null;
end $$;
drop trigger if exists dlv_track_sync on public.dlv_kv;
create trigger dlv_track_sync after insert or update or delete on public.dlv_kv for each row execute function public.dlv_track_sync();

create or replace function public.dlv_track_get(p_id text) returns jsonb
  language sql stable security definer set search_path = public as $$
  select jsonb_build_object('iv', iv, 'ct', ct, 'at', updated_at) from public.dlv_track where id = p_id and length(p_id) = 24;
$$;
revoke all on function public.dlv_track_get(text) from public;
grant execute on function public.dlv_track_get(text) to anon, authenticated;

-- 4. Proof-of-delivery photos: private bucket, 10 MB per photo ---------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dlv-files', 'dlv-files', false, 10485760, array['image/png','image/jpeg','image/webp','image/gif'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "dlv team reads photos"     on storage.objects;
drop policy if exists "dlv editors upload photos" on storage.objects;
create policy "dlv team reads photos"     on storage.objects for select to authenticated using (bucket_id = 'dlv-files' and public.dlv_is_member());
create policy "dlv editors upload photos" on storage.objects for insert to authenticated with check (bucket_id = 'dlv-files' and public.dlv_is_editor());

-- 5. Add people (after each person has a login: Authentication -> Users -> Add user, or Invite user) ------
-- One line per person: their login email, a short name for the history, and 'editor' or 'viewer'.
-- insert into public.dlv_members (user_id, email, name, role)
--   select id, email, 'Bob', 'editor' from auth.users where email = 'bob@example.com'
--   on conflict (user_id) do update set role = excluded.role, name = excluded.name;
