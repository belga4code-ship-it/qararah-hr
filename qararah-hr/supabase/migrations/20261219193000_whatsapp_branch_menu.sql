-- Extend the existing report registry. This does not change the bot's enabled state.
alter table public.whatsapp_report_commands
  drop constraint if exists whatsapp_report_commands_report_key_check;
alter table public.whatsapp_report_commands
  add constraint whatsapp_report_commands_report_key_check
  check (report_key in ('branch_manager', 'stock', 'receivables'));

with branches(branch_id, branch_name) as (
  values ('sabaa', 'السبعة'), ('enbaak', 'انباك'), ('gr', 'الحامية'),
    ('tameer', 'التعمير'), ('ain_zara', 'عين زارا'),
    ('wadi_al_rabee', 'وادي الربيع'), ('holding', 'قرارة القابضة')
), reports(report_key, command_prefix) as (
  values ('branch_manager', 'تقرير'), ('stock', 'مخزون'), ('receivables', 'مديونية')
)
insert into public.whatsapp_report_commands (phrase, report_key, branch_id, enabled, format)
select reports.command_prefix || ' ' || branches.branch_name, reports.report_key,
  branches.branch_id, true, 'text'
from branches cross join reports
on conflict (phrase) do nothing;

-- Keep existing grants and add the new categories only for already authorized users.
update public.whatsapp_report_users u
set allowed_commands = (
  select array_agg(distinct phrase order by phrase)
  from (
    select unnest(u.allowed_commands) as phrase
    union all
    select c.phrase from public.whatsapp_report_commands c
    where c.enabled and c.report_key in ('stock', 'receivables')
      and (u.branch_id = 'holding' or c.branch_id = u.branch_id)
  ) granted
)
where u.enabled and exists (
  select 1 from public.whatsapp_report_commands c
  where c.report_key = 'branch_manager' and c.branch_id = u.branch_id
    and c.phrase = any(u.allowed_commands)
);
