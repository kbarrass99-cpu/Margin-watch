-- A store owner's connection to a supplier account (for now: their AliExpress
-- buyer account through the dropshipping API), used to read what each
-- supplier order actually cost. Tokens are encrypted by the server before
-- they are stored (lib/tokenCrypto.ts). Only the server reads or writes this.

create table if not exists public.supplier_connections (
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('aliexpress_ds')),
  account text,
  access_token text not null,
  refresh_token text,
  expires_at timestamptz not null,
  refresh_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, provider)
);

alter table public.supplier_connections enable row level security;
revoke all on table public.supplier_connections from anon, authenticated;
