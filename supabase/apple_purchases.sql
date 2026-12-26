-- Subtotal Pro bought in the iPhone, iPad and Mac apps, shared with the website.
--
-- Applied to the database on 26 December 2026, and the two functions that use it
-- (apple-sync, apple-notify) are deployed. Apple's notices are pointed at apple-notify for
-- both production and sandbox. Not yet tried with a real App Store test purchase: that
-- waits for the Paid Apps Agreement to become active. Safe to run more than once.
--
-- How it fits together: the app sends Apple's signed purchase records to apple-sync, which
-- checks them and files each purchase against the signed-in account here. An account has
-- Pro while it can read a row for itself in pro_grants, exactly as for a website plan.
-- Apple's own notices (apple-notify) then move the end date on at each renewal and end it
-- after a refund or when the plan stops.

-- Which account each Apple purchase belongs to. Server only: no policy is defined, so
-- signed-in people can neither read nor change it.
create table if not exists public.apple_purchases (
  original_transaction_id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  product_id text not null,
  environment text,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists apple_purchases_user_id_idx on public.apple_purchases (user_id);
alter table public.apple_purchases enable row level security;

-- Notices already handled, so a repeat from Apple is not processed twice. Server only.
create table if not exists public.apple_events (
  id text primary key,
  type text,
  received_at timestamptz not null default now()
);
alter table public.apple_events enable row level security;

grant select, insert, update, delete on public.apple_purchases to service_role;
grant select, insert, update, delete on public.apple_events to service_role;

-- To undo:
--   drop table if exists public.apple_events;
--   drop table if exists public.apple_purchases;
--   delete from public.pro_grants where source = 'apple';
