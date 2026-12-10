-- Shared, branch-specific working hours used by the attendance report.
-- Weekday index: 0 Saturday ... 5 Thursday, 6 Friday.
create table if not exists public.branch_work_schedules (
  branch_id uuid not null references public.branches(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time,
  end_time time,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (branch_id, weekday),
  check ((start_time is null) = (end_time is null)),
  check (start_time is null or end_time > start_time),
  check (weekday <> 6 or start_time is null)
);

-- Apply the currently agreed default to every branch. Thursday remains the
-- existing 09:00–14:30 schedule; Friday is a holiday.
insert into public.branch_work_schedules(branch_id, weekday, start_time, end_time)
select b.id, d.weekday,
  case when d.weekday = 6 then null::time else time '09:00' end,
  case when d.weekday between 0 and 4 then time '17:30'
       when d.weekday = 5 then time '14:30'
       else null::time end
from public.branches b
cross join generate_series(0, 6) as d(weekday)
on conflict (branch_id, weekday) do nothing;

alter table public.branch_work_schedules enable row level security;
revoke all on public.branch_work_schedules from anon, authenticated;
grant select on public.branch_work_schedules to authenticated;

drop policy if exists "Branch work schedules scoped read" on public.branch_work_schedules;
create policy "Branch work schedules scoped read" on public.branch_work_schedules
for select to authenticated using (auth.uid() is not null);

create or replace function public.save_branch_work_schedule(p_branch_id uuid, p_days jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_day jsonb;
  v_weekday smallint;
  v_start time;
  v_end time;
  v_seen integer[] := '{}'::integer[];
begin
  if auth.uid() is null or not (
    public.current_user_has_role('admin') or public.current_user_has_role('hr')
  ) then raise exception 'Only HR or system administrators can edit branch schedules'; end if;
  if not exists (select 1 from public.branches where id = p_branch_id) then raise exception 'Branch not found'; end if;
  if jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) <> 7 then
    raise exception 'Provide all seven days for one branch';
  end if;
  for v_day in select value from jsonb_array_elements(p_days) loop
    v_weekday := (v_day->>'weekday')::smallint;
    v_start := nullif(v_day->>'start_time','')::time;
    v_end := nullif(v_day->>'end_time','')::time;
    if v_weekday < 0 or v_weekday > 6 or v_weekday = any(v_seen) then raise exception 'Invalid or duplicate weekday'; end if;
    if (v_start is null) <> (v_end is null) then raise exception 'Both start and end time must be set, or both must be blank'; end if;
    if v_start is not null and v_end <= v_start then raise exception 'End time must be later than start time'; end if;
    if v_weekday = 6 and v_start is not null then raise exception 'Friday must remain a day off'; end if;
    v_seen := array_append(v_seen, v_weekday);
    insert into public.branch_work_schedules(branch_id, weekday, start_time, end_time, updated_by, updated_at)
    values (p_branch_id, v_weekday, v_start, v_end, auth.uid(), now())
    on conflict (branch_id, weekday) do update set
      start_time = excluded.start_time, end_time = excluded.end_time,
      updated_by = auth.uid(), updated_at = now();
  end loop;
end;
$$;
revoke all on function public.save_branch_work_schedule(uuid,jsonb) from public;
grant execute on function public.save_branch_work_schedule(uuid,jsonb) to authenticated;
