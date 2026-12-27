begin;
-- UTC quarter-hour numbers keep ordering independent of server time zones.
create table public.whatsapp_branch_checks (
  branch_id text not null,
  slot bigint not null,
  ok boolean,
  latency_ms integer not null check (latency_ms >= 0),
  issue text not null,
  last_success bigint,
  incident bigint,
  primary key (branch_id,slot)
);
create table public.whatsapp_branch_notices (
  branch_id text not null,
  incident bigint not null,
  recipient uuid not null references public.whatsapp_report_users(id) on delete cascade,
  event text not null check (event in ('down','up')),
  status text not null default 'claimed' check (status in ('claimed','sent','failed','cancelled')),
  created_at timestamptz not null default now(),
  primary key (branch_id,incident,recipient,event)
);
alter table public.whatsapp_branch_checks enable row level security;
alter table public.whatsapp_branch_notices enable row level security;
revoke all on public.whatsapp_branch_checks, public.whatsapp_branch_notices from public,anon,authenticated,service_role;
grant select,insert on public.whatsapp_branch_checks to service_role;
grant select,insert,update(status) on public.whatsapp_branch_notices to service_role;
commit;
