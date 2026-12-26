-- Subtotal Pro paid on the website (Stripe), shared with the apps.
--
-- APPLIED to the live database on 26 December 2026. It is safe to run more than
-- once. To undo it, see the bottom of this file.
--
-- How it fits together: an account has Pro while it can read a row for itself in
-- pro_grants. The apps and the website already ask exactly that question, so none
-- of them need to change. Stripe's webhook (supabase/functions/stripe-webhook)
-- adds the row when a plan starts, moves its end date on at each renewal, and
-- removes it when the plan ends. Hand-made grants (the owner's) have no end date.

-- 1. A grant can now say where it came from and when it ends.
alter table public.pro_grants add column if not exists source text not null default 'manual'
  check (source in ('manual', 'stripe', 'apple'));
alter table public.pro_grants add column if not exists plan text;
alter table public.pro_grants add column if not exists expires_at timestamptz;

-- An ended grant is invisible to its account, so Pro stops by itself even if the
-- webhook that should have removed the row never arrived.
drop policy if exists "read own grant" on public.pro_grants;
create policy "read own grant" on public.pro_grants
  for select to authenticated
  using (user_id = (select auth.uid()) and (expires_at is null or expires_at > now()));

-- 2. Which Stripe customer belongs to which account. Server only: no policy is
-- created, so the website and apps can neither read nor change it.
create table if not exists public.stripe_customers (
  user_id uuid primary key references auth.users (id) on delete cascade,
  customer_id text not null unique,
  subscription_id text,
  status text,
  had_trial boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.stripe_customers enable row level security;
revoke all on public.stripe_customers from anon, authenticated;

-- 3. Webhook events already handled, so a repeated delivery is ignored. Server only.
create table if not exists public.stripe_events (
  id text primary key,
  type text not null,
  received_at timestamptz not null default now()
);
alter table public.stripe_events enable row level security;
revoke all on public.stripe_events from anon, authenticated;

-- 4. The free limit, enforced by the database as well as by the screens: an
-- account without Pro cannot add a sixth subscription. Anything it already has
-- stays; only adding is refused. The number matches FREE_LIMIT in index.html and
-- FreePlan.subscriptionLimit in the apps.
create or replace function public.enforce_free_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.subscriptions s where s.user_id = new.user_id) >= 5
     and not exists (
       select 1 from public.pro_grants g
       where g.user_id = new.user_id and (g.expires_at is null or g.expires_at > now())
     )
  then
    raise exception 'The free plan tracks 5 subscriptions' using errcode = 'P0001', hint = 'free_limit';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_free_limit() from public, anon, authenticated;

drop trigger if exists subscriptions_free_limit on public.subscriptions;
create trigger subscriptions_free_limit
  before insert on public.subscriptions
  for each row execute function public.enforce_free_limit();

-- 5. Deleting an account. The website and the apps end a website plan first (the
-- stripe-cancel function) and then call this. As a second lock, this refuses to
-- delete while a website plan is still running, so no version of any app can leave
-- someone paying for an account that no longer exists.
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
  if exists (
    select 1 from public.stripe_customers c
    where c.user_id = uid and c.status in ('trialing', 'active', 'past_due', 'unpaid', 'incomplete', 'paused')
  ) then
    raise exception 'Cancel your Subtotal Pro plan first' using errcode = 'P0001', hint = 'plan_running';
  end if;
  delete from auth.users where id = uid;
end;
$$;
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- The server functions (checkout, portal, cancel and the webhook) work as the
-- service role, which needs to be allowed onto the tables they keep.
grant select, insert, update, delete on public.stripe_customers to service_role;
grant select, insert, update, delete on public.stripe_events to service_role;
grant select, insert, update, delete on public.pro_grants to service_role;

-- To undo all of the above:
--   (and run the delete_my_account definition from supabase/schema.sql again)
--   drop trigger if exists subscriptions_free_limit on public.subscriptions;
--   drop function if exists public.enforce_free_limit();
--   drop table if exists public.stripe_events;
--   drop table if exists public.stripe_customers;
--   drop policy if exists "read own grant" on public.pro_grants;
--   create policy "read own grant" on public.pro_grants for select to authenticated
--     using (user_id = (select auth.uid()));
--   alter table public.pro_grants drop column if exists expires_at, drop column if exists plan, drop column if exists source;
