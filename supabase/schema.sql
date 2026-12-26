-- Subscription tracker database: run once in Supabase (SQL Editor > New query > Run).
-- Every table uses row level security, so each signed-in person can only ever
-- read or change their own rows. The public "anon" key in index.html is safe to
-- publish because of these rules.

-- Profiles: one per account, created automatically at sign-up.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null default '' check (char_length(name) <= 60),
  currency text not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now()
);

-- Subscriptions: each row belongs to one account.
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  price numeric(10, 2) not null check (price >= 0 and price < 100000),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  cycle text not null check (cycle in ('week', 'month', 'year')),
  category text not null default 'Other' check (char_length(category) <= 40),
  color text not null default '#cfcfcf' check (color ~ '^#[0-9a-fA-F]{6}$'),
  start_date date,
  pay_day smallint check (pay_day between 1 and 31),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists subscriptions_user_id_idx on public.subscriptions (user_id);
-- Billing day (added 2026-12-16): the day of the month a monthly or yearly bill charges on,
-- so a bill on the 31st goes back to the 31st after a shorter month.
alter table public.subscriptions add column if not exists pay_day smallint check (pay_day between 1 and 31);

-- Custom billing period (added 2026-12-26): how many weeks, months or years pass between
-- payments. 1 is the plain weekly, monthly or yearly cycle; 3 with cycle 'month' is every 3 months.
alter table public.subscriptions add column if not exists cycle_count smallint not null default 1 check (cycle_count between 1 and 99);

-- Row level security: owner-only access.
alter table public.profiles enable row level security;
alter table public.subscriptions enable row level security;

drop policy if exists "Own profile: read" on public.profiles;
drop policy if exists "Own profile: update" on public.profiles;
create policy "Own profile: read" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);
create policy "Own profile: update" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

drop policy if exists "Own subscriptions: read" on public.subscriptions;
drop policy if exists "Own subscriptions: add" on public.subscriptions;
drop policy if exists "Own subscriptions: change" on public.subscriptions;
drop policy if exists "Own subscriptions: delete" on public.subscriptions;
create policy "Own subscriptions: read" on public.subscriptions
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Own subscriptions: add" on public.subscriptions
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Own subscriptions: change" on public.subscriptions
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Own subscriptions: delete" on public.subscriptions
  for delete to authenticated using ((select auth.uid()) = user_id);

-- Signed-out visitors get no access at all.
revoke all on public.profiles, public.subscriptions from anon;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.subscriptions to authenticated;

-- Create the profile when someone signs up, from the name and currency they chose.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cur text := upper(coalesce(new.raw_user_meta_data ->> 'currency', 'GBP'));
begin
  if cur !~ '^[A-Z]{3}$' then cur := 'GBP'; end if;
  insert into public.profiles (id, name, currency)
  values (new.id, left(coalesce(new.raw_user_meta_data ->> 'name', ''), 60), cur);
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keep updated_at current, and stop anyone moving a row to another account.
create or replace function public.touch_subscription()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.user_id <> old.user_id then
    raise exception 'A subscription cannot change owner';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists subscriptions_touch on public.subscriptions;
create trigger subscriptions_touch before update on public.subscriptions
  for each row execute function public.touch_subscription();

-- Abuse guard: at most 500 subscriptions per account.
create or replace function public.limit_subscriptions()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.subscriptions where user_id = new.user_id) >= 500 then
    raise exception 'Subscription limit reached';
  end if;
  return new;
end $$;
drop trigger if exists subscriptions_limit on public.subscriptions;
create trigger subscriptions_limit before insert on public.subscriptions
  for each row execute function public.limit_subscriptions();

-- The two trigger functions above run only as triggers: nobody calls them over the API.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.limit_subscriptions() from public, anon, authenticated;

-- Let a signed-in person delete their own account. Their profile and subscriptions
-- go with it (on delete cascade). Nobody can delete anyone else's account.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;
  delete from auth.users where id = uid;
end;
$$;
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Tiny check-in used by the weekly keep-awake job, so the free project isn't paused.
create or replace function public.ping()
returns text
language sql
stable
set search_path = ''
as $$ select 'ok'::text $$;
grant execute on function public.ping() to anon, authenticated;
