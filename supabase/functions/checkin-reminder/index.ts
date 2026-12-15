// Lembrete do check-in semanal: corre todos os dias (pg_cron). No dia escolhido pelo PT
// (client_data.data.checkinDia, 0 = segunda ... 6 = domingo), avisa os alunos que ainda não o fizeram.
import webpush from 'npm:web-push@3.6.7';
import { esc, layout, sendEmail } from './email.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const H = { apikey: SRK, Authorization: `Bearer ${SRK}` };
const get = (path: string) => fetch(`${SB}/rest/v1/${path}`, { headers: H }).then((r) => r.json());
webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? 'mailto:avisos@stayperfit.pt', Deno.env.get('VAPID_PUBLIC')!, Deno.env.get('VAPID_PRIVATE')!);

function lisbonToday() {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const d = new Date(s + 'T12:00:00Z');
  const idx = (d.getUTCDay() + 6) % 7;
  const weekStart = new Date(d.getTime() - idx * 86400000).toISOString().slice(0, 10);
  return { iso: s, idx, weekStart };
}

Deno.serve(async (req) => {
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) return new Response('unauthorized', { status: 401 });
  const opt = await req.json().catch(() => ({}));
  const today = lisbonToday();
  const rows = await get(`client_data?select=client_id,data->checkinDia,data->questionario,data->permissions&data->>checkinDia=eq.${today.idx}`);
  let sent = 0, skipped = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (opt?.only && r.client_id !== opt.only) continue;
    if (!r.permissions || !r.permissions.questionario) { skipped++; continue; }
    const done = (Array.isArray(r.questionario) ? r.questionario : []).some((q: any) => String(q?.enviadoEm || q?.data || '').slice(0, 10) >= today.weekStart);
    if (done) { skipped++; continue; }
    const [p] = await get(`profiles?select=id,name,email&id=eq.${r.client_id}`);
    if (!p) continue;
    const first = String(p.name || '').split(' ')[0];
    const payload = JSON.stringify({ title: 'Check-in semanal', body: `${first ? first + ', hoje' : 'Hoje'} é dia de check-in. Demora 2 minutos.`, url: 'https://app.stayperfit.pt/?checkin=1', tag: `checkin-${r.client_id}` });
    const subs = await get(`push_subscriptions?select=id,endpoint,p256dh,auth&user_id=eq.${r.client_id}`);
    let delivered = 0;
    if (!opt?.dry) await Promise.all((Array.isArray(subs) ? subs : []).map(async (s: any) => {
      try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 43200, urgency: 'normal' }); delivered++; }
      catch (e) { const c = (e as { statusCode?: number }).statusCode; if (c === 404 || c === 410) await fetch(`${SB}/rest/v1/push_subscriptions?id=eq.${s.id}`, { method: 'DELETE', headers: H }); }
    }));
    if (!delivered && !opt?.dry && p.email) {
      await sendEmail({ to: p.email, subject: 'Hoje é dia de check-in', html: layout({ preheader: 'O teu check-in semanal está por responder', title: `Olá${first ? ', ' + esc(first) : ''}`,
        bodyHtml: '<p style="margin:0">Hoje é dia do teu check-in semanal. Responde na app: demora 2 minutos e ajuda o teu PT a ajustar o plano.</p>', cta: { label: 'Fazer check-in', url: 'https://app.stayperfit.pt/?checkin=1' } }) });
    }
    sent++;
  }
  return new Response(JSON.stringify({ day: today, sent, skipped }), { headers: { 'Content-Type': 'application/json' } });
});
