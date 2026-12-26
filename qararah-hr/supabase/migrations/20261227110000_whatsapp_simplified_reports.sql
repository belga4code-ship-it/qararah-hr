alter table public.whatsapp_report_users
  add column if not exists simplified_reports boolean not null default false;
