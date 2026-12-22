alter table public.whatsapp_report_commands
  drop constraint if exists whatsapp_report_commands_report_key_check;

alter table public.whatsapp_report_commands
  add constraint whatsapp_report_commands_report_key_check
  check (report_key in ('branch_manager', 'stock', 'receivables', 'sales_today',
    'sales_month', 'stagnant_stock', 'branch_comparison', 'customer_group_sales',
    'customer_group_profit', 'attendance_today'));

do $$
begin
  if exists (select 1 from public.whatsapp_report_commands
    where phrase = 'حضور اليوم' and (report_key <> 'attendance_today' or branch_id <> 'holding')) then
    raise exception 'Attendance command phrase already belongs to a different report';
  end if;
end $$;

insert into public.whatsapp_report_commands (phrase, report_key, branch_id, enabled, format)
values ('حضور اليوم', 'attendance_today', 'holding', true, 'text')
on conflict (phrase) do nothing;

-- Grant the report to enabled management numbers that already have the
-- management-wide branch comparison permission.
update public.whatsapp_report_users
set allowed_commands = array_append(allowed_commands, 'حضور اليوم')
where enabled and branch_id = 'holding'
  and 'مقارنة الفروع' = any(allowed_commands)
  and exists (select 1 from public.whatsapp_report_commands
    where phrase = 'حضور اليوم' and report_key = 'attendance_today' and enabled)
  and not ('حضور اليوم' = any(allowed_commands));
