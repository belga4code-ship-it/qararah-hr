-- Stores only the small review/follow-up data needed by the HR workflow.
-- Source ERPNext workbooks remain in Google Drive and are never copied here.

create table if not exists public.sales_evaluation_reviews (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete restrict,
  branch_id uuid not null references public.branches(id) on delete restrict,
  goal_id uuid references public.employee_goals(id) on delete set null,
  period_month date not null check (extract(day from period_month) = 1),
  target_value numeric(14,2),
  actual_value numeric(14,2) not null default 0,
  attainment_percent numeric(7,2),
  proposed_score numeric(5,2),
  invoice_count integer not null default 0 check (invoice_count >= 0),
  returned_invoice_count integer not null default 0 check (returned_invoice_count >= 0),
  new_customer_count integer not null default 0 check (new_customer_count >= 0),
  collected_amount numeric(14,2) not null default 0,
  size_order_count integer not null default 0 check (size_order_count >= 0),
  stage_summary jsonb not null default '{}'::jsonb,
  source_files jsonb not null default '[]'::jsonb,
  review_status text not null default 'pending' check (review_status in ('pending','accepted','manual','review')),
  manager_score numeric(5,2),
  manager_note text,
  prepared_by uuid not null references public.profiles(id) on delete restrict,
  prepared_at timestamptz not null default now(),
  decided_by uuid references public.profiles(id) on delete set null,
  decided_by_name text,
  decided_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (employee_id, period_month),
  check (target_value is null or target_value >= 0),
  check (actual_value >= 0),
  check (collected_amount >= 0),
  check (attainment_percent is null or attainment_percent >= 0),
  check (proposed_score is null or proposed_score between 0 and 100),
  check (manager_score is null or manager_score between 0 and 100),
  check (manager_note is null or length(manager_note) <= 2000)
);

create index if not exists sales_evaluation_reviews_branch_month_idx
  on public.sales_evaluation_reviews(branch_id, period_month, review_status);

alter table public.sales_evaluation_reviews enable row level security;
revoke all on public.sales_evaluation_reviews from anon, authenticated;
grant select on public.sales_evaluation_reviews to authenticated;

create or replace function public.can_access_sales_review(p_branch_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    public.current_user_has_role('admin') or public.current_user_has_role('hr')
    or (public.current_user_has_role('branch_manager') and public.current_branch_id() = p_branch_id)
  );
$$;
revoke all on function public.can_access_sales_review(uuid) from public;
grant execute on function public.can_access_sales_review(uuid) to authenticated;

drop policy if exists "Sales reviews scoped read" on public.sales_evaluation_reviews;
create policy "Sales reviews scoped read" on public.sales_evaluation_reviews
for select to authenticated using (public.can_access_sales_review(branch_id));

create or replace function public.save_sales_evaluation_snapshots(p_rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_row jsonb;
  v_employee_id uuid;
  v_branch_id uuid;
  v_period_month date;
  v_count integer := 0;
begin
  if auth.uid() is null or not (public.current_user_has_role('admin') or public.current_user_has_role('hr')) then
    raise exception 'Only HR can prepare sales evaluation snapshots';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 1000 then
    raise exception 'Provide between 1 and 1000 sales review rows';
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_employee_id := nullif(v_row->>'employee_id','')::uuid;
    v_branch_id := nullif(v_row->>'branch_id','')::uuid;
    v_period_month := nullif(v_row->>'period_month','')::date;
    if v_employee_id is null or v_branch_id is null or v_period_month is null or extract(day from v_period_month) <> 1 then
      raise exception 'Invalid employee, branch, or review period';
    end if;
    if not exists (select 1 from public.employees e where e.id = v_employee_id and e.branch_id = v_branch_id and e.status = 'active') then
      raise exception 'Employee and branch do not match an active employee';
    end if;
    if nullif(v_row->>'goal_id','') is not null and not exists (
      select 1 from public.employee_goals g
      where g.id = nullif(v_row->>'goal_id','')::uuid and g.employee_id = v_employee_id
        and g.period_month = v_period_month and g.deleted_at is null
    ) then raise exception 'Sales goal does not match the employee and review month'; end if;
    insert into public.sales_evaluation_reviews(
      employee_id, branch_id, goal_id, period_month, target_value, actual_value, attainment_percent,
      proposed_score, invoice_count, returned_invoice_count, new_customer_count,
      collected_amount, size_order_count, stage_summary, source_files, prepared_by, prepared_at, updated_at
    ) values (
      v_employee_id, v_branch_id, nullif(v_row->>'goal_id','')::uuid, v_period_month,
      nullif(v_row->>'target_value','')::numeric,
      greatest(0, coalesce(nullif(v_row->>'actual_value','')::numeric, 0)),
      nullif(v_row->>'attainment_percent','')::numeric,
      nullif(v_row->>'proposed_score','')::numeric,
      greatest(0, coalesce(nullif(v_row->>'invoice_count','')::integer, 0)),
      greatest(0, coalesce(nullif(v_row->>'returned_invoice_count','')::integer, 0)),
      greatest(0, coalesce(nullif(v_row->>'new_customer_count','')::integer, 0)),
      greatest(0, coalesce(nullif(v_row->>'collected_amount','')::numeric, 0)),
      greatest(0, coalesce(nullif(v_row->>'size_order_count','')::integer, 0)),
      case when jsonb_typeof(v_row->'stage_summary') = 'object' then v_row->'stage_summary' else '{}'::jsonb end,
      case when jsonb_typeof(v_row->'source_files') = 'array' then v_row->'source_files' else '[]'::jsonb end,
      auth.uid(), now(), now()
    ) on conflict (employee_id, period_month) do update set
      branch_id = excluded.branch_id,
      goal_id = excluded.goal_id,
      target_value = excluded.target_value,
      actual_value = excluded.actual_value,
      attainment_percent = excluded.attainment_percent,
      proposed_score = excluded.proposed_score,
      invoice_count = excluded.invoice_count,
      returned_invoice_count = excluded.returned_invoice_count,
      new_customer_count = excluded.new_customer_count,
      collected_amount = excluded.collected_amount,
      size_order_count = excluded.size_order_count,
      stage_summary = excluded.stage_summary,
      source_files = excluded.source_files,
      review_status = 'pending', manager_score = null, manager_note = null,
      decided_by = null, decided_by_name = null, decided_at = null,
      prepared_by = auth.uid(), prepared_at = now(), updated_at = now();
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.save_sales_evaluation_snapshots(jsonb) from public;
grant execute on function public.save_sales_evaluation_snapshots(jsonb) to authenticated;

create or replace function public.decide_sales_evaluation_review(
  p_review_id uuid, p_status text, p_manager_score numeric, p_manager_note text default null
)
returns void language plpgsql security definer set search_path = public as $$
declare v_review public.sales_evaluation_reviews%rowtype; v_actor_name text;
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  if p_status not in ('accepted','manual','review') then raise exception 'Choose a valid manager decision'; end if;
  if p_manager_score is not null and (p_manager_score < 0 or p_manager_score > 100) then raise exception 'Manager score must be between 0 and 100'; end if;
  if length(coalesce(p_manager_note,'')) > 2000 then raise exception 'Manager note is too long'; end if;
  select full_name into v_actor_name from public.profiles where id = auth.uid();
  select * into v_review from public.sales_evaluation_reviews where id = p_review_id for update;
  if not found or not public.can_access_sales_review(v_review.branch_id) then raise exception 'Review is outside your permitted branch'; end if;
  if p_status = 'accepted' and v_review.proposed_score is null then raise exception 'There is no calculated score to accept'; end if;
  if p_status = 'manual' and p_manager_score is null then raise exception 'A manual score is required'; end if;
  update public.sales_evaluation_reviews set review_status = p_status,
    manager_score = p_manager_score, manager_note = nullif(trim(coalesce(p_manager_note,'')),''),
    decided_by = auth.uid(), decided_by_name = v_actor_name, decided_at = now(), updated_at = now()
  where id = v_review.id;
  if p_status in ('accepted','manual') and v_review.goal_id is not null then
    update public.employee_goals set actual_value = v_review.actual_value
    where id = v_review.goal_id and employee_id = v_review.employee_id
      and period_month = v_review.period_month and deleted_at is null;
    if not found then raise exception 'The linked monthly sales goal is no longer available'; end if;
  end if;
end;
$$;
revoke all on function public.decide_sales_evaluation_review(uuid,text,numeric,text) from public;
grant execute on function public.decide_sales_evaluation_review(uuid,text,numeric,text) to authenticated;

-- Debt follow-up metadata only. Source ledgers and customer workbooks stay in Drive.
create table if not exists public.customer_collection_accounts (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete restrict,
  erp_customer_code text,
  customer_name text not null check (length(trim(customer_name)) between 2 and 240),
  outstanding_amount numeric(14,2) not null check (outstanding_amount >= 0),
  as_of_date date not null,
  due_date date,
  assigned_employee_id uuid references public.employees(id) on delete set null,
  status text not null default 'open' check (status in ('open','contacted','promise_to_pay','disputed','closed')),
  next_follow_up_at date,
  next_action text,
  source_file_name text,
  source_drive_file_id text,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

create index if not exists customer_collection_branch_status_idx on public.customer_collection_accounts(branch_id,status,due_date);
create index if not exists customer_collection_assignee_idx on public.customer_collection_accounts(assigned_employee_id,status,next_follow_up_at);

create table if not exists public.customer_collection_followups (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.customer_collection_accounts(id) on delete cascade,
  contacted_at timestamptz not null default now(),
  contact_method text not null check (contact_method in ('phone','visit','message','other')),
  outcome text not null check (outcome in ('no_answer','promised','partial_payment','disputed','follow_up','closed')),
  details text not null check (length(trim(details)) between 2 and 2000),
  amount_collected numeric(14,2) not null default 0 check (amount_collected >= 0),
  next_follow_up_at date,
  next_action text,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);

create index if not exists customer_collection_followups_account_idx on public.customer_collection_followups(account_id,contacted_at desc);
alter table public.customer_collection_accounts enable row level security;
alter table public.customer_collection_followups enable row level security;
revoke all on public.customer_collection_accounts, public.customer_collection_followups from anon, authenticated;
grant select on public.customer_collection_accounts, public.customer_collection_followups to authenticated;

create or replace function public.can_view_collection_account(p_branch_id uuid,p_assigned_employee_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    public.current_user_has_role('admin') or public.current_user_has_role('hr') or public.current_user_has_role('auditor')
    or (public.current_user_has_role('branch_manager') and public.current_branch_id() = p_branch_id)
    or (public.current_user_has_role('accountant') and public.current_branch_id() = p_branch_id)
    or public.current_user_has_permission('collections.view')
    or public.current_user_has_permission('collections.view_all')
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.employee_id = p_assigned_employee_id)
  );
$$;
revoke all on function public.can_view_collection_account(uuid,uuid) from public;
grant execute on function public.can_view_collection_account(uuid,uuid) to authenticated;

drop policy if exists "Collection accounts scoped read" on public.customer_collection_accounts;
create policy "Collection accounts scoped read" on public.customer_collection_accounts
for select to authenticated using (public.can_view_collection_account(branch_id,assigned_employee_id));
drop policy if exists "Collection accounts scoped insert" on public.customer_collection_accounts;
create policy "Collection accounts scoped insert" on public.customer_collection_accounts
for insert to authenticated with check (
  ((public.current_user_has_role('admin') or public.current_user_has_role('hr') or public.current_user_has_permission('collections.manage')
    or (public.current_user_has_role('accountant') and public.current_branch_id() = branch_id)
    or (public.current_user_has_role('branch_manager') and public.current_branch_id() = branch_id))
  and (assigned_employee_id is null or exists (select 1 from public.employees e where e.id = assigned_employee_id and e.branch_id = branch_id))
);
drop policy if exists "Collection accounts scoped update" on public.customer_collection_accounts;
create policy "Collection accounts scoped update" on public.customer_collection_accounts
for update to authenticated using (
  (public.current_user_has_role('admin') or public.current_user_has_role('hr') or public.current_user_has_permission('collections.manage')
    or (public.current_user_has_role('accountant') and public.current_branch_id() = branch_id))
  or (public.current_user_has_role('branch_manager') and public.current_branch_id() = branch_id)
) with check (
  ((public.current_user_has_role('admin') or public.current_user_has_role('hr') or public.current_user_has_permission('collections.manage')
    or (public.current_user_has_role('accountant') and public.current_branch_id() = branch_id)
    or (public.current_user_has_role('branch_manager') and public.current_branch_id() = branch_id))
  and (assigned_employee_id is null or exists (select 1 from public.employees e where e.id = assigned_employee_id and e.branch_id = branch_id))
);

drop policy if exists "Collection follow-ups scoped read" on public.customer_collection_followups;
create policy "Collection follow-ups scoped read" on public.customer_collection_followups
for select to authenticated using (exists (
  select 1 from public.customer_collection_accounts a where a.id = account_id
  and public.can_view_collection_account(a.branch_id,a.assigned_employee_id)
));
drop policy if exists "Collection follow-ups scoped insert" on public.customer_collection_followups;
create policy "Collection follow-ups scoped insert" on public.customer_collection_followups
for insert to authenticated with check (
  created_by = auth.uid() and exists (
    select 1 from public.customer_collection_accounts a where a.id = account_id
    and public.can_view_collection_account(a.branch_id,a.assigned_employee_id)
  )
);

create or replace function public.add_collection_followup(
  p_account_id uuid,p_contact_method text,p_outcome text,p_details text,p_amount_collected numeric,
  p_next_follow_up_at date,p_next_action text
)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_account public.customer_collection_accounts%rowtype; v_id uuid; v_collected numeric(14,2);
begin
  if auth.uid() is null then raise exception 'Authentication is required'; end if;
  select * into v_account from public.customer_collection_accounts where id = p_account_id for update;
  if not found or not public.can_view_collection_account(v_account.branch_id,v_account.assigned_employee_id) then
    raise exception 'Collection account is outside your permitted scope';
  end if;
  if not (
    public.current_user_has_role('admin') or public.current_user_has_role('hr')
    or public.current_user_has_permission('collections.manage')
    or (public.current_user_has_role('branch_manager') and public.current_branch_id() = v_account.branch_id)
    or (public.current_user_has_role('accountant') and public.current_branch_id() = v_account.branch_id)
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.employee_id = v_account.assigned_employee_id)
  ) then raise exception 'You do not have permission to record collection follow-ups'; end if;
  if p_contact_method not in ('phone','visit','message','other') or p_outcome not in ('no_answer','promised','partial_payment','disputed','follow_up','closed') then
    raise exception 'Invalid follow-up type or outcome';
  end if;
  if length(trim(coalesce(p_details,''))) < 2 or length(p_details) > 2000 then raise exception 'Enter follow-up details'; end if;
  if coalesce(p_amount_collected,0) < 0 then raise exception 'Collected amount cannot be negative'; end if;
  select coalesce(sum(amount_collected),0) into v_collected from public.customer_collection_followups where account_id = p_account_id;
  if coalesce(p_amount_collected,0) > greatest(v_account.outstanding_amount - v_collected,0) then
    raise exception 'Collected amount exceeds the remaining amount in the source snapshot';
  end if;
  insert into public.customer_collection_followups(account_id,contact_method,outcome,details,amount_collected,next_follow_up_at,next_action,created_by)
  values (p_account_id,p_contact_method,p_outcome,trim(p_details),coalesce(p_amount_collected,0),p_next_follow_up_at,nullif(trim(coalesce(p_next_action,'')),''),auth.uid())
  returning id into v_id;
  update public.customer_collection_accounts set
    status = case when p_outcome = 'closed' then 'closed' when p_outcome = 'promised' then 'promise_to_pay' when p_outcome = 'disputed' then 'disputed' when p_amount_collected > 0 then 'contacted' else 'contacted' end,
    next_follow_up_at = p_next_follow_up_at,
    next_action = nullif(trim(coalesce(p_next_action,'')),''),
    updated_by = auth.uid(), updated_at = now()
  where id = p_account_id;
  return v_id;
end;
$$;
revoke all on function public.add_collection_followup(uuid,text,text,text,numeric,date,text) from public;
grant execute on function public.add_collection_followup(uuid,text,text,text,numeric,date,text) to authenticated;
