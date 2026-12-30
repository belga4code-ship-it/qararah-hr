-- Empty until a DBA explicitly queues the nine slots. No grants to browser clients.
create table public.whatsapp_manager_trial (
  seq smallint primary key check(seq between 1 and 9),
  due_at timestamptz not null,
  state text not null default 'pending' check(state in ('pending','preparing','sending','sent','failed','unknown','cancelled')),
  started_at timestamptz, sending_at timestamptz, sent_at timestamptz, delivered_at timestamptz,
  attempts smallint not null default 0,
  unit text, ending text check(ending = '4894'),
  metrics jsonb, snapshot jsonb, stage text
);
alter table public.whatsapp_manager_trial enable row level security;
revoke all on public.whatsapp_manager_trial from public,anon,authenticated,service_role;
grant select on public.whatsapp_manager_trial to service_role;
grant update(state,started_at,sending_at,sent_at,delivered_at,attempts,unit,ending,metrics,snapshot,stage)
 on public.whatsapp_manager_trial to service_role;
create unique index whatsapp_manager_trial_one_in_flight on public.whatsapp_manager_trial ((1))
 where state in ('preparing','sending');
