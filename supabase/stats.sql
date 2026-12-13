-- Usage stats for the owner: visit counts, sign-ups and active users.
-- Run once in Supabase (SQL Editor > New query > Run) AFTER schema.sql.
-- Safe to run again. It only adds things; it changes no existing data.
--
-- Privacy: visits are a plain tally per day (no cookies, no IP address, nothing
-- that identifies a person). "Last active" is a date, no time, on the person's own
-- profile. Only the owner's account can read the numbers, through get_stats().

-- 1. Visit tally: one row per day, counting how often the Subtotal page loads.
create table if not exists public.page_views (
  day date primary key,
  views integer not null default 0 check (views >= 0)
);
alter table public.page_views enable row level security;
-- No policies and no grants: nobody reads or writes the table directly.
revoke all on public.page_views from anon, authenticated;

create or replace function public.count_visit()
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.page_views (day, views)
  values ((now() at time zone 'utc')::date, 1)
  on conflict (day) do update
    set views = least(public.page_views.views + 1, 1000000);  -- abuse cap
$$;
revoke execute on function public.count_visit() from public;
grant execute on function public.count_visit() to anon, authenticated;

-- 2. Last active: the date someone last opened the app while signed in.
alter table public.profiles add column if not exists last_seen date;

create or replace function public.mark_seen()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.profiles
     set last_seen = (now() at time zone 'utc')::date
   where id = auth.uid()
     and last_seen is distinct from (now() at time zone 'utc')::date;
$$;
revoke execute on function public.mark_seen() from public, anon;
grant execute on function public.mark_seen() to authenticated;

-- 3. The owner's numbers. Anyone else gets an error and sees nothing.
-- The owner is recognised by their confirmed email; their own account is left out
-- of the user counts so the numbers show real customers only.
create or replace function public.get_stats()
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  owner_email constant text := 'joshuadsouza069@gmail.com';
  today date := (now() at time zone 'utc')::date;
  result json;
begin
  if not exists (
    select 1 from auth.users
     where id = auth.uid()
       and lower(email) = owner_email
       and email_confirmed_at is not null
  ) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  with people as (
    select u.id, u.created_at::date as joined, u.email_confirmed_at is not null as confirmed, p.last_seen
      from auth.users u
      left join public.profiles p on p.id = u.id
     where lower(coalesce(u.email, '')) <> owner_email
  ),
  subs as (
    select s.user_id, count(*) as n
      from public.subscriptions s
      join people on people.id = s.user_id
     group by s.user_id
  ),
  days as (
    select generate_series(today - 29, today, interval '1 day')::date as day
  )
  select json_build_object(
    'today', today,
    'visits', json_build_object(
      'today', coalesce((select views from public.page_views where day = today), 0),
      'd7',    coalesce((select sum(views) from public.page_views where day > today - 7), 0),
      'd30',   coalesce((select sum(views) from public.page_views where day > today - 30), 0),
      'all',   coalesce((select sum(views) from public.page_views), 0),
      'since', (select min(day) from public.page_views)
    ),
    'accounts', json_build_object(
      'all',       (select count(*) from people),
      'confirmed', (select count(*) from people where confirmed),
      'd7',        (select count(*) from people where joined > today - 7),
      'd30',       (select count(*) from people where joined > today - 30)
    ),
    'active', json_build_object(
      'today', (select count(*) from people where last_seen = today),
      'd7',    (select count(*) from people where last_seen > today - 7),
      'd30',   (select count(*) from people where last_seen > today - 30)
    ),
    'usage', json_build_object(
      'with_subs',  (select count(*) from subs),
      'subs',       coalesce((select sum(n) from subs), 0),
      'avg',        coalesce((select round(avg(n), 1) from subs), 0)
    ),
    'daily', (
      select json_agg(json_build_object(
               'day', d.day,
               'visits', coalesce(v.views, 0),
               'signups', (select count(*) from people where joined = d.day)
             ) order by d.day)
        from days d
        left join public.page_views v on v.day = d.day
    )
  ) into result;

  return result;
end;
$$;
revoke execute on function public.get_stats() from public, anon;
grant execute on function public.get_stats() to authenticated;

-- 4. The owner's list of accounts, for support: name, email, sign-up date,
-- confirmed or not, last active date and HOW MANY subscriptions (never which ones).
-- Anyone else gets an error and sees nothing.
create or replace function public.get_accounts()
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  owner_email constant text := 'joshuadsouza069@gmail.com';
begin
  if not exists (
    select 1 from auth.users
     where id = auth.uid()
       and lower(email) = owner_email
       and email_confirmed_at is not null
  ) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  return coalesce((
    select json_agg(a order by a.joined desc)
      from (
        select coalesce(p.name, '') as name,
               u.email,
               u.created_at as joined,
               u.email_confirmed_at is not null as confirmed,
               p.last_seen,
               (select count(*) from public.subscriptions s where s.user_id = u.id) as subs
          from auth.users u
          left join public.profiles p on p.id = u.id
         where lower(coalesce(u.email, '')) <> owner_email
         order by u.created_at desc
         limit 500
      ) a
  ), '[]'::json);
end;
$$;
revoke execute on function public.get_accounts() from public, anon;
grant execute on function public.get_accounts() to authenticated;
