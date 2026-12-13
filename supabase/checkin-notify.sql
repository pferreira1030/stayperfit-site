-- Aviso ao PT quando o aluno submete um check-in (novo item em client_data.data.questionario)
create or replace function public.notify_new_checkin() returns trigger language plpgsql security definer set search_path = public, extensions as $f$
declare ci jsonb;
begin
  ci := new.data->'questionario'->-1;
  perform net.http_post(
    url := 'https://vtiyxktfhbojpsqkhddy.supabase.co/functions/v1/notify-checkin',
    headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret','<WEBHOOK_SECRET>'),
    body := jsonb_build_object('client_id', new.client_id, 'checkin', (ci - 'fotos') || jsonb_build_object('fotos_count', coalesce(jsonb_array_length(ci->'fotos'),0))));
  return new;
exception when others then return new;
end $f$;
revoke all on function public.notify_new_checkin() from public, anon, authenticated;
drop trigger if exists client_data_checkin on public.client_data;
create trigger client_data_checkin after update on public.client_data for each row
  when (jsonb_typeof(new.data->'questionario') = 'array' and jsonb_array_length(new.data->'questionario') > coalesce(jsonb_array_length(old.data->'questionario'),0))
  execute function public.notify_new_checkin();
