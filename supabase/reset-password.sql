create table if not exists public.reset_log (id bigint generated always as identity primary key, email text not null, ts timestamptz not null default now());
alter table public.reset_log enable row level security;
create index if not exists reset_log_idx on public.reset_log (email, ts);
