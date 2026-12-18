create table if not exists public.qararah365_inventory_item_settings (
  branch_id text not null,
  item_code text not null,
  origin text not null default 'unknown' check (origin in ('unknown', 'local', 'imported')),
  dollar_share numeric(6,3) not null default 100 check (dollar_share between 0 and 100),
  updated_at timestamptz not null default now(),
  updated_by uuid not null references public.profiles(id),
  primary key (branch_id, item_code)
);

create table if not exists public.qararah365_inventory_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id),
  branch_ids text[] not null,
  period_from date not null,
  period_to date not null,
  status text not null default 'draft' check (status in ('draft', 'approved')),
  report jsonb not null,
  approved_at timestamptz,
  approved_by uuid references public.profiles(id),
  constraint inventory_report_period check (period_from <= period_to),
  constraint inventory_report_approval check ((status = 'draft' and approved_at is null and approved_by is null)
    or (status = 'approved' and approved_at is not null and approved_by is not null))
);
create index if not exists inventory_reports_created_idx on public.qararah365_inventory_reports(created_at desc);

create table if not exists public.qararah365_inventory_report_events (
  id bigint generated always as identity primary key,
  report_id uuid not null references public.qararah365_inventory_reports(id),
  action text not null check (action in ('extracted', 'approved')),
  acted_at timestamptz not null default now(),
  actor uuid not null references public.profiles(id),
  details jsonb not null default '{}'::jsonb
);

alter table public.qararah365_inventory_item_settings enable row level security;
alter table public.qararah365_inventory_reports enable row level security;
alter table public.qararah365_inventory_report_events enable row level security;

revoke all on public.qararah365_inventory_item_settings from anon, authenticated;
revoke all on public.qararah365_inventory_reports from anon, authenticated;
revoke all on public.qararah365_inventory_report_events from anon, authenticated;
revoke all on sequence public.qararah365_inventory_report_events_id_seq from anon, authenticated;
grant select, insert, update on public.qararah365_inventory_item_settings to authenticated;
grant select, insert on public.qararah365_inventory_reports to authenticated;
grant update (status, approved_at, approved_by) on public.qararah365_inventory_reports to authenticated;
grant select, insert on public.qararah365_inventory_report_events to authenticated;
grant usage, select on sequence public.qararah365_inventory_report_events_id_seq to authenticated;

create policy "Belga manages inventory item settings" on public.qararah365_inventory_item_settings
  for all to authenticated
  using (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid)
  with check (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid and updated_by = auth.uid());
create policy "Belga manages inventory analysis reports" on public.qararah365_inventory_reports
  for all to authenticated
  using (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid)
  with check (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid and created_by = auth.uid()
    and (approved_by is null or approved_by = auth.uid()));
create policy "Belga reads inventory analysis audit" on public.qararah365_inventory_report_events
  for select to authenticated
  using (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid);
create policy "Belga inserts inventory analysis audit" on public.qararah365_inventory_report_events
  for insert to authenticated
  with check (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid and actor = auth.uid());
