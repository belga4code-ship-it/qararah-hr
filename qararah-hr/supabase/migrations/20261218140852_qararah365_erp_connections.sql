-- ERPNext credentials are encrypted by the HR server before insertion.
-- Browser sessions have no direct access to this table.
create table if not exists public.qararah365_erp_connections (
  branch_id text primary key check (branch_id in ('holding', 'gr', 'enbaak', 'tameer', 'sabaa', 'ain_zara', 'wadi_al_rabee')),
  server_url text not null check (length(server_url) between 12 and 300),
  company text not null check (length(company) between 1 and 180),
  encrypted_api_key text not null check (length(encrypted_api_key) between 30 and 1000),
  encrypted_api_secret text not null check (length(encrypted_api_secret) between 30 and 1000),
  updated_at timestamptz not null default now()
);

alter table public.qararah365_erp_connections enable row level security;
revoke all on public.qararah365_erp_connections from public, anon, authenticated;
grant select, insert, update, delete on public.qararah365_erp_connections to service_role;
