create table if not exists public.qararah365_exchange_rates (
  id uuid primary key default gen_random_uuid(),
  rate_date date not null,
  usd_lyd numeric(14,6) not null check (usd_lyd > 0 and usd_lyd < 1000),
  source text not null check (length(trim(source)) between 2 and 240),
  notes text check (length(notes) <= 1000),
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists qararah365_exchange_rates_day_idx
  on public.qararah365_exchange_rates(rate_date desc, created_at desc);
alter table public.qararah365_exchange_rates enable row level security;
revoke all on public.qararah365_exchange_rates from anon, authenticated;
grant select, insert on public.qararah365_exchange_rates to authenticated;
create policy "Finance reads exchange rates" on public.qararah365_exchange_rates for select to authenticated
using (public.current_user_has_role('admin') or public.current_user_has_role('hr') or public.current_user_has_role('accountant'));
create policy "Finance records exchange rates" on public.qararah365_exchange_rates for insert to authenticated
with check (created_by = auth.uid() and (public.current_user_has_role('admin') or public.current_user_has_role('hr') or public.current_user_has_role('accountant')));
