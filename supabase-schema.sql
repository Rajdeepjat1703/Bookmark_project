-- Supabase schema for Smart Bookmark app

-- 1) Bookmarks table
create table if not exists public.bookmarks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  title text not null,
  url text not null,
  created_at timestamptz not null default now()
);
 
-- 2) Basic index for faster lookups per user
create index if not exists bookmarks_user_id_created_at_idx
  on public.bookmarks (user_id, created_at desc);

-- 3) Enable Row Level Security so each user only sees their own rows
alter table public.bookmarks enable row level security;

-- 4) Policies

-- A logged-in user can see only their own bookmarks
create policy "Users can view their own bookmarks"
  on public.bookmarks
  for select
  using (auth.uid() = user_id);

-- A logged-in user can insert bookmarks only for themselves
create policy "Users can insert bookmarks for themselves"
  on public.bookmarks
  for insert
  with check (auth.uid() = user_id);

-- A logged-in user can delete their own bookmarks
create policy "Users can delete their own bookmarks"
  on public.bookmarks
  for delete
  using (auth.uid() = user_id);


