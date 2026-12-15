-- Negócio (GoCardless): produtos geridos na app e controlo de novas tentativas de cobrança
create table if not exists public.gc_products (
  key text primary key,
  name text not null,
  amount integer not null check (amount > 0),            -- cêntimos
  interval_months integer not null default 1 check (interval_months in (1,2,3,4,6,12)),
  days integer not null default 33,                       -- dias de acesso por cada pagamento
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.gc_products enable row level security;
drop policy if exists gc_products_read on public.gc_products;
create policy gc_products_read on public.gc_products for select to anon, authenticated using (active);
insert into public.gc_products (key, name, amount, interval_months, days, sort) values
  ('mensal', 'Coaching Mensal StayPerfit', 3500, 1, 33, 1),
  ('trimestral', 'Coaching Trimestral StayPerfit', 9900, 3, 95, 2)
on conflict (key) do nothing;

-- Pagamentos falhados que já tiveram uma nova tentativa automática
create table if not exists public.gc_retries (payment_id text primary key, created_at timestamptz not null default now());
alter table public.gc_retries enable row level security;

-- Lembrete diário do check-in semanal (09:00 UTC); <WEBHOOK_SECRET> = o mesmo das outras funções
select cron.schedule('checkin-reminder', '0 9 * * *', $$select net.http_post(
  url := 'https://vtiyxktfhbojpsqkhddy.supabase.co/functions/v1/checkin-reminder',
  headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret','<WEBHOOK_SECRET>'),
  body := '{}'::jsonb)$$);
