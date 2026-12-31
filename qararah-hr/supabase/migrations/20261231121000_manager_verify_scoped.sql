CREATE OR REPLACE FUNCTION public.manager_release_check(revision text, matches text[])
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare launch public.whatsapp_manager_launch%rowtype;
begin
 select * into launch from public.whatsapp_manager_launch where singleton for update;
 if not found then return 'off'; end if;
 if launch.state='ready' then return 'ready'; end if;
 if launch.state<>'deploy_requested' or revision is distinct from launch.sha
 or now() not between '2026-12-31 12:00+02' and '2026-12-31 19:00:00+02' then return 'off'; end if;
 lock table public.whatsapp_debt_managers in share row exclusive mode;
 if qararah_launch.valid_targets() is not true or qararah_launch.trial_passed() is not true then return 'off'; end if;
 if matches is null then return 'lookup'; end if;
 update public.whatsapp_manager_launch set verified=matches,checked_at=now() where singleton and state='deploy_requested' and sha=revision;
 if matches is distinct from (select array_agg(scope order by scope) from public.whatsapp_debt_managers) then
   update public.whatsapp_manager_launch set state='directory_failed' where singleton and sha=revision; return 'off';
 end if;
 update public.whatsapp_debt_managers set enabled=true where scope=any(matches) and not enabled;
 if (select count(*) from public.whatsapp_debt_managers where enabled and scope=any(matches))<>6 then raise exception 'Unexpected manager count'; end if;
 update public.whatsapp_manager_launch set state='ready',ready_at=now() where singleton and sha=revision and state='deploy_requested';
 return 'ready';
end $function$;
