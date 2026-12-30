begin;
-- A grant permits scheduled debt and its PDF only. No general bot commands.
create table public.whatsapp_debt_managers (
  scope text primary key check(scope in ('gr','sabaa','ain_zara','enbaak','wadi_al_rabee','tameer')),
  phone text unique not null check(phone ~ '^\+2189[0-9]{8}$'),
  name text not null,
  enabled boolean not null default false
);
create table public.whatsapp_manager_debt_runs (
  day date not null,
  unit text not null check(unit in ('gr','sabaa','ain_zara','enbaak','wadi_al_rabee','misrata_cut','misrata_cut_new','tameer','combined')),
  primary key(day,unit),
  token uuid not null unique default gen_random_uuid(),
  started timestamptz not null default now(),
  attempts integer not null default 1,
  state text not null default 'preparing' check(state in ('preparing','retry','sending','sent','unknown')),
  recipient text,
  snapshot jsonb,
  sent_at timestamptz
);
alter table public.whatsapp_debt_managers enable row level security;
alter table public.whatsapp_manager_debt_runs enable row level security;
revoke all on public.whatsapp_debt_managers, public.whatsapp_manager_debt_runs from public,anon,authenticated;
grant select on public.whatsapp_debt_managers to service_role;
grant select,insert,update,delete on public.whatsapp_manager_debt_runs to service_role;

-- Serialize competing Render instances. Never retry after the send boundary.
create function public.claim_manager_debt(p_day date,p_units text[]) returns table(unit_id text,lease uuid)
language plpgsql set search_path = public,pg_temp as $$
declare local_now timestamp := now() at time zone 'Africa/Tripoli';
begin
  if p_day <> local_now::date or local_now::time not between '07:00' and '11:59:59'
    or not pg_try_advisory_xact_lock(82415612) then return; end if;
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
end $$;
revoke all on function public.claim_manager_debt(date,text[]) from public,anon,authenticated;
grant execute on function public.claim_manager_debt(date,text[]) to service_role;
commit;
