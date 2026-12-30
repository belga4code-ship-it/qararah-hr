begin;
create schema qararah_launch;
revoke all on schema qararah_launch from public,anon,authenticated,service_role;

create table public.whatsapp_manager_launch(
 singleton boolean primary key default true check(singleton),state text not null default 'armed',
 sha text not null check(sha ~ '^[0-9a-f]{40}$'),mapping text not null,
 checked_at timestamptz, verified text[], http_status int, ready_at timestamptz);
alter table public.whatsapp_manager_launch enable row level security;
revoke all on public.whatsapp_manager_launch from public,anon,authenticated,service_role;
grant select on public.whatsapp_manager_launch to service_role;

create function qararah_launch.valid_targets() returns boolean language sql stable set search_path='' as $$
select count(*)=6 and count(distinct m.phone)=6 and
 md5(string_agg(m.scope||':'||m.phone,',' order by m.scope))=(select mapping from public.whatsapp_manager_launch)
 and bool_and(not m.enabled and (u.phone is null or (u.enabled and u.branch_id in (m.scope,'holding'))) is true)
 and exists(select 1 from public.whatsapp_report_settings where id and enabled and provider='qr')
 from public.whatsapp_debt_managers m left join public.whatsapp_report_users u on u.phone=m.phone
$$;

create function qararah_launch.trial_passed() returns boolean language sql stable set search_path='' as $$
with t as (select *,lag(sent_at) over(order by seq) prior_sent from public.whatsapp_manager_trial)
select count(*)=9 and count(distinct seq)=9 and count(distinct metrics->>'boot')=1
and count(distinct metrics->>'connected')=1 and bool_and((
 seq between 1 and 9 and unit=(array['gr','sabaa','ain_zara','enbaak','wadi_al_rabee','misrata_cut','misrata_cut_new','tameer','combined'])[seq]
 and state='sent' and stage='complete' and ending='4894' and attempts=1
 and delivered_at is not null and sent_at>=sending_at and sending_at>=started_at and (seq=1 or started_at>prior_sent)
 and snapshot->>'day'='2026-12-31' and snapshot->>'unit'=unit and snapshot->'warnings'='[]'::jsonb
 and metrics->>'offline'='0' and metrics->>'boot'<>'' and metrics->>'connected'<>''
 and (metrics->>'kernelPeak')::bigint between 1 and 536870911
 and (metrics->>'peak')::bigint between 1 and 536870911
 and (metrics->>'slotPeak')::bigint between 1 and 536870911
 and (metrics->>'imageBytes')::bigint>0
) is true) from t
$$;

create function public.manager_release_check(revision text,matches text[]) returns text
language plpgsql security definer set search_path='' as $$
declare launch public.whatsapp_manager_launch%rowtype;
begin
 select * into launch from public.whatsapp_manager_launch where singleton for update;
 if not found then return 'off'; end if;
 if launch.state='ready' then return 'ready'; end if;
 if launch.state<>'deploy_requested' or revision is distinct from launch.sha
 or now() not between '2026-12-31 02:38+02' and '2026-12-31 06:59:59+02' then return 'off'; end if;
 lock table public.whatsapp_debt_managers in share row exclusive mode;
 if qararah_launch.valid_targets() is not true or qararah_launch.trial_passed() is not true then return 'off'; end if;
 if matches is null then return 'lookup'; end if;
 update public.whatsapp_manager_launch set verified=matches,checked_at=now();
 if matches is distinct from (select array_agg(scope order by scope) from public.whatsapp_debt_managers) then
   update public.whatsapp_manager_launch set state='directory_failed'; return 'off';
 end if;
 update public.whatsapp_debt_managers set enabled=true;
 update public.whatsapp_manager_launch set state='ready',ready_at=now();
 return 'ready';
end $$;
revoke all on function public.manager_release_check(text,text[]) from public,anon,authenticated;
grant execute on function public.manager_release_check(text,text[]) to service_role;
create function qararah_launch.run_once() returns void language plpgsql set search_path='' as $$
declare link text; revision text; code int; outcome text:='blocked'; temporary boolean;
begin
 if now() not between '2026-12-31 02:38:00+02' and '2026-12-31 02:50:00+02' then return; end if;
 select sha into revision from public.whatsapp_manager_launch where singleton and state='armed' for update;
 if not found then return; end if;
 begin
  if qararah_launch.trial_passed() is not true then outcome:='trial_failed';
  elsif qararah_launch.valid_targets() is not true then outcome:='targets_failed';
  else
   select decrypted_secret into link from vault.decrypted_secrets where name='qararah_debt_launch_20261231';
   if link ~ '^https://api[.]render[.]com/deploy/srv-dbf1nr1srm7s73bf7f5g[?]key=[A-Za-z0-9_-]+$' then
    temporary:=not exists(select from pg_extension where extname='http');
    if temporary then create extension http with schema extensions; end if;
    select status into code from extensions.http_get(link || '&ref=' || revision);
    if temporary then drop extension http; end if;
    outcome:=case when code between 200 and 299 then 'deploy_requested' else 'render_failed' end;
   else outcome:='missing_hook'; end if;
  end if;
 exception when others then outcome:='launch_error'; end;
 update public.whatsapp_manager_launch set state=outcome,checked_at=now(),http_status=code;
 delete from vault.secrets where name='qararah_debt_launch_20261231';
 perform cron.unschedule('qararah_debt_release_20261231');
end $$;
revoke all on function qararah_launch.run_once() from public,anon,authenticated,service_role;
commit;
