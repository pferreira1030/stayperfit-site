// Chamado pelo trigger da BD quando um aluno submete um check-in: email (e push) ao PT responsável.
import webpush from 'npm:web-push@3.6.7';
import { esc, layout, rows, sendEmail } from './email.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const H = { apikey: SRK, Authorization: `Bearer ${SRK}` };
const get = (path: string) => fetch(`${SB}/rest/v1/${path}`, { headers: H }).then((r) => r.json());
webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? 'mailto:avisos@stayperfit.pt', Deno.env.get('VAPID_PUBLIC')!, Deno.env.get('VAPID_PRIVATE')!);
const OWNER = 'pferreira1030@gmail.com';
const NAMES: Record<string, string> = { fome: 'Fome', energia: 'Energia', alimentacao: 'Alimentação', treinos: 'Treinos', sono: 'Sono', humor: 'Humor', dieta: 'Dieta' };

Deno.serve(async (req) => {
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) return new Response('unauthorized', { status: 401 });
  const b = await req.json().catch(() => null);
  if (!b?.client_id) return new Response('bad request', { status: 400 });
  const q = b.checkin ?? {};
  const [client] = await get(`profiles?select=id,name,coach_id&id=eq.${b.client_id}`);
  if (!client) return new Response('no client', { status: 200 });

  // destinatário: PT responsável; sem PT, o administrador
  let to: { id?: string; email: string; name?: string } | null = null;
  if (client.coach_id) { const [c] = await get(`profiles?select=id,email,name&id=eq.${client.coach_id}`); if (c?.email) to = c; }
  if (!to) { const [o] = await get(`profiles?select=id,email,name&email=eq.${OWNER}`); to = o ?? { email: OWNER }; }

  const vals = Object.keys(NAMES).map((k) => [k, parseFloat(q[k])] as [string, number]).filter(([, v]) => v > 0);
  const avg = vals.length ? Math.round(vals.reduce((a, [, v]) => a + v, 0) / vals.length * 10) / 10 : null;
  const items: [string, string][] = vals.map(([k, v]) => [NAMES[k], `${v}/10`]);
  if (q.fotos_count) items.push(['Fotos', String(q.fotos_count)]);
  const first = String(client.name ?? 'O aluno').split(' ')[0];
  const url = 'https://app.stayperfit.pt/';

  let pushed = 0;
  if (to.id) {
    const subs = await get(`push_subscriptions?select=id,endpoint,p256dh,auth&user_id=eq.${to.id}`);
    const payload = JSON.stringify({ title: `Novo check-in de ${first}`, body: avg !== null ? `Média ${avg}/10` : 'Check-in submetido', url, tag: `checkin-${client.id}` });
    await Promise.all((Array.isArray(subs) ? subs : []).map(async (s) => {
      try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400 }); pushed++; }
      catch (e) { const c = (e as { statusCode?: number }).statusCode; if (c === 404 || c === 410) await fetch(`${SB}/rest/v1/push_subscriptions?id=eq.${s.id}`, { method: 'DELETE', headers: H }); }
    }));
  }

  const email = await sendEmail({
    to: to.email,
    subject: `Novo check-in de ${client.name}`,
    html: layout({
      preheader: avg !== null ? `${client.name} submeteu o check-in (média ${avg}/10)` : `${client.name} submeteu o check-in`,
      title: `${first} submeteu o check-in`,
      bodyHtml: `${avg !== null ? `<p style="margin:0 0 14px">Média geral: <b style="color:#fff">${avg}/10</b></p>` : ''}${rows(items)}${q.comentarios ? `<p style="margin:16px 0 0;padding:14px 16px;background:#161616;border-radius:12px;color:#fff">${esc(String(q.comentarios).slice(0, 600))}</p>` : ''}`,
      cta: { label: 'Ver check-in na app', url },
      footer: 'Aviso automático da app StayPerfit',
    }),
  });
  return new Response(JSON.stringify({ to: to.email, pushed, email }), { status: 200 });
});
