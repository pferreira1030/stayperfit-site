-- Chat PT <-> aluno + PT responsável por cada aluno
alter table public.profiles add column if not exists coach_id uuid references public.profiles(id) on delete set null;

-- Quem é o PT do utilizador autenticado (sem recursão nas políticas)
create or replace function public.my_coach() returns uuid language sql stable security definer set search_path = public as
$$ select coach_id from public.profiles where id = auth.uid() $$;
create or replace function public.is_coach_of(cid uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.profiles where id = cid and coach_id = auth.uid()) $$;
revoke all on function public.my_coach(), public.is_coach_of(uuid) from public, anon;
grant execute on function public.my_coach(), public.is_coach_of(uuid) to authenticated;

-- O aluno vê o perfil do seu PT (nome)
drop policy if exists coach_profile on public.profiles;
create policy coach_profile on public.profiles for select to authenticated using (id = public.my_coach());

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  client_id uuid not null references public.profiles(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  sender_role text not null check (sender_role in ('client','pt')),
  body text not null check (length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists messages_thread_idx on public.messages (client_id, created_at desc);
alter table public.messages enable row level security;

drop policy if exists msg_client_select on public.messages;
drop policy if exists msg_client_insert on public.messages;
drop policy if exists msg_client_read on public.messages;
drop policy if exists msg_pt_select on public.messages;
drop policy if exists msg_pt_insert on public.messages;
drop policy if exists msg_pt_read on public.messages;
create policy msg_client_select on public.messages for select to authenticated using (client_id = auth.uid());
create policy msg_client_insert on public.messages for insert to authenticated
  with check (client_id = auth.uid() and sender_id = auth.uid() and sender_role = 'client' and public.my_coach() is not null);
create policy msg_client_read on public.messages for update to authenticated
  using (client_id = auth.uid() and sender_role = 'pt') with check (client_id = auth.uid() and sender_role = 'pt');
create policy msg_pt_select on public.messages for select to authenticated using (public.is_admin() and public.is_coach_of(client_id));
create policy msg_pt_insert on public.messages for insert to authenticated
  with check (public.is_admin() and public.is_coach_of(client_id) and sender_id = auth.uid() and sender_role = 'pt');
create policy msg_pt_read on public.messages for update to authenticated
  using (public.is_admin() and public.is_coach_of(client_id) and sender_role = 'client')
  with check (public.is_admin() and public.is_coach_of(client_id) and sender_role = 'client');

-- Só o "lido" pode mudar; e limite anti-abuso (20 mensagens por minuto por utilizador)
create or replace function public.messages_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.client_id is distinct from old.client_id or new.sender_id is distinct from old.sender_id or new.sender_role is distinct from old.sender_role
       or new.body is distinct from old.body or new.created_at is distinct from old.created_at then
      raise exception 'Só é possível marcar como lida';
    end if;
    return new;
  end if;
  if (select count(*) from public.messages where sender_id = new.sender_id and created_at > now() - interval '1 minute') >= 20 then
    raise exception 'Demasiadas mensagens. Aguarda um momento.';
  end if;
  return new;
end $$;
drop trigger if exists messages_guard on public.messages;
create trigger messages_guard before insert or update on public.messages for each row execute function public.messages_guard();

do $$ begin
  begin alter publication supabase_realtime add table public.messages; exception when duplicate_object then null; end;
end $$;
