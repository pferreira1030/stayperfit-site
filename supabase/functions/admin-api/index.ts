// StayPerfit — API de administração (Edge Function)
// Só o gestor (app_metadata.role = 'admin') pode usar. Usa a service role, que nunca sai do servidor.
import { createClient } from 'jsr:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASS = 8;

function tempPassword(len = 12): string {
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

async function findUserByEmail(email: string) {
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const u = data.users.find((x) => (x.email || '').toLowerCase() === email.toLowerCase());
    if (u) return u;
    if (data.users.length < 1000) break;
  }
  return null;
}

async function upsertProfile(id: string, role: string, email: string, name: string, data?: unknown) {
  const p = await admin.from('profiles').upsert({ id, role, email, name }, { onConflict: 'id' });
  if (p.error) throw p.error;
  if (role === 'client') {
    const exists = await admin.from('client_data').select('client_id').eq('client_id', id).maybeSingle();
    if (exists.error) throw exists.error;
    if (!exists.data) {
      const d = await admin.from('client_data').insert({ client_id: id, data: data ?? {} });
      if (d.error) throw d.error;
    } else if (data !== undefined) {
      const d = await admin.from('client_data').update({ data }).eq('client_id', id);
      if (d.error) throw d.error;
    }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405);

  // 1) Quem chama tem de ser gestor
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: who, error: whoErr } = await admin.auth.getUser(token);
  if (whoErr || !who?.user) return json({ error: 'Sessão inválida' }, 401);
  if (who.user.app_metadata?.role !== 'admin') return json({ error: 'Sem permissão' }, 403);

  // O dono vê tudo; um Personal Trainer só mexe nos alunos que lhe estão atribuídos.
  const isOwner = String(who.user.email || '').toLowerCase() === 'pferreira1030@gmail.com';
  const ownsClient = async (id: string) => {
    if (isOwner) return true;
    const { data } = await admin.from('profiles').select('role,coach_id').eq('id', id).maybeSingle();
    return !!data && data.role === 'client' && data.coach_id === who.user.id;
  };

  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'Pedido inválido' }, 400); }
  const { action } = body;

  try {
    switch (action) {
      case 'create_user': {
        const email = String(body.email || '').trim().toLowerCase();
        const name = String(body.name || '').trim();
        const role = body.role === 'admin' ? 'admin' : 'client';
        if (role === 'admin' && !isOwner) return json({ error: 'Só o administrador pode criar Personal Trainers' }, 403);
        const password = String(body.password || '');
        if (!EMAIL.test(email)) return json({ error: 'Email inválido' }, 400);
        if (!name) return json({ error: 'Falta o nome' }, 400);
        if (password.length < MIN_PASS) return json({ error: `A password precisa de pelo menos ${MIN_PASS} caracteres` }, 400);
        const { data, error } = await admin.auth.admin.createUser({
          email, password, email_confirm: true, app_metadata: { role }, user_metadata: { name },
        });
        if (error) return json({ error: /already|registered|exists/i.test(error.message) ? 'Este email já tem conta' : error.message }, 400);
        await upsertProfile(data.user.id, role, email, name, role === 'client' ? (body.data ?? {}) : undefined);
        if (role === 'client') await admin.from('profiles').update({ coach_id: who.user.id }).eq('id', data.user.id);
        return json({ ok: true, id: data.user.id });
      }

      case 'delete_user': {
        const id = String(body.id || '');
        if (!id) return json({ error: 'Falta o id' }, 400);
        if (id === who.user.id) return json({ error: 'Não podes apagar a tua própria conta' }, 400);
        if (!(await ownsClient(id))) return json({ error: 'Sem permissão para este aluno' }, 403);
        const { error } = await admin.auth.admin.deleteUser(id);
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true });
      }

      case 'set_password': {
        const id = String(body.id || ''), password = String(body.password || '');
        if (!id) return json({ error: 'Falta o id' }, 400);
        if (password.length < MIN_PASS) return json({ error: `A password precisa de pelo menos ${MIN_PASS} caracteres` }, 400);
        if (!(await ownsClient(id))) return json({ error: 'Sem permissão para este aluno' }, 403);
        const { error } = await admin.auth.admin.updateUserById(id, { password });
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true });
      }

      // ── Migração (a partir do Firebase) ──
      case 'import_user': {
        if (!isOwner) return json({ error: 'Sem permissão' }, 403);
        const email = String(body.email || '').trim().toLowerCase();
        const name = String(body.name || email).trim();
        const role = body.role === 'admin' ? 'admin' : 'client';
        if (!EMAIL.test(email)) return json({ error: `Email inválido: ${email}` }, 400);
        let user = await findUserByEmail(email);
        let temp: string | null = null;
        if (!user) {
          temp = tempPassword();
          const { data, error } = await admin.auth.admin.createUser({
            email, password: temp, email_confirm: true, app_metadata: { role }, user_metadata: { name },
          });
          if (error) return json({ error: error.message }, 400);
          user = data.user;
        } else if (user.app_metadata?.role !== role && user.id !== who.user.id) {
          await admin.auth.admin.updateUserById(user.id, { app_metadata: { ...user.app_metadata, role } });
        }
        await upsertProfile(user.id, user.app_metadata?.role === 'admin' && role !== 'admin' ? 'admin' : role, email, name, role === 'client' ? (body.data ?? {}) : undefined);
        return json({ ok: true, id: user.id, created: temp !== null, tempPassword: temp });
      }

      case 'import_setting': {
        if (!isOwner) return json({ error: 'Sem permissão' }, 403);
        const key = String(body.key || '');
        if (!['brand', 'exercicios', 'alimentos'].includes(key)) return json({ error: 'Chave inválida' }, 400);
        const { error } = await admin.from('app_settings').upsert({ key, value: body.value ?? null }, { onConflict: 'key' });
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true });
      }

      case 'import_receita': {
        if (!isOwner) return json({ error: 'Sem permissão' }, 403);
        const id = String(body.id || '');
        if (!id) return json({ error: 'Falta o id' }, 400);
        const { error } = await admin.from('receitas').upsert({ id, data: body.data ?? {} }, { onConflict: 'id' });
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true });
      }

      default:
        return json({ error: 'Ação desconhecida' }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: 'Erro no servidor' }, 500);
  }
});
