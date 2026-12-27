begin;

-- A slot belongs to the date, even if the designated owner changes.
-- Never store report contents or a destination in delivery history.
create table public.whatsapp_owner_deliveries (
  local_date date not null,
  job text not null check (job in ('lastWeek', 'month', 'lastMonth', 'alerts')),
  claimed_at timestamptz not null default now(),
  status text not null default 'claimed' check (status in ('claimed', 'sent', 'failed', 'cancelled')),
  primary key (local_date, job)
);

alter table public.whatsapp_owner_deliveries enable row level security;
revoke all on public.whatsapp_owner_deliveries from public, anon, authenticated, service_role;
grant select, insert, update (status) on public.whatsapp_owner_deliveries to service_role;

commit;
