begin;

alter table public.whatsapp_report_users
  add column if not exists greet_summary boolean not null default false;

create table if not exists public.whatsapp_favorites (
  phone text not null,
  slot int not null check (slot between 1 and 8),
  label text not null,
  state jsonb not null,
  primary key (phone, slot)
);

alter table public.whatsapp_favorites enable row level security;
revoke all on public.whatsapp_favorites from public, anon, authenticated;
grant select, insert, update, delete on public.whatsapp_favorites to service_role;

commit;
