-- Marca o envio do email de seguimento (15 dias depois do Projeto 15 dias)
alter table public.leads add column if not exists followup_sent_at timestamptz;
-- Job diário (10:00 UTC); <WEBHOOK_SECRET> = o mesmo da função notify-lead
select cron.schedule('followup-15d', '0 10 * * *', $$select net.http_post(
  url := 'https://vtiyxktfhbojpsqkhddy.supabase.co/functions/v1/followup-15d',
  headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret','<WEBHOOK_SECRET>'),
  body := '{}'::jsonb)$$);
