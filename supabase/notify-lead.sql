create extension if not exists pg_net with schema extensions;
create or replace function public.notify_new_lead() returns trigger language plpgsql security definer set search_path = public, extensions as $f$
begin
  perform net.http_post(
    url := 'https://vtiyxktfhbojpsqkhddy.supabase.co/functions/v1/notify-lead',
    headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret','<WEBHOOK_SECRET>'),
    body := to_jsonb(new));
  return new;
exception when others then return new;
end $f$;
revoke all on function public.notify_new_lead() from public, anon, authenticated;
drop trigger if exists leads_notify on public.leads;
create trigger leads_notify after insert on public.leads for each row execute function public.notify_new_lead();
