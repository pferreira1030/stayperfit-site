# Supabase — StayPerfit

Projeto: `vtiyxktfhbojpsqkhddy` (UE, Irlanda). O esquema e as regras de segurança estão em `schema.sql`
(é idempotente: pode voltar a ser executado).

## Segurança
- RLS ligada em todas as tabelas.
- Visitantes (chave pública `anon`) só podem **inserir** contactos e visitas. Não conseguem ler nada.
- A presença em tempo real usa as funções `spf_heartbeat` e `spf_leave` (sem acesso direto à tabela).
- O gestor é um utilizador do Supabase Auth com `app_metadata.role = 'admin'`.
- Registos públicos de contas estão desligados (Authentication → Sign In / Providers → "Allow new users to sign up" desligado).

## Criar/atribuir o gestor
1. Supabase → Authentication → Users → **Add user** → *Create new user* (email + password forte, marcar *Auto Confirm User*).
2. No SQL Editor:
   ```sql
   update auth.users
   set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
   where email = 'O_TEU_EMAIL';
   ```
3. Entrar em `/admin` com esse email e password (terminar sessão e entrar de novo se já estava aberta).
