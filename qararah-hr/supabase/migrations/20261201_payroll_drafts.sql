-- Payroll drafts. No money is paid automatically and attendance is not converted
-- into deductions here. Only approved leave/deduction events are imported.

create table if not exists public.payroll_runs (
  id uuid primary key default gen_random_uuid(),
  period_month date not null check (extract(day from period_month) = 1),
  branch_id uuid not null references public.branches(id) on delete restrict,
  status text not null default 'draft' check (status in ('draft', 'approved')),
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  unique (period_month, branch_id),
  check ((status = 'draft' and approved_by is null and approved_at is null) or (status = 'approved' and approved_by is not null and approved_at is not null))
);

create table if not exists public.payroll_items (
  id uuid primary key default gen_random_uuid(),
  payroll_run_id uuid not null references public.payroll_runs(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete restrict,
  employee_number text not null,
  employee_name text not null,
  salary_amount numeric(12,2),
  created_at timestamptz not null default now(),
  unique (payroll_run_id, employee_id),
  check (salary_amount is null or salary_amount >= 0)
);

create table if not exists public.payroll_lines (
  id uuid primary key default gen_random_uuid(),
  payroll_item_id uuid not null references public.payroll_items(id) on delete cascade,
  line_type text not null check (line_type in ('allowance', 'deduction')),
  description text not null check (length(trim(description)) between 2 and 500),
  amount numeric(12,2) not null check (amount > 0 and amount <= 9999999999.99),
  source_event_id uuid references public.hr_events(id) on delete restrict,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);

create unique index if not exists payroll_lines_source_event_unique
  on public.payroll_lines(source_event_id) where source_event_id is not null;
create index if not exists payroll_runs_period_branch_idx on public.payroll_runs(period_month, branch_id);
create index if not exists payroll_items_employee_idx on public.payroll_items(employee_id, payroll_run_id);
create index if not exists payroll_lines_item_idx on public.payroll_lines(payroll_item_id, created_at);

alter table public.payroll_runs enable row level security;
alter table public.payroll_items enable row level security;
alter table public.payroll_lines enable row level security;

create or replace function public.can_manage_payroll(p_branch_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select auth.uid() is not null and p_branch_id is not null and (
    public.current_user_has_role('admin')
    or public.current_user_has_role('hr')
    or (public.current_user_has_role('branch_manager') and public.current_branch_id() = p_branch_id)
  )
$$;
revoke all on function public.can_manage_payroll(uuid) from public;
grant execute on function public.can_manage_payroll(uuid) to authenticated;

drop policy if exists "Payroll managers read scoped runs" on public.payroll_runs;
create policy "Payroll managers read scoped runs" on public.payroll_runs
for select to authenticated using (public.can_manage_payroll(branch_id));
drop policy if exists "Payroll managers read scoped items" on public.payroll_items;
create policy "Payroll managers read scoped items" on public.payroll_items
for select to authenticated using (exists (
  select 1 from public.payroll_runs r where r.id = payroll_run_id and public.can_manage_payroll(r.branch_id)
));
drop policy if exists "Payroll managers read scoped lines" on public.payroll_lines;
create policy "Payroll managers read scoped lines" on public.payroll_lines
for select to authenticated using (exists (
  select 1 from public.payroll_items i join public.payroll_runs r on r.id = i.payroll_run_id
  where i.id = payroll_item_id and public.can_manage_payroll(r.branch_id)
));
revoke all on public.payroll_runs, public.payroll_items, public.payroll_lines from anon, authenticated;
grant select on public.payroll_runs, public.payroll_items, public.payroll_lines to authenticated;

create or replace function public.create_payroll_draft(p_period_month date, p_branch_id uuid)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  v_run public.payroll_runs%rowtype;
  v_created boolean := false;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  if p_period_month is null or extract(day from p_period_month) <> 1 then raise exception 'Choose the first day of the payroll month'; end if;
  if not public.can_manage_payroll(p_branch_id) then raise exception 'You can manage payroll only for your assigned branch'; end if;
  insert into public.payroll_runs(period_month, branch_id, status, created_by)
  values (p_period_month, p_branch_id, 'draft', auth.uid())
  on conflict (period_month, branch_id) do nothing;
  v_created := found;
  select * into v_run from public.payroll_runs where period_month = p_period_month and branch_id = p_branch_id for update;
  if not found then raise exception 'Could not create payroll draft'; end if;
  if v_run.status <> 'draft' then raise exception 'This payroll month is already approved'; end if;

  insert into public.payroll_items(payroll_run_id, employee_id, employee_number, employee_name, salary_amount)
  select v_run.id, e.id, e.employee_number, coalesce(nullif(trim(e.full_name), ''), trim(concat_ws(' ', e.first_name, e.last_name))),
    case when ep.salary_amount >= 0 then ep.salary_amount else null end
  from public.employees e
  left join public.employee_private ep on ep.employee_id = e.id
  where e.branch_id = p_branch_id and e.status in ('active', 'on_leave')
  on conflict (payroll_run_id, employee_id) do nothing;

  -- Allow HR/branch managers to correct missing employee salaries, then refresh
  -- a still-draft payroll without overwriting any existing salary snapshot.
  update public.payroll_items i set salary_amount = ep.salary_amount
  from public.employee_private ep
  where i.employee_id = ep.employee_id and i.payroll_run_id = v_run.id
    and i.salary_amount is null and ep.salary_amount is not null and ep.salary_amount >= 0;

  -- Approved financial request records for this month are attached once, with
  -- their original event ID retained for traceability.
  insert into public.payroll_lines(payroll_item_id, line_type, description, amount, source_event_id, created_by)
  select i.id, 'deduction',
    case ev.event_type when 'leave' then 'خصم إجازة معتمد · ' || ev.effective_date::text else 'خصم راتب معتمد · ' || ev.effective_date::text end,
    ev.amount, ev.id, auth.uid()
  from public.hr_events ev
  join public.payroll_items i on i.payroll_run_id = v_run.id and i.employee_id = ev.employee_id
  where ev.branch_id = p_branch_id
    and ev.event_type in ('leave', 'deduction') and ev.status = 'approved'
    and ev.effective_date >= p_period_month and ev.effective_date < (p_period_month + interval '1 month')::date
    and ev.amount > 0
  on conflict (source_event_id) where source_event_id is not null do nothing;

  if v_created then
    insert into public.audit_log(entity_table, entity_id, branch_id, action, changed_fields, new_data, actor_id)
    values ('payroll_runs', v_run.id, p_branch_id, 'INSERT', array['period_month','status'], jsonb_build_object('period_month', p_period_month, 'status', 'draft'), auth.uid());
  end if;
  return v_run.id;
end;
$$;
revoke all on function public.create_payroll_draft(date, uuid) from public;
grant execute on function public.create_payroll_draft(date, uuid) to authenticated;

create or replace function public.add_payroll_line(p_payroll_run_id uuid, p_employee_id uuid, p_line_type text, p_description text, p_amount numeric)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  v_run public.payroll_runs%rowtype;
  v_item public.payroll_items%rowtype;
  v_line_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  if p_line_type not in ('allowance','deduction') then raise exception 'Invalid payroll line type'; end if;
  if nullif(trim(p_description), '') is null or length(trim(p_description)) > 500 then raise exception 'Enter a clear reason for the adjustment'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 9999999999.99 then raise exception 'Enter a valid positive amount in LYD'; end if;
  select * into v_run from public.payroll_runs where id = p_payroll_run_id for update;
  if not found or not public.can_manage_payroll(v_run.branch_id) then raise exception 'Payroll run not found or outside your branch'; end if;
  if v_run.status <> 'draft' then raise exception 'Approved payroll runs cannot be changed'; end if;
  select * into v_item from public.payroll_items where payroll_run_id = v_run.id and employee_id = p_employee_id;
  if not found then raise exception 'Employee is not part of this payroll run'; end if;
  insert into public.payroll_lines(payroll_item_id, line_type, description, amount, created_by)
  values (v_item.id, p_line_type, trim(p_description), round(p_amount, 2), auth.uid()) returning id into v_line_id;
  insert into public.audit_log(entity_table, entity_id, employee_id, branch_id, action, changed_fields, new_data, actor_id)
  values ('payroll_lines', v_line_id, p_employee_id, v_run.branch_id, 'INSERT', array['line_type','description','amount'], jsonb_build_object('line_type',p_line_type,'description',trim(p_description),'currency','LYD'), auth.uid());
  return v_line_id;
end;
$$;
revoke all on function public.add_payroll_line(uuid, uuid, text, text, numeric) from public;
grant execute on function public.add_payroll_line(uuid, uuid, text, text, numeric) to authenticated;

create or replace function public.remove_payroll_line(p_payroll_line_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_line public.payroll_lines%rowtype;
  v_item public.payroll_items%rowtype;
  v_run public.payroll_runs%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select * into v_line from public.payroll_lines where id = p_payroll_line_id for update;
  if not found then raise exception 'Payroll line not found'; end if;
  if v_line.source_event_id is not null then raise exception 'Approved request deductions cannot be removed from payroll'; end if;
  select * into v_item from public.payroll_items where id = v_line.payroll_item_id;
  select * into v_run from public.payroll_runs where id = v_item.payroll_run_id for update;
  if not found or v_run.status <> 'draft' or not public.can_manage_payroll(v_run.branch_id) then raise exception 'The payroll run is approved or outside your branch'; end if;
  delete from public.payroll_lines where id = v_line.id;
  insert into public.audit_log(entity_table, entity_id, employee_id, branch_id, action, changed_fields, old_data, actor_id)
  values ('payroll_lines', v_line.id, v_item.employee_id, v_run.branch_id, 'DELETE', array['line_type','description','amount'], jsonb_build_object('line_type',v_line.line_type,'description',v_line.description,'currency','LYD'), auth.uid());
end;
$$;
revoke all on function public.remove_payroll_line(uuid) from public;
grant execute on function public.remove_payroll_line(uuid) to authenticated;

create or replace function public.approve_payroll_run(p_payroll_run_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_run public.payroll_runs%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select * into v_run from public.payroll_runs where id = p_payroll_run_id for update;
  if not found or not public.can_manage_payroll(v_run.branch_id) then raise exception 'Payroll run not found or outside your branch'; end if;
  if v_run.status <> 'draft' then raise exception 'Payroll run is already approved'; end if;
  if not exists (select 1 from public.payroll_items where payroll_run_id = v_run.id) then raise exception 'Add employees to this payroll run before approval'; end if;
  if exists (select 1 from public.payroll_items where payroll_run_id = v_run.id and salary_amount is null) then raise exception 'Complete the registered salary for every employee before approval'; end if;
  update public.payroll_runs set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = v_run.id;
  insert into public.audit_log(entity_table, entity_id, branch_id, action, changed_fields, old_data, new_data, actor_id)
  values ('payroll_runs', v_run.id, v_run.branch_id, 'UPDATE', array['status','approved_by','approved_at'], jsonb_build_object('status','draft'), jsonb_build_object('status','approved'), auth.uid());
end;
$$;
revoke all on function public.approve_payroll_run(uuid) from public;
grant execute on function public.approve_payroll_run(uuid) to authenticated;
