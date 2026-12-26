begin;

alter table public.whatsapp_report_users
  add column if not exists owner_mode boolean not null default false;

create unique index if not exists whatsapp_report_users_one_owner
  on public.whatsapp_report_users (owner_mode) where owner_mode;

alter table public.whatsapp_report_users drop constraint if exists whatsapp_owner_eligible;
alter table public.whatsapp_report_users add constraint whatsapp_owner_eligible
  check (not owner_mode or (branch_id = 'holding' and enabled and greet_summary));

-- Resolve the complete command set in the same statement as the transition.
create or replace function public.set_whatsapp_report_owner(p_phone text, p_enabled boolean)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update public.whatsapp_report_users
  set owner_mode = p_enabled,
      enabled = p_enabled,
      greet_summary = p_enabled,
      allowed_commands = case when p_enabled then array(
        select phrase from public.whatsapp_report_commands where enabled order by phrase
      ) else '{}'::text[] end
  where phone = p_phone and branch_id = 'holding' and enabled and owner_mode <> p_enabled;
  return found;
end;
$$;

revoke all on function public.set_whatsapp_report_owner(text, boolean) from public, anon, authenticated;
grant execute on function public.set_whatsapp_report_owner(text, boolean) to service_role;

commit;
