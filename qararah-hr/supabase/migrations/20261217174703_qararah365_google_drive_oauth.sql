-- OAuth refresh tokens are encrypted by the HR server before insertion.
-- Only the server's service-role key can access this table.
create table if not exists public.qararah365_google_drive_auth (
  user_id uuid primary key references auth.users(id) on delete cascade,
  encrypted_refresh_token text not null check (length(encrypted_refresh_token) between 50 and 10000),
  google_email text not null check (length(google_email) between 5 and 320),
  connected_at timestamptz not null default now()
);

alter table public.qararah365_google_drive_auth enable row level security;
revoke all on public.qararah365_google_drive_auth from public, anon, authenticated;
grant select, insert, update, delete on public.qararah365_google_drive_auth to service_role;
