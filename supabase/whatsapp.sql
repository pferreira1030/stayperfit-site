-- Contactos do WhatsApp (só a função wa-webhook, com service role, lê e escreve)
create table if not exists public.wa_contacts (
  wa_id text primary key,
  last_seen timestamptz not null default now(),
  last_away timestamptz,
  last_msg_id text
);
alter table public.wa_contacts enable row level security;
revoke all on public.wa_contacts from anon, authenticated;
