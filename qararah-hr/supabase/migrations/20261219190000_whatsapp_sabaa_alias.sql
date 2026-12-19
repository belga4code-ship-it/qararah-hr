-- Add a short alias for the existing Sabaa report and grant it to current users of that report.
insert into public.whatsapp_report_commands (phrase, report_key, branch_id, enabled, format)
values ('تقرير السبعة', 'branch_manager', 'sabaa', true, 'text')
on conflict (phrase) do update set report_key = excluded.report_key, branch_id = excluded.branch_id,
  enabled = excluded.enabled, format = excluded.format;

update public.whatsapp_report_users
set allowed_commands = array_append(allowed_commands, 'تقرير السبعة')
where enabled = true and branch_id in ('sabaa', 'holding')
  and 'تقرير مدير فرع السبعة' = any(allowed_commands)
  and not ('تقرير السبعة' = any(allowed_commands));
