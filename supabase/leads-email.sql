-- Leads passam a ser por email (telefone opcional)
alter table public.leads add column if not exists email text;
alter table public.leads alter column phone drop not null;
alter table public.leads drop constraint if exists leads_email_check;
alter table public.leads add constraint leads_email_check
  check (email is null or (length(email) <= 120 and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'));
