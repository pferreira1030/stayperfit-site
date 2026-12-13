// Chamado pelo trigger da BD em cada mensagem nova do chat PT <-> aluno.
// Envia notificação push ao destinatário; se não tiver nenhum dispositivo registado, envia email.
import webpush from 'npm:web-push@3.6.7';
import { esc, layout, sendEmail } from './email.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const H = { apikey: SRK, Authorization: `Bearer ${SRK}` };
const get = (path: string) => fetch(`${SB}/rest/v1/${path}`, { headers: H }).then((r) => r.json());
webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? 'mailto:avisos@stayperfit.pt', Deno.env.get('VAPID_PUBLIC')!, Deno.env.get('VAPID_PRIVATE')!);

Deno.serve(async (req) => {
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) return new Response('unauthorized', { status: 401 });
  const m = await req.json().catch(() => null);
  if (!m?.client_id) return new Response('bad request', { status: 400 });

  const [client] = await get(`profiles?select=id,name,email,coach_id&id=eq.${m.client_id}`);
  if (!client) return new Response('no client', { status: 200 });
  const toClient = m.sender_role === 'pt';
  const recipientId = toClient ? client.id : client.coach_id;
  if (!recipientId) return new Response('no recipient', { status: 200 });
  const [recipient] = await get(`profiles?select=id,name,email&id=eq.${recipientId}`);
  const [sender] = await get(`profiles?select=name&id=eq.${m.sender_id}`);
  const senderName = sender?.name ?? (toClient ? 'O teu PT' : 'Aluno');
  const text = String(m.body ?? '').slice(0, 140);
  const url = 'https://app.stayperfit.pt/?chat=1';

  const subs = await get(`push_subscriptions?select=id,endpoint,p256dh,auth&user_id=eq.${recipientId}`);
  let delivered = 0;
  const payload = JSON.stringify({ title: senderName, body: text, url, tag: `chat-${m.client_id}` });
  await Promise.all((Array.isArray(subs) ? subs : []).map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: 'high' });
      delivered++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await fetch(`${SB}/rest/v1/push_subscriptions?id=eq.${s.id}`, { method: 'DELETE', headers: H });
    }
  }));

  let email: unknown = 'not needed';
  if (!delivered && recipient?.email) {
    // sem dispositivo registado: email (no máx. 1 em 10 min por conversa)
    const since = encodeURIComponent(new Date(Date.now() - 10 * 60e3).toISOString());
    const prev = await get(`messages?select=id&client_id=eq.${m.client_id}&sender_role=eq.${m.sender_role}&created_at=gte.${since}&id=lt.${m.id}`);
    if (Array.isArray(prev) && prev.length === 0) {
      email = await sendEmail({
        to: recipient.email,
        subject: `Nova mensagem de ${senderName}`,
        html: layout({
          preheader: text,
          title: `Nova mensagem de ${senderName}`,
          bodyHtml: `<p style="margin:0;padding:14px 16px;background:#161616;border-radius:12px;color:#fff">${esc(text)}</p>`,
          cta: { label: 'Abrir conversa', url },
          footer: 'Ativa as notificações na app para receberes estes avisos no telemóvel.',
        }),
      });
    }
  }
  return new Response(JSON.stringify({ delivered, email }), { status: 200 });
});
