create table if not exists public.qararah365_inventory_fx_rates (
  month text primary key check (month ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
  lyd_per_usd numeric(12,5) not null check (lyd_per_usd > 0 and lyd_per_usd <= 1000),
  updated_at timestamptz not null default now(),
  updated_by uuid not null references public.profiles(id)
);

alter table public.qararah365_inventory_item_settings
  add column if not exists purchase_month text
  check (purchase_month is null or purchase_month ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$');

alter table public.qararah365_inventory_item_settings alter column origin set default 'imported';
update public.qararah365_inventory_item_settings set origin = 'imported' where origin = 'unknown';

alter table public.qararah365_inventory_fx_rates enable row level security;
revoke all on public.qararah365_inventory_fx_rates from anon, authenticated;
grant select, insert, update on public.qararah365_inventory_fx_rates to authenticated;

drop policy if exists "Belga manages monthly inventory FX rates" on public.qararah365_inventory_fx_rates;
create policy "Belga manages monthly inventory FX rates" on public.qararah365_inventory_fx_rates
  for all to authenticated
  using (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid)
  with check (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid and updated_by = auth.uid());
