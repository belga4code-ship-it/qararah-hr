-- Approval is bound to a particular login and employee, never to an HR role alone.
create table public.qararah365_report_readers (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  login_email text not null,
  employee_number text not null
);
alter table public.qararah365_report_readers enable row level security;
revoke all on public.qararah365_report_readers from public, anon, authenticated;

-- Existing report SELECT policies call this function. Management policies are unchanged.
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
      and e.status = 'active'
      and (
        (lower(u.email) = 'esaa@qararah.test' and e.employee_number = 'HR-EMP-FK-2005')
        or exists (
          select 1 from public.qararah365_report_readers r
          where r.profile_id = p.id and r.employee_id = e.id
            and r.login_email = lower(u.email) and r.employee_number = e.employee_number
        )
      )
  );
$$;
revoke all on function public.is_qararah365_reader() from public, anon;
grant execute on function public.is_qararah365_reader() to authenticated;
