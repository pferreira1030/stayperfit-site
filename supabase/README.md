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

## App de clientes (StayPerfitapp)
Estrutura em `app.sql`; função de administração em `functions/admin-api/index.ts`.

- `profiles`, `client_data` (uma linha por cliente), `app_settings` (marca, alimentos, exercícios) e `receitas`, todas com RLS.
- O cliente só lê e escreve a sua linha, e só enquanto o pagamento não estiver `em_falta`. Um *trigger* limita o que ele pode alterar
  (diário, treinos, check-ins, registos de corrida e, se tiver permissão, os planos). Perfil e permissões só o gestor altera.
- Todas as noites (00:05) o servidor passa a `em_falta` os clientes com a renovação ultrapassada (`block_expired_clients`).
- Contas de clientes são criadas/apagadas pela Edge Function `admin-api` (só aceita gestores). A chave de serviço nunca sai do servidor.
- Para publicar de novo a função: `supabase functions deploy admin-api` (ou a API de gestão) com o conteúdo de `functions/admin-api/index.ts`.

### Migrar do Firebase
1. Garante que o gestor existe (secção acima).
2. Abre `https://pferreira1030.github.io/StayPerfitapp/next/migrar.html`, entra no Firebase e no Supabase e carrega em **Migrar agora**.
3. Guarda a lista de passwords temporárias e envia a cada cliente (a página gera a mensagem de WhatsApp).
4. Testa a app nova em `/next/`. Quando estiver tudo bem, a app nova passa a ser a página principal.
