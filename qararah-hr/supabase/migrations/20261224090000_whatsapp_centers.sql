-- Run as a transaction. No automatic assignment to existing numbers.
begin;
create table if not exists public.whatsapp_center_sessions (
  phone text primary key,
  state jsonb not null,
  expires_at timestamptz not null
);
alter table public.whatsapp_center_sessions enable row level security;
revoke all on public.whatsapp_center_sessions from public, anon, authenticated;
grant select,insert,update,delete on public.whatsapp_center_sessions to service_role;

alter table public.whatsapp_report_commands drop constraint if exists whatsapp_report_commands_report_key_check;
alter table public.whatsapp_report_commands add constraint whatsapp_report_commands_report_key_check
  check (report_key in ('branch_manager','stock','receivables','sales_today','sales_month',
    'stagnant_stock','branch_comparison','customer_group_sales','customer_group_profit',
    'attendance_today','customer_group_collections','sales_center','reps_center'));

do $$
declare r record;
begin
  for r in
    select b.id,k.kind,k.label || ' ' || b.name as phrase
    from (values ('sabaa','السبعة'), ('enbaak','انباك'), ('gr','الحامية'),
      ('tameer','التعمير'), ('ain_zara','عين زارا'), ('wadi_al_rabee','وادي الربيع'),
      ('holding','قرارة القابضة')) b(id,name)
    cross join (values ('sales_center','مركز المبيعات'),('reps_center','أداء المندوبين')) k(kind,label)
  loop
    if exists(select from public.whatsapp_report_commands c where c.phrase=r.phrase) then
      if exists(select from public.whatsapp_report_commands c where c.phrase=r.phrase and
        (c.branch_id<>r.id or c.report_key<>r.kind)) then raise exception 'Command conflict'; end if;
    else
      if exists(select from public.whatsapp_report_users u where r.phrase=any(u.allowed_commands))
        then raise exception 'Review stale permissions'; end if;
      insert into public.whatsapp_report_commands (phrase,report_key,branch_id,enabled,format)
        values(r.phrase,r.kind,r.id,true,'text');
    end if;
  end loop;
end $$;
commit;
