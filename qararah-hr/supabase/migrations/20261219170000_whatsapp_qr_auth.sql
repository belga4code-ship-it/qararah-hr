-- Encrypted Baileys session state, accessible only to the server service role.
alter table public.whatsapp_report_settings add column if not exists provider text not null default 'cloud'
  check (provider in ('cloud','qr'));
create table if not exists public.whatsapp_report_auth (
  name text primary key,
  ciphertext text not null,
  updated_at timestamptz not null default now()
);
alter table public.whatsapp_report_auth enable row level security;
revoke all on public.whatsapp_report_auth from anon, authenticated;
