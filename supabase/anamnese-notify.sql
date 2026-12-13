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
  foreach k in array array['treinoHistory', 'treinoSemanaAtual'] loop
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

-- Anamnese numa tabela própria: o aluno só a envia (uma vez) e não a consegue ler; o PT do aluno e o administrador leem
create table if not exists public.anamneses (
  client_id uuid primary key references public.profiles(id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.anamneses enable row level security;
revoke all on public.anamneses from anon;
drop policy if exists anam_insert_own on public.anamneses;
create policy anam_insert_own on public.anamneses for insert to authenticated with check (client_id = auth.uid());
drop policy if exists anam_staff_select on public.anamneses;
create policy anam_staff_select on public.anamneses for select to authenticated using (public.is_owner() or public.is_coach_of(client_id));
drop policy if exists anam_staff_write on public.anamneses;
create policy anam_staff_write on public.anamneses for update to authenticated using (public.is_owner() or public.is_coach_of(client_id));
drop policy if exists anam_staff_delete on public.anamneses;
create policy anam_staff_delete on public.anamneses for delete to authenticated using (public.is_owner() or public.is_coach_of(client_id));

-- passa as anamneses já guardadas em client_data para a tabela nova
insert into public.anamneses (client_id, data)
  select client_id, data->'anamnese' from public.client_data where jsonb_typeof(data->'anamnese') = 'object'
  on conflict (client_id) do nothing;
alter table public.client_data disable trigger client_data_guard;
update public.client_data set data = (data - 'anamnese') || jsonb_build_object('anamneseEnviada', coalesce(data->'anamnese'->>'data', to_char(now(),'YYYY-MM-DD')))
  where jsonb_typeof(data->'anamnese') = 'object';
alter table public.client_data enable trigger client_data_guard;

-- aviso ao PT passa a sair da tabela nova
create or replace function public.notify_new_anamnese() returns trigger language plpgsql security definer set search_path = public, extensions as $f$
begin
  perform net.http_post(
    url := 'https://vtiyxktfhbojpsqkhddy.supabase.co/functions/v1/notify-anamnese',
    headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret','<WEBHOOK_SECRET>'),
    body := jsonb_build_object('client_id', new.client_id, 'anamnese', new.data));
  return new;
exception when others then return new;
end $f$;
revoke all on function public.notify_new_anamnese() from public, anon, authenticated;
drop trigger if exists client_data_anamnese on public.client_data;
drop trigger if exists anamneses_notify on public.anamneses;
create trigger anamneses_notify after insert on public.anamneses for each row execute function public.notify_new_anamnese();
