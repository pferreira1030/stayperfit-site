-- StayPerfit — esquema da app de clientes (Supabase)
-- Cada cliente tem a sua linha em client_data; o cliente só lê/escreve a sua.
-- Depende de supabase/schema.sql (função public.is_admin()).

-- ───────── Tabelas ─────────
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  role       text not null check (role in ('admin','client')),
  email      text not null,
  name       text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.client_data (
  client_id  uuid primary key references public.profiles(id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.app_settings (          -- brand, exercicios, alimentos
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.receitas (
  id         text primary key,
  data       jsonb not null,
  updated_at timestamptz not null default now()
);

-- ───────── O que um cliente pode escrever na sua linha ─────────
-- Tudo o resto (perfil, permissões, planos, suplementação…) só o gestor altera.
create or replace function public.restrict_client_update(old_d jsonb, new_d jsonb)
returns jsonb
language plpgsql immutable
set search_path = ''
as $$
declare
  res  jsonb := coalesce(old_d, '{}'::jsonb);
  perm jsonb := coalesce(old_d -> 'permissions', '{}'::jsonb);
  k    text;
begin
  foreach k in array array['treinoHistory', 'treinoSemanaAtual', 'calLog'] loop
    if new_d ? k then res := jsonb_set(res, array[k], new_d -> k, true); end if;
  end loop;
  if (perm ->> 'diario') = 'true' and new_d ? 'diario' then
    res := jsonb_set(res, '{diario}', new_d -> 'diario', true);
  end if;
  if (perm ->> 'questionario') = 'true' and new_d ? 'questionario' then
    res := jsonb_set(res, '{questionario}', new_d -> 'questionario', true);
  end if;
  if (perm ->> 'alimentar') = 'true' then
    foreach k in array array['planoTreino', 'planoDescanso'] loop
      if new_d ? k then res := jsonb_set(res, array[k], new_d -> k, true); end if;
    end loop;
  end if;
  if (perm ->> 'treino') = 'true' and new_d ? 'treinoPlano' then
    res := jsonb_set(res, '{treinoPlano}', new_d -> 'treinoPlano', true);
  end if;
  -- corrida: o cliente só acrescenta/edita os seus registos, não o plano
  if jsonb_typeof(new_d -> 'corrida') = 'object' then
    res := jsonb_set(res, '{corrida}',
             coalesce(old_d -> 'corrida', '{}'::jsonb)
             || jsonb_build_object('registos', coalesce(new_d -> 'corrida' -> 'registos', '[]'::jsonb)), true);
  end if;
  -- anamnese: fica na tabela anamneses (o aluno não a lê); aqui só a marca de que foi enviada, uma vez
  if jsonb_typeof(new_d -> 'anamneseEnviada') = 'string' and not (coalesce(old_d, '{}'::jsonb) ? 'anamneseEnviada') then
    res := jsonb_set(res, '{anamneseEnviada}', new_d -> 'anamneseEnviada', true);
  end if;
  return res;
end $$;

create or replace function public.client_data_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  -- Só limita utilizadores autenticados que não são gestores (service role e cron passam)
  if (select auth.role()) = 'authenticated' and not public.is_admin() then
    new.client_id := old.client_id;
    new.data := public.restrict_client_update(old.data, new.data);
  end if;
  return new;
end $$;

drop trigger if exists client_data_guard on public.client_data;
create trigger client_data_guard before update on public.client_data
  for each row execute function public.client_data_guard();

-- ───────── RLS ─────────
alter table public.profiles     enable row level security;
alter table public.client_data  enable row level security;
alter table public.app_settings enable row level security;
alter table public.receitas     enable row level security;

do $$
declare t text;
begin
  foreach t in array array['profiles','client_data','app_settings','receitas'] loop
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format('create policy admin_all on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t);
  end loop;
end $$;

drop policy if exists own_profile on public.profiles;
create policy own_profile on public.profiles for select to authenticated using (id = (select auth.uid()));

-- Cliente: lê e atualiza só a sua linha, e só enquanto o pagamento não estiver "em_falta"
drop policy if exists own_data_select on public.client_data;
create policy own_data_select on public.client_data for select to authenticated
  using (client_id = (select auth.uid()) and coalesce(data -> 'perfil' ->> 'pagamento', 'ativo') <> 'em_falta');
drop policy if exists own_data_update on public.client_data;
create policy own_data_update on public.client_data for update to authenticated
  using (client_id = (select auth.uid()) and coalesce(data -> 'perfil' ->> 'pagamento', 'ativo') <> 'em_falta')
  with check (client_id = (select auth.uid()));

-- Definições partilhadas e receitas: qualquer utilizador autenticado lê
drop policy if exists read_settings on public.app_settings;
create policy read_settings on public.app_settings for select to authenticated using (true);
drop policy if exists read_receitas on public.receitas;
create policy read_receitas on public.receitas for select to authenticated using (true);

-- ───────── Privilégios ─────────
revoke all on public.profiles, public.client_data, public.app_settings, public.receitas from anon;
grant select, insert, update, delete on public.profiles, public.client_data, public.app_settings, public.receitas to authenticated;

-- ───────── Tempo real ─────────
do $$
declare t text;
begin
  foreach t in array array['profiles','client_data','app_settings','receitas'] loop
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ───────── Bloquear clientes com renovação passada (todas as noites) ─────────
create or replace function public.block_expired_clients()
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare n integer;
begin
  update public.client_data
     set data = jsonb_set(data, '{perfil,pagamento}', '"em_falta"', true)
   where data -> 'perfil' ->> 'pagamento' = 'ativo'
     and data -> 'perfil' ->> 'renovacao' ~ '^\d{4}-\d{2}-\d{2}$'
     and (data -> 'perfil' ->> 'renovacao')::date < current_date;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.block_expired_clients() from public, anon, authenticated;

create extension if not exists pg_cron;
select cron.unschedule('block-expired-clients') where exists (select 1 from cron.job where jobname = 'block-expired-clients');
select cron.schedule('block-expired-clients', '5 0 * * *', 'select public.block_expired_clients()');
