-- Run this once in Supabase: SQL Editor > New query > paste > Run.
-- All access goes through the server using the service role key. Row Level Security is ON with NO policies,
-- so the public (anon) and logged-in (authenticated) keys cannot read or write anything here.

create table if not exists kv (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists clients (
  id uuid primary key,
  email text not null unique,
  data jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists invoices (
  id uuid primary key,
  client_id uuid not null,
  status text not null,
  txid_key text unique,            -- lower-cased transaction id; unique so one tx cannot pay twice
  data jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists invoices_status_idx on invoices (status);
create index if not exists invoices_client_idx on invoices (client_id);

create table if not exists withdrawals (
  id uuid primary key,
  client_id uuid not null,
  status text not null,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists withdrawals_status_idx on withdrawals (status);
create index if not exists withdrawals_client_idx on withdrawals (client_id);

create table if not exists refunds (
  id uuid primary key,
  client_id uuid not null,
  status text not null,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists refunds_status_idx on refunds (status);
create index if not exists refunds_client_idx on refunds (client_id);

create table if not exists transactions (
  id uuid primary key,
  data jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  who text,
  action text,
  detail text
);

create table if not exists rate_limits (
  id bigserial primary key,
  key text not null,
  at timestamptz not null default now()
);
create index if not exists rate_limits_key_at_idx on rate_limits (key, at);

-- Lock everything down: RLS on, no policies, no grants for the browser-facing roles.
alter table kv enable row level security;
alter table clients enable row level security;
alter table invoices enable row level security;
alter table withdrawals enable row level security;
alter table refunds enable row level security;
alter table transactions enable row level security;
alter table audit_log enable row level security;
alter table rate_limits enable row level security;
revoke all on kv, clients, invoices, withdrawals, refunds, transactions, audit_log, rate_limits from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- Private bucket for encrypted KYC photos (no public access, no storage policies).
insert into storage.buckets (id, name, public) values ('kyc', 'kyc', false)
on conflict (id) do update set public = false;
