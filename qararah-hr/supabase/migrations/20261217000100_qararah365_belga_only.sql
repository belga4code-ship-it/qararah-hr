-- Restrict Qararah 365 records to the confirmed Belga account.
drop policy if exists "Finance reads exchange rates" on public.qararah365_exchange_rates;
drop policy if exists "Finance records exchange rates" on public.qararah365_exchange_rates;
drop policy if exists "HR reads 365 followups" on public.qararah365_followups;
drop policy if exists "HR creates 365 followups" on public.qararah365_followups;

create policy "Belga reads exchange rates" on public.qararah365_exchange_rates
  for select to authenticated
  using (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid);
create policy "Belga records exchange rates" on public.qararah365_exchange_rates
  for insert to authenticated
  with check (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid and created_by = auth.uid());
create policy "Belga reads 365 followups" on public.qararah365_followups
  for select to authenticated
  using (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid);
create policy "Belga creates 365 followups" on public.qararah365_followups
  for insert to authenticated
  with check (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid and created_by = auth.uid());
