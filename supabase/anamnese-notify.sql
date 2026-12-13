-- Aviso ao PT quando o aluno submete a anamnese (client_data.data.anamnese passa a existir)
create or replace function public.notify_new_anamnese() returns trigger language plpgsql security definer set search_path = public, extensions as $f$
begin
  perform net.http_post(
    url := 'https://vtiyxktfhbojpsqkhddy.supabase.co/functions/v1/notify-anamnese',
    headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret','<WEBHOOK_SECRET>'),
    body := jsonb_build_object('client_id', new.client_id, 'anamnese', new.data->'anamnese'));
  return new;
exception when others then return new;
end $f$;
revoke all on function public.notify_new_anamnese() from public, anon, authenticated;
drop trigger if exists client_data_anamnese on public.client_data;
create trigger client_data_anamnese after update on public.client_data for each row
  when (new.data ? 'anamnese' and not (coalesce(old.data,'{}'::jsonb) ? 'anamnese'))
  execute function public.notify_new_anamnese();
