-- Payroll review surfaces read-only attendance/request context and exposes
-- payroll audit entries only to people who can manage that payroll branch.

drop policy if exists "Payroll managers read payroll audit" on public.audit_log;
create policy "Payroll managers read payroll audit" on public.audit_log
for select to authenticated
using (
  entity_table in ('payroll_runs', 'payroll_items', 'payroll_lines')
  and public.can_manage_payroll(branch_id)
);

create or replace function public.audit_payroll_salary_snapshot_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_branch_id uuid;
begin
  if old.salary_amount is not distinct from new.salary_amount then return new; end if;
  select branch_id into v_branch_id from public.payroll_runs where id = new.payroll_run_id;
  if v_branch_id is null then return new; end if;
  insert into public.audit_log(entity_table, entity_id, employee_id, branch_id, action, changed_fields, old_data, new_data, actor_id)
  values (
    'payroll_items', new.id, new.employee_id, v_branch_id, 'UPDATE', array['salary_amount'],
    jsonb_build_object('salary_amount', old.salary_amount, 'currency', 'LYD'),
    jsonb_build_object('salary_amount', new.salary_amount, 'currency', 'LYD'), auth.uid()
  );
  return new;
end;
$$;
revoke all on function public.audit_payroll_salary_snapshot_changes() from public, anon, authenticated;

drop trigger if exists audit_payroll_salary_snapshot on public.payroll_items;
create trigger audit_payroll_salary_snapshot
after update of salary_amount on public.payroll_items
for each row execute function public.audit_payroll_salary_snapshot_changes();

-- Keep the amount in the audit record so later review can explain the change.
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
  values ('payroll_lines', v_line_id, p_employee_id, v_run.branch_id, 'INSERT', array['line_type','description','amount'],
    jsonb_build_object('line_type',p_line_type,'description',trim(p_description),'amount',round(p_amount,2),'currency','LYD'), auth.uid());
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
  values ('payroll_lines', v_line.id, v_item.employee_id, v_run.branch_id, 'DELETE', array['line_type','description','amount'],
    jsonb_build_object('line_type',v_line.line_type,'description',v_line.description,'amount',v_line.amount,'currency','LYD'), auth.uid());
end;
$$;
revoke all on function public.remove_payroll_line(uuid) from public;
grant execute on function public.remove_payroll_line(uuid) to authenticated;

-- Enforce the same pending-request review on the server-side approval path.
create or replace function public.approve_payroll_run(p_payroll_run_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_run public.payroll_runs%rowtype;
  v_month_end date;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select * into v_run from public.payroll_runs where id = p_payroll_run_id for update;
  if not found or not public.can_manage_payroll(v_run.branch_id) then raise exception 'Payroll run not found or outside your branch'; end if;
  if v_run.status <> 'draft' then raise exception 'Payroll run is already approved'; end if;
  if not exists (select 1 from public.payroll_items where payroll_run_id = v_run.id) then raise exception 'Add employees to this payroll run before approval'; end if;
  if exists (select 1 from public.payroll_items where payroll_run_id = v_run.id and salary_amount is null) then raise exception 'Complete the registered salary for every employee before approval'; end if;
  v_month_end := (v_run.period_month + interval '1 month')::date;
  if exists (
    select 1 from public.hr_events ev
    where ev.branch_id = v_run.branch_id
      and ev.event_type in ('leave', 'deduction') and ev.status = 'pending'
      and ev.effective_date < v_month_end
      and (ev.effective_date >= v_run.period_month or ev.end_date >= v_run.period_month)
  ) then raise exception 'Resolve pending leave or deduction requests before approving payroll'; end if;
  update public.payroll_runs set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = v_run.id;
  insert into public.audit_log(entity_table, entity_id, branch_id, action, changed_fields, old_data, new_data, actor_id)
  values ('payroll_runs', v_run.id, v_run.branch_id, 'UPDATE', array['status','approved_by','approved_at'], jsonb_build_object('status','draft'), jsonb_build_object('status','approved'), auth.uid());
end;
$$;
revoke all on function public.approve_payroll_run(uuid) from public;
grant execute on function public.approve_payroll_run(uuid) to authenticated;
