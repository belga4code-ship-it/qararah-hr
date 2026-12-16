create table if not exists public.qararah365_report_cache (
  cache_key text primary key check (length(cache_key) between 1 and 1000),
  payload jsonb not null,
  saved_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id)
);
create index if not exists qararah365_report_cache_saved_idx on public.qararah365_report_cache(saved_at);
alter table public.qararah365_report_cache enable row level security;
revoke all on public.qararah365_report_cache from anon, authenticated;
grant select, insert, update, delete on public.qararah365_report_cache to authenticated;
create policy "Belga manages report cache" on public.qararah365_report_cache
  for all to authenticated
  using (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid)
  with check (auth.uid() = '4bd993ca-cd63-41df-9d40-10635c5e7119'::uuid and created_by = auth.uid());

create or replace function public.prune_qararah365_report_cache()
returns void language sql security invoker set search_path = public, pg_temp as $$
  delete from public.qararah365_report_cache
  where saved_at < now() - interval '7 days'
     or cache_key in (
       select cache_key from public.qararah365_report_cache
       order by saved_at desc, cache_key offset 100
     );
$$;
revoke all on function public.prune_qararah365_report_cache() from public, anon;
grant execute on function public.prune_qararah365_report_cache() to authenticated;
