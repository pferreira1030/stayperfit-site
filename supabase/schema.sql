-- StayPerfit — esquema do Supabase (site + gestor)
-- Segurança: RLS ligada em todas as tabelas.
--   · visitantes (anon): só podem INSERIR contactos e visitas; não leem nada.
--   · gestor: utilizador autenticado com app_metadata.role = 'admin' (definido só no servidor).

-- ───────── Tabelas ─────────
create table if not exists public.leads (
  id         bigint generated always as identity primary key,
  name       text not null,
  phone      text not null,
  source     text,
  date       text,
  "time"     text,
  status     text not null default 'Novo',
  notes      text,
  created_at timestamptz not null default now(),
  constraint leads_name_len   check (char_length(name)  between 1 and 120),
  constraint leads_phone_fmt  check (phone ~ '^[0-9+() .-]{6,30}$'),
  constraint leads_source_len check (source is null or char_length(source) <= 80),
  constraint leads_notes_len  check (notes  is null or char_length(notes)  <= 4000)
);

create table if not exists public.spf_visits (
  id         bigint primary key,
  date       text, page text, ref text, device text, os text, ua text,
  created_at text
);

create table if not exists public.spf_live (
  id     text primary key,
  ts     timestamptz,
  page   text,
  device text
);

create table if not exists public.spf_clients (
  id bigint primary key,
  name text, contact text, email text,
  billing text, price text, "start" text, renew text,
  pay text, notes text, created_at text
);
create table if not exists public.spf_videos (
  id bigint primary key,
  title text, status text, date text, "time" text,
  "desc" text, cover text, created_at text
);
create table if not exists public.spf_campaigns (
  id bigint primary key,
  name text, platform text, status text, date text,
  objective text, budget text, "budgetType" text,
  notes text, adsets jsonb, created_at text
);
create table if not exists public.spf_finances (
  id bigint primary key,
  date text, type text, "desc" text, cat text,
  value text, created_at text
);
create table if not exists public.spf_tasks (
  id bigint primary key,
  name text, assign text, due text, col text,
  prio text, "completedAt" bigint, created_at text
);
create table if not exists public.spf_fixed_expenses (
  id bigint primary key,
  name text, value text, "start" text, cat text,
  recur text, "end" text, notes text, created_at text
);

create index if not exists leads_created_idx on public.leads (created_at desc);
create index if not exists spf_live_ts_idx   on public.spf_live (ts desc);

-- ───────── Função: é o gestor? ─────────
create or replace function public.is_admin()
returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce((select auth.jwt()) -> 'app_metadata' ->> 'role', '') = 'admin'
$$;

-- ───────── RLS ─────────
alter table public.leads              enable row level security;
alter table public.spf_visits         enable row level security;
alter table public.spf_live           enable row level security;
alter table public.spf_clients        enable row level security;
alter table public.spf_videos         enable row level security;
alter table public.spf_campaigns      enable row level security;
alter table public.spf_finances       enable row level security;
alter table public.spf_tasks          enable row level security;
alter table public.spf_fixed_expenses enable row level security;

-- Gestor: acesso total a tudo
do $$
declare t text;
begin
  foreach t in array array['leads','spf_visits','spf_live','spf_clients','spf_videos','spf_campaigns','spf_finances','spf_tasks','spf_fixed_expenses']
  loop
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format('create policy admin_all on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t);
  end loop;
end $$;

-- Visitantes: só inserir
drop policy if exists anon_insert_leads on public.leads;
create policy anon_insert_leads on public.leads for insert to anon
  with check (status = 'Novo' and notes is null);

drop policy if exists anon_insert_visits on public.spf_visits;
create policy anon_insert_visits on public.spf_visits for insert to anon with check (true);

-- Presença em tempo real: sem acesso direto à tabela; só através de duas funções seguras
drop policy if exists anon_live_insert on public.spf_live;
drop policy if exists anon_live_update on public.spf_live;
drop policy if exists anon_live_delete on public.spf_live;

create or replace function public.spf_heartbeat(sid text, p_page text, p_device text)
returns void
language sql security definer
set search_path = ''
as $$
  delete from public.spf_live where ts < now() - interval '1 day';
  insert into public.spf_live (id, ts, page, device)
  values (left(sid, 64), now(), left(coalesce(p_page, '/'), 200), left(coalesce(p_device, ''), 30))
  on conflict (id) do update set ts = now(), page = excluded.page, device = excluded.device;
$$;

create or replace function public.spf_leave(sid text)
returns void
language sql security definer
set search_path = ''
as $$
  delete from public.spf_live where id = left(sid, 64);
$$;

revoke all on function public.spf_heartbeat(text, text, text) from public;
revoke all on function public.spf_leave(text) from public;
grant execute on function public.spf_heartbeat(text, text, text) to anon, authenticated;
grant execute on function public.spf_leave(text) to anon, authenticated;

-- ───────── Privilégios (menos é mais) ─────────
revoke all on public.leads, public.spf_visits, public.spf_live, public.spf_clients, public.spf_videos,
              public.spf_campaigns, public.spf_finances, public.spf_tasks, public.spf_fixed_expenses from anon;
grant insert on public.leads      to anon;
grant insert on public.spf_visits to anon;

grant all on public.leads, public.spf_visits, public.spf_live, public.spf_clients, public.spf_videos,
             public.spf_campaigns, public.spf_finances, public.spf_tasks, public.spf_fixed_expenses to authenticated;
grant usage, select on all sequences in schema public to authenticated;
