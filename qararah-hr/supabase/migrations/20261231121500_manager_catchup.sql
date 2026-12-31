alter table public.whatsapp_manager_debt_runs add column if not exists delivered_at timestamptz;
CREATE OR REPLACE FUNCTION public.claim_manager_debt(p_day date, p_units text[])
 RETURNS TABLE(unit_id text, lease uuid)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare local_now timestamp := now() at time zone 'Africa/Tripoli';
  sequence_today constant text[] := array['gr','sabaa','ain_zara','enbaak','wadi_al_rabee','misrata_cut','misrata_cut_new','tameer','combined'];
  next_slot text;
begin
  if p_day is distinct from local_now::date or not pg_try_advisory_xact_lock(82415612) then return; end if;
  if p_day=date '2026-12-31' and local_now::time >= time '12:00' and local_now::time < time '22:00' then
    if not exists(select 1 from whatsapp_manager_launch where singleton and state='ready' and cardinality(verified)=6)
      or not exists(select 1 from whatsapp_debt_managers where enabled having count(*)=6 and
        md5(string_agg(scope||':'||phone,',' order by scope))=(select mapping from whatsapp_manager_launch where singleton))
      then return; end if;
    select s.id into next_slot from unnest(sequence_today) with ordinality s(id,n)
      where not exists(select 1 from whatsapp_manager_debt_runs d where d.day=p_day and d.unit=s.id and d.state='sent')
      order by s.n limit 1;
    if next_slot is null or (next_slot=any(p_units)) is not true or exists(
      select 1 from whatsapp_manager_debt_runs d where d.day=p_day and
        (d.state in ('sending','unknown') or (d.state='sent' and (d.sent_at is null or
          d.sent_at > now()-case when next_slot='combined' then interval '45 minutes' else interval '15 minutes' end)))
    ) then return; end if;
    p_units:=array[next_slot];
  elsif local_now::time not between '07:00' and '11:59:59' then return; end if;
  delete from whatsapp_manager_debt_runs where day < p_day;
  if exists(select 1 from whatsapp_manager_debt_runs where day=p_day and
    ((state='preparing' and started > now()-interval '12 minutes')
      or (state in ('sending','unknown','sent') and started > now()-interval '15 minutes'))) then return; end if;
  return query
    insert into whatsapp_manager_debt_runs as r(day,unit)
    select p_day,u.id from unnest(p_units) with ordinality u(id,n)
      left join whatsapp_manager_debt_runs prev on prev.day=p_day and prev.unit=u.id
    where (prev.unit is null or (prev.state in ('preparing','retry') and prev.attempts<3
      and prev.started<=now()-interval '2 minutes'))
      and (u.id <> 'combined' or (select count(*) from whatsapp_manager_debt_runs
        where day=p_day and unit <> 'combined' and snapshot is not null)=8)
    order by u.n limit 1
    on conflict(day,unit) do update set started=now(),token=gen_random_uuid(),attempts=r.attempts+1,state='preparing'
      where r.state in ('preparing','retry')
    returning r.unit,r.token;
end $function$;
