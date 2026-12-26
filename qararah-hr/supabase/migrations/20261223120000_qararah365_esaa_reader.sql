-- Resolve the authenticated account on every check so unlinking or suspending it revokes access.
create or replace function public.is_qararah365_reader()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from auth.users u
    join public.profiles p on p.id = u.id
    join public.employees e on e.id = p.employee_id
    where u.id = auth.uid()
      and lower(u.email) = 'esaa@qararah.test'
      and e.employee_number = 'HR-EMP-FK-2005'
      and e.status = 'active'
  );
$$;

revoke all on function public.is_qararah365_reader() from public, anon;
grant execute on function public.is_qararah365_reader() to authenticated;

create policy "Esaa reads saved 365 reports" on public.qararah365_report_cache
  for select to authenticated using ((select public.is_qararah365_reader()));
create policy "Esaa reads inventory reports" on public.qararah365_inventory_reports
  for select to authenticated using ((select public.is_qararah365_reader()));
create policy "Esaa reads pricing rates" on public.qararah365_exchange_rates
  for select to authenticated using ((select public.is_qararah365_reader()));
