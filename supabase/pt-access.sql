-- Dono (administrador) vs Personal Trainer: o PT só acede aos alunos que lhe estão atribuídos.
create or replace function public.is_owner() returns boolean language sql stable set search_path = '' as $$
  select coalesce((select auth.jwt()) -> 'app_metadata' ->> 'role', '') = 'admin'
     and lower(coalesce((select auth.jwt()) ->> 'email', '')) = 'pferreira1030@gmail.com'
$$;

-- profiles
drop policy if exists admin_all on public.profiles;
create policy owner_all on public.profiles for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy pt_clients_select on public.profiles for select to authenticated using (public.is_admin() and coach_id = auth.uid());

-- dados dos alunos
drop policy if exists admin_all on public.client_data;
create policy owner_all on public.client_data for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy pt_clients_all on public.client_data for all to authenticated
  using (public.is_admin() and public.is_coach_of(client_id)) with check (public.is_admin() and public.is_coach_of(client_id));

-- definições, receitas, leads e finanças: só o dono escreve/lê
drop policy if exists admin_all on public.app_settings;
create policy owner_all on public.app_settings for all to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists admin_all on public.receitas;
create policy owner_all on public.receitas for all to authenticated using (public.is_owner()) with check (public.is_owner());
do $$ declare t text; begin
  foreach t in array array['leads','spf_campaigns','spf_clients','spf_finances','spf_fixed_expenses','spf_live','spf_tasks','spf_videos','spf_visits'] loop
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format('create policy owner_all on public.%I for all to authenticated using (public.is_owner()) with check (public.is_owner())', t);
  end loop;
end $$;
