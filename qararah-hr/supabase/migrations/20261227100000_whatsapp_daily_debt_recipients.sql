begin;

create table public.whatsapp_daily_debt_recipients (
  user_id uuid primary key references public.whatsapp_report_users (id),
  phone text not null unique check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  enabled boolean not null default false,
  starts_on date not null
);

alter table public.whatsapp_daily_debt_recipients enable row level security;
revoke all on public.whatsapp_daily_debt_recipients from public, anon, authenticated;
grant select, insert, update on public.whatsapp_daily_debt_recipients to service_role;

commit;
