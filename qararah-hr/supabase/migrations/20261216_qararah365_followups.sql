create table if not exists public.qararah365_followups (
  id uuid primary key default gen_random_uuid(),
  erp_branch text not null check (erp_branch in ('holding','gr','enbaak')),
  customer_code text not null,
  notes text not null check (length(trim(notes)) between 2 and 2000),
  outcome text not null check (outcome in ('contacted','no_answer','promise','disputed','other')),
  promised_amount numeric(16,3) check (promised_amount >= 0),
  next_date date,
  assignee text,
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists qararah365_followups_customer_idx on public.qararah365_followups(erp_branch,customer_code,created_at desc);
alter table public.qararah365_followups enable row level security;
revoke all on public.qararah365_followups from anon, authenticated;
grant select, insert on public.qararah365_followups to authenticated;
create policy "HR reads 365 followups" on public.qararah365_followups for select to authenticated
using (public.current_user_has_role('admin') or public.current_user_has_role('hr'));
create policy "HR creates 365 followups" on public.qararah365_followups for insert to authenticated
with check (created_by = auth.uid() and (public.current_user_has_role('admin') or public.current_user_has_role('hr')));
