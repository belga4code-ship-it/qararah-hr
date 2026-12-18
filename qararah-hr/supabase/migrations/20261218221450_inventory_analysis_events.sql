create or replace function public.log_qararah365_inventory_report_event()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.qararah365_inventory_report_events(report_id, action, actor, details)
    values (new.id, 'extracted', auth.uid(),
      jsonb_build_object('branches', new.branch_ids, 'partial', coalesce((new.report #>> '{summary,partial}')::boolean, true)));
  elsif old.status = 'draft' and new.status = 'approved' then
    insert into public.qararah365_inventory_report_events(report_id, action, actor)
    values (new.id, 'approved', auth.uid());
  end if;
  return new;
end;
$$;
revoke all on function public.log_qararah365_inventory_report_event() from public, anon;
grant execute on function public.log_qararah365_inventory_report_event() to authenticated;

create trigger qararah365_inventory_report_insert_event
after insert on public.qararah365_inventory_reports
for each row execute function public.log_qararah365_inventory_report_event();
create trigger qararah365_inventory_report_approve_event
after update of status on public.qararah365_inventory_reports
for each row execute function public.log_qararah365_inventory_report_event();
