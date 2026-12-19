-- Additive WhatsApp reports pilot. Tables are server-only via service role.
create table if not exists public.whatsapp_report_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  phone_number text,
  updated_at timestamptz not null default now()
);
insert into public.whatsapp_report_settings (id) values (true) on conflict do nothing;

create table if not exists public.whatsapp_report_users (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  name text not null,
  employee_id uuid,
  branch_id text not null check (branch_id in ('holding','gr','enbaak','tameer','sabaa','ain_zara','wadi_al_rabee')),
  enabled boolean not null default true,
  allowed_commands text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists public.whatsapp_report_commands (
  id uuid primary key default gen_random_uuid(),
  phrase text not null unique,
  report_key text not null check (report_key = 'branch_manager'),
  branch_id text not null check (branch_id in ('holding','gr','enbaak','tameer','sabaa','ain_zara','wadi_al_rabee')),
  enabled boolean not null default true,
  format text not null default 'text' check (format = 'text')
);
insert into public.whatsapp_report_commands (phrase,report_key,branch_id)
values ('تقرير مدير فرع السبعة','branch_manager','sabaa') on conflict (phrase) do nothing;

create table if not exists public.whatsapp_report_logs (
  id uuid primary key default gen_random_uuid(),
  message_id text unique,
  sender text not null,
  user_name text,
  command_text text not null,
  report_key text,
  branch_id text,
  source text,
  status text not null check (status in ('received','denied','ignored','failed','success')),
  send_status text not null default 'not_sent',
  error text,
  requested_at timestamptz not null default now()
);
create index if not exists whatsapp_report_logs_requested_at_idx on public.whatsapp_report_logs (requested_at desc);

alter table public.whatsapp_report_settings enable row level security;
alter table public.whatsapp_report_users enable row level security;
alter table public.whatsapp_report_commands enable row level security;
alter table public.whatsapp_report_logs enable row level security;
revoke all on public.whatsapp_report_settings, public.whatsapp_report_users, public.whatsapp_report_commands, public.whatsapp_report_logs from anon, authenticated;
