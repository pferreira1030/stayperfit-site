-- Contador de calorias (aluno)
-- Depende de app.sql (restrict_client_update já aceita 'calLog') e de schema.sql (public.is_admin()).

-- 1) Produtos por código de barras: base partilhada (Open Food Facts + produtos que os alunos criam)
create table if not exists public.foods_pt (
  code       text primary key check (code ~ '^[0-9]{6,14}$'),
  name       text not null check (length(name) between 1 and 120),
  brand      text check (brand is null or length(brand) <= 80),
  kcal       numeric not null check (kcal >= 0 and kcal <= 950),   -- por 100 g
  p          numeric not null default 0 check (p >= 0 and p <= 100),
  h          numeric not null default 0 check (h >= 0 and h <= 100),
  g          numeric not null default 0 check (g >= 0 and g <= 100),
  source     text not null default 'manual' check (source in ('manual', 'off')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
alter table public.foods_pt enable row level security;
drop policy if exists foods_read on public.foods_pt;
create policy foods_read on public.foods_pt for select to authenticated using (true);
drop policy if exists foods_insert on public.foods_pt;
create policy foods_insert on public.foods_pt for insert to authenticated
  with check (created_by = (select auth.uid()));
drop policy if exists admin_all on public.foods_pt;
create policy admin_all on public.foods_pt for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- 2) Utilização da análise de fotografias com IA (limite diário por aluno; só a função food-ai escreve)
create table if not exists public.food_ai_usage (
  user_id uuid not null,
  day     date not null,
  n       integer not null default 0,
  primary key (user_id, day)
);
alter table public.food_ai_usage enable row level security;

-- Incrementa e devolve o total do dia (chamada pela função com a service role)
create or replace function public.food_ai_bump(uid uuid)
returns integer
language sql
set search_path = ''
as $$
  insert into public.food_ai_usage (user_id, day, n) values (uid, (now() at time zone 'Europe/Lisbon')::date, 1)
  on conflict (user_id, day) do update set n = public.food_ai_usage.n + 1
  returning n
$$;
revoke all on function public.food_ai_bump(uuid) from public, anon, authenticated;
