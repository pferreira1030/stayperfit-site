-- Estado de pagamento do cliente, atualizado só pela função gc-webhook (service role)
create or replace function public.set_client_payment(p_email text, p_status text, p_renov date)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if p_status not in ('ativo','em_falta') then raise exception 'estado inválido'; end if;
  update public.client_data cd
     set data = jsonb_set(jsonb_set(cd.data, '{perfil,pagamento}', to_jsonb(p_status), true),
                          '{perfil,renovacao}', case when p_renov is null then coalesce(cd.data #> '{perfil,renovacao}', 'null'::jsonb) else to_jsonb(p_renov::text) end, true),
         updated_at = now()
   from public.profiles p
   where p.id = cd.client_id and p.role = 'client' and lower(p.email) = lower(p_email);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.set_client_payment(text,text,date) from public, anon, authenticated;
grant execute on function public.set_client_payment(text,text,date) to service_role;
