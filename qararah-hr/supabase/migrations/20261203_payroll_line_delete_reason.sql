-- Require a reason when removing a manual payroll line and include it in audit.
-- No payroll data is changed by this migration.

revoke all on function public.remove_payroll_line(uuid) from public, authenticated;

create or replace function public.remove_payroll_line_with_reason(p_payroll_line_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_line public.payroll_lines%rowtype;
  v_item public.payroll_items%rowtype;
  v_run public.payroll_runs%rowtype;
  v_reason text := trim(coalesce(p_reason, ''));
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  if length(v_reason) < 3 or length(v_reason) > 500 then raise exception 'Enter a clear reason between 3 and 500 characters'; end if;
  select * into v_line from public.payroll_lines where id = p_payroll_line_id for update;
  if not found then raise exception 'Payroll line not found'; end if;
  if v_line.source_event_id is not null then raise exception 'Approved request deductions cannot be removed from payroll'; end if;
  select * into v_item from public.payroll_items where id = v_line.payroll_item_id;
  select * into v_run from public.payroll_runs where id = v_item.payroll_run_id for update;
  if not found or v_run.status <> 'draft' or not public.can_manage_payroll(v_run.branch_id) then
    raise exception 'The payroll run is approved or outside your branch';
  end if;
  delete from public.payroll_lines where id = v_line.id;
  insert into public.audit_log(entity_table, entity_id, employee_id, branch_id, action, changed_fields, old_data, actor_id)
  values ('payroll_lines', v_line.id, v_item.employee_id, v_run.branch_id, 'DELETE', array['line_type','description','amount','delete_reason'],
    jsonb_build_object('line_type',v_line.line_type,'description',v_line.description,'amount',v_line.amount,'currency','LYD','delete_reason',v_reason), auth.uid());
end;
$$;
revoke all on function public.remove_payroll_line_with_reason(uuid, text) from public;
grant execute on function public.remove_payroll_line_with_reason(uuid, text) to authenticated;
