-- Require a reviewed attendance/request snapshot before approving a payroll run.
-- This migration does not modify existing payroll or attendance rows.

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
  v_month_end := (v_run.period_month + interval '1 month - 1 day')::date;

  if not exists (select 1 from public.payroll_items where payroll_run_id = v_run.id) then
    raise exception 'Add employees to this payroll run before approval';
  end if;
  if exists (select 1 from public.payroll_items where payroll_run_id = v_run.id and salary_amount is null) then
    raise exception 'Complete the registered salary for every employee before approval';
  end if;
  if exists (
    select 1 from public.payroll_items i
    join public.employees e on e.id = i.employee_id
    where i.payroll_run_id = v_run.id and coalesce(e.attendance_required, true)
      and not exists (
        select 1 from public.attendance_records a
        where a.employee_id = i.employee_id and a.branch_id = v_run.branch_id
          and a.attendance_date >= v_run.period_month and a.attendance_date <= v_month_end
      )
  ) then raise exception 'Import attendance records for every employee before approving payroll'; end if;
  if exists (
    select 1 from public.hr_events ev
    join public.payroll_items i on i.payroll_run_id = v_run.id and i.employee_id = ev.employee_id
    where ev.branch_id = v_run.branch_id and ev.event_type in ('leave','late_permission','permission','mission')
      and ev.status = 'pending' and ev.effective_date <= v_month_end
      and coalesce(ev.end_date, ev.effective_date) >= v_run.period_month
  ) then raise exception 'Resolve pending employee requests before approving payroll'; end if;
  if exists (
    select 1 from public.attendance_records a
    join public.payroll_items i on i.payroll_run_id = v_run.id and i.employee_id = a.employee_id
    where a.branch_id = v_run.branch_id and a.attendance_date >= v_run.period_month
      and a.attendance_date <= v_month_end and a.first_in is null
      and not exists (
        select 1 from public.hr_events ev
        where ev.employee_id = a.employee_id and ev.branch_id = v_run.branch_id
          and ev.event_type in ('leave','mission') and ev.status = 'approved'
          and ev.effective_date <= a.attendance_date and coalesce(ev.end_date, ev.effective_date) >= a.attendance_date
      )
  ) then raise exception 'Review attendance records with a missing entry punch before approving payroll'; end if;
  if exists (
    select 1 from public.attendance_records a
    join public.payroll_items i on i.payroll_run_id = v_run.id and i.employee_id = a.employee_id
    where a.branch_id = v_run.branch_id and a.attendance_date >= v_run.period_month
      and a.attendance_date <= v_month_end and a.first_in is not null
      and a.first_in::time >= time '12:00'
      and not exists (
        select 1 from public.hr_events ev
        where ev.employee_id = a.employee_id and ev.branch_id = v_run.branch_id
          and ev.event_type in ('leave','mission') and ev.status = 'approved'
          and ev.effective_date <= a.attendance_date and coalesce(ev.end_date, ev.effective_date) >= a.attendance_date
      )
  ) then raise exception 'Review attendance entries after noon before approving payroll'; end if;
  if exists (
    select 1 from public.attendance_records a
    join public.payroll_items i on i.payroll_run_id = v_run.id and i.employee_id = a.employee_id
    join public.hr_events ev on ev.employee_id = a.employee_id and ev.branch_id = v_run.branch_id
      and ev.event_type = 'late_permission' and ev.status = 'approved'
      and ev.effective_date <= a.attendance_date and coalesce(ev.end_date, ev.effective_date) >= a.attendance_date
    where a.branch_id = v_run.branch_id and a.attendance_date >= v_run.period_month
      and a.attendance_date <= v_month_end
      and coalesce(ev.details ->> 'requested_time', '') !~ '^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$'
  ) then raise exception 'Review approved late permissions without a valid expected time'; end if;
  if exists (
    select 1 from public.payroll_items i
    left join lateral (
      select
        coalesce(sum(amount) filter (where line_type = 'allowance'), 0) as additions,
        coalesce(sum(amount) filter (where line_type = 'deduction'), 0) as deductions
      from public.payroll_lines l where l.payroll_item_id = i.id
    ) t on true
    where i.payroll_run_id = v_run.id and i.salary_amount + t.additions - t.deductions < 0
  ) then raise exception 'Resolve negative net salary amounts before approval'; end if;

  update public.payroll_runs set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = v_run.id;
  insert into public.audit_log(entity_table, entity_id, branch_id, action, changed_fields, old_data, new_data, actor_id)
  values ('payroll_runs', v_run.id, v_run.branch_id, 'UPDATE', array['status','approved_by','approved_at'], jsonb_build_object('status','draft'), jsonb_build_object('status','approved'), auth.uid());
end;
$$;
revoke all on function public.approve_payroll_run(uuid) from public;
grant execute on function public.approve_payroll_run(uuid) to authenticated;
