// Recuperar password: gera o link de recuperação e envia-o por email (Resend), com o aspeto da marca.
// Responde sempre "ok" (não revela se o email existe) e limita 3 pedidos por email por hora.
import { layout, sendEmail } from './email.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } });
const APP = 'https://app.stayperfit.pt/';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return new Response('method', { status: 405, headers: CORS });
  const b = await req.json().catch(() => null);
  const email = String(b?.email ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 120) return ok();

  const since = encodeURIComponent(new Date(Date.now() - 3600e3).toISOString());
  const recent = await fetch(`${SB}/rest/v1/reset_log?select=id&email=eq.${encodeURIComponent(email)}&ts=gte.${since}`, { headers: H }).then((r) => r.json()).catch(() => []);
  if (Array.isArray(recent) && recent.length >= 3) return ok();
  await fetch(`${SB}/rest/v1/reset_log`, { method: 'POST', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ email }) });

  // só envia a quem tem conta
  const prof = await fetch(`${SB}/rest/v1/profiles?select=id,name&email=ilike.${encodeURIComponent(email)}&limit=1`, { headers: H }).then((r) => r.json()).catch(() => []);
  if (!Array.isArray(prof) || !prof.length) return ok();

  const gl = await fetch(`${SB}/auth/v1/admin/generate_link`, { method: 'POST', headers: H, body: JSON.stringify({ type: 'recovery', email, redirect_to: APP }) });
  const j = await gl.json().catch(() => ({}));
  const link = j?.action_link;
  if (!link) return ok();

  const first = String(prof[0].name ?? '').split(' ')[0];
  await sendEmail({
    to: email,
    subject: 'Recuperar a tua password',
    html: layout({
      preheader: 'Define uma nova password para entrares na app.',
      title: first ? `Olá ${first}, define a tua nova password` : 'Define a tua nova password',
      bodyHtml: `<p style="margin:0 0 12px">Recebemos um pedido para recuperar a password da tua conta StayPerfit.</p>
<p style="margin:0">Carrega no botão para escolher uma nova password. O link é válido por pouco tempo. Se não foste tu, ignora este email: a tua password continua igual.</p>`,
      cta: { label: 'Escolher nova password', url: link },
      footer: 'Email automático da StayPerfit',
    }),
  });
  return ok();
});
