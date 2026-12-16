-- Contador Pro: subscrição mensal (7,99 €) ou anual (79,99 €) por GoCardless. O preço fica em Negócio > Produtos (chave contador-pro).
insert into public.gc_products (key, name, amount, interval_months, days, sort) values
  ('contador-pro', 'Contador Pro StayPerfit', 799, 1, 33, 10),
  ('contador-pro-anual', 'Contador Pro Anual StayPerfit', 7999, 12, 370, 11)
on conflict (key) do nothing;

-- Liga/desliga o Pro de um aluno (chamado pelo gc-webhook). p_ate = até quando está pago.
create or replace function public.set_contador_pro(p_email text, p_on boolean, p_ate date)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.client_data cd
     set data = jsonb_set(
                  jsonb_set(cd.data, '{permissions}', coalesce(cd.data -> 'permissions', '{}'::jsonb) || jsonb_build_object('contadorPro', p_on), true),
                  '{contadorProAte}', case when p_ate is null then 'null'::jsonb else to_jsonb(p_ate::text) end, true),
         updated_at = now()
    from public.profiles p
   where p.id = cd.client_id and p.role = 'client' and lower(p.email) = lower(p_email);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.set_contador_pro(text, boolean, date) from public, anon, authenticated;
grant execute on function public.set_contador_pro(text, boolean, date) to service_role;

-- Todos os dias: desliga o Pro pago cujo período terminou sem novo pagamento (ofertas do PT, sem data, ficam).
create or replace function public.expire_contador_pro()
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.client_data
     set data = jsonb_set(jsonb_set(data, '{permissions,contadorPro}', 'false'::jsonb, true), '{contadorProAte}', 'null'::jsonb, true),
         updated_at = now()
   where data ? 'permissions'
     and (data #>> '{permissions,contadorPro}') = 'true'
     and coalesce(data ->> 'contadorProAte', '') ~ '^\d{4}-\d{2}-\d{2}$'
     and (data ->> 'contadorProAte')::date < (now() at time zone 'Europe/Lisbon')::date;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.expire_contador_pro() from public, anon, authenticated;
select cron.schedule('expire-contador-pro', '15 0 * * *', 'select public.expire_contador_pro()');

-- ───────── Lucro mínimo garantido ─────────
-- Custo real de cada análise (euros, contado por cima) e plano de cada aluno, para a função food-ai
-- limitar o gasto de IA ao que deixa sempre pelo menos 3 € de lucro por aluno e por mês.
alter table public.food_ai_usage add column if not exists cost numeric not null default 0;
-- ok = análises bem-sucedidas (contam para o limite mensal de fotografias de cada plano)
alter table public.food_ai_usage add column if not exists ok integer not null default 0;
create or replace function public.food_ai_cost(uid uuid, c numeric)
returns void language sql set search_path = '' as $$
  insert into public.food_ai_usage (user_id, day, n, cost, ok) values (uid, (now() at time zone 'Europe/Lisbon')::date, 0, c, 1)
  on conflict (user_id, day) do update set cost = public.food_ai_usage.cost + excluded.cost, ok = public.food_ai_usage.ok + 1
$$;
revoke all on function public.food_ai_cost(uuid, numeric) from public, anon, authenticated;

drop function if exists public.set_contador_pro(text, boolean, date);
create or replace function public.set_contador_pro(p_email text, p_on boolean, p_ate date, p_plano text default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.client_data cd
     set data = jsonb_set(jsonb_set(jsonb_set(cd.data,
                  '{permissions}', coalesce(cd.data -> 'permissions', '{}'::jsonb) || jsonb_build_object('contadorPro', p_on), true),
                  '{contadorProAte}', case when p_ate is null then 'null'::jsonb else to_jsonb(p_ate::text) end, true),
                  '{contadorProPlano}', case when p_plano is null then coalesce(cd.data -> 'contadorProPlano', 'null'::jsonb) else to_jsonb(p_plano) end, true),
         updated_at = now()
    from public.profiles p
   where p.id = cd.client_id and p.role = 'client' and lower(p.email) = lower(p_email);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.set_contador_pro(text, boolean, date, text) from public, anon, authenticated;
grant execute on function public.set_contador_pro(text, boolean, date, text) to service_role;
