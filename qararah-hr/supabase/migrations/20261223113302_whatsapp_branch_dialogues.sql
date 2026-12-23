create table if not exists public.whatsapp_branch_dialogues (
  sender text primary key,
  report_key text not null,
  request_text text not null,
  state text not null check (state in ('pending', 'processing', 'ready')),
  nonce uuid not null default gen_random_uuid(),
  branch_ids text[] not null default '{}',
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index if not exists whatsapp_branch_dialogues_expiry_idx on public.whatsapp_branch_dialogues(expires_at);
alter table public.whatsapp_branch_dialogues enable row level security;
revoke all on public.whatsapp_branch_dialogues from public, anon, authenticated;
grant all on public.whatsapp_branch_dialogues to service_role;
