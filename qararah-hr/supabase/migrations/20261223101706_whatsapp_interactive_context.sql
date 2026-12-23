create table if not exists public.whatsapp_report_contexts (
  sender text primary key,
  command_phrase text not null,
  branch_id text not null,
  from_date date not null,
  as_of date not null,
  groups jsonb not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index if not exists whatsapp_report_contexts_expiry_idx on public.whatsapp_report_contexts(expires_at);
alter table public.whatsapp_report_contexts enable row level security;
revoke all on public.whatsapp_report_contexts from public, anon, authenticated;
grant all on public.whatsapp_report_contexts to service_role;
