alter table public.whatsapp_report_logs add column if not exists file_delivery jsonb;
create table if not exists public.whatsapp_pdf_retries (
  id uuid primary key default gen_random_uuid(),
  sender text not null,
  command_text text not null,
  report_payload jsonb not null,
  state text not null default 'pending' check (state in ('pending', 'failed')),
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists whatsapp_pdf_retries_sender_created_idx on public.whatsapp_pdf_retries(sender, created_at desc);
create index if not exists whatsapp_pdf_retries_expiry_idx on public.whatsapp_pdf_retries(expires_at);
alter table public.whatsapp_pdf_retries enable row level security;
revoke all on public.whatsapp_pdf_retries from public, anon, authenticated;
grant all on public.whatsapp_pdf_retries to service_role;
