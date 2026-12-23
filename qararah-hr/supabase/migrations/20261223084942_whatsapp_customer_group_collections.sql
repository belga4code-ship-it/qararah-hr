alter table public.whatsapp_report_commands drop constraint if exists whatsapp_report_commands_report_key_check;
alter table public.whatsapp_report_commands add constraint whatsapp_report_commands_report_key_check
  check (report_key in ('branch_manager', 'stock', 'receivables', 'sales_today', 'sales_month',
    'stagnant_stock', 'branch_comparison', 'customer_group_sales', 'customer_group_profit',
    'attendance_today', 'customer_group_collections'));

do $$
begin
  if exists (
    select 1 from public.whatsapp_report_commands c
    join (values ('sabaa', 'السبعة'), ('enbaak', 'انباك'), ('gr', 'الحامية'),
      ('tameer', 'التعمير'), ('ain_zara', 'عين زارا'), ('wadi_al_rabee', 'وادي الربيع'),
      ('holding', 'قرارة القابضة')) b(id, name) on c.phrase = 'تحصيل مجموعات العملاء ' || b.name
    where c.report_key <> 'customer_group_collections' or c.branch_id <> b.id
  ) then raise exception 'A collections command belongs to another report'; end if;
end $$;

with branches(branch_id, branch_name) as (
  values ('sabaa', 'السبعة'), ('enbaak', 'انباك'), ('gr', 'الحامية'),
    ('tameer', 'التعمير'), ('ain_zara', 'عين زارا'), ('wadi_al_rabee', 'وادي الربيع'),
    ('holding', 'قرارة القابضة')
)
insert into public.whatsapp_report_commands (phrase, report_key, branch_id, enabled, format)
select 'تحصيل مجموعات العملاء ' || branch_name, 'customer_group_collections', branch_id, true, 'text'
from branches on conflict (phrase) do nothing;

-- Grant only the same branch where this enabled user already has both group sales and debt permissions.
update public.whatsapp_report_users u set allowed_commands = (
  select coalesce(array_agg(distinct phrase order by phrase), array[]::text[]) from (
    select unnest(u.allowed_commands) as phrase
    union all
    select collection.phrase from public.whatsapp_report_commands collection
    where collection.enabled and collection.report_key = 'customer_group_collections'
      and (u.branch_id = 'holding' or collection.branch_id = u.branch_id)
      and exists (select 1 from public.whatsapp_report_commands sales
        where sales.enabled and sales.report_key = 'customer_group_sales'
          and sales.branch_id = collection.branch_id and sales.phrase = any(u.allowed_commands))
      and exists (select 1 from public.whatsapp_report_commands debt
        where debt.enabled and debt.report_key = 'receivables'
          and debt.branch_id = collection.branch_id and debt.phrase = any(u.allowed_commands))
  ) grants
) where u.enabled;
