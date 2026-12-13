// Chamado pelo trigger da BD quando um aluno submete a anamnese: email (e push) ao PT responsável.
import webpush from 'npm:web-push@3.6.7';
import { esc, layout, rows, sendEmail } from './email.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const H = { apikey: SRK, Authorization: `Bearer ${SRK}` };
const get = (path: string) => fetch(`${SB}/rest/v1/${path}`, { headers: H }).then((r) => r.json());
webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? 'mailto:avisos@stayperfit.pt', Deno.env.get('VAPID_PUBLIC')!, Deno.env.get('VAPID_PRIVATE')!);
const OWNER = 'pferreira1030@gmail.com';
const none = (v: unknown) => !v || /^(nenhum|nenhuma|não|nao|n\/a|-)\.?$/i.test(String(Array.isArray(v) ? v.join(',') : v).trim());

Deno.serve(async (req) => {
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) return new Response('unauthorized', { status: 401 });
  const b = await req.json().catch(() => null);
  if (!b?.client_id) return new Response('bad request', { status: 400 });
  const r = (b.anamnese?.respostas ?? {}) as Record<string, unknown>;
  const [client] = await get(`profiles?select=id,name,coach_id&id=eq.${b.client_id}`);
  if (!client) return new Response('no client', { status: 200 });

  let to: { id?: string; email: string; name?: string } | null = null;
  if (client.coach_id) { const [c] = await get(`profiles?select=id,email,name&id=eq.${client.coach_id}`); if (c?.email) to = c; }
  if (!to) { const [o] = await get(`profiles?select=id,email,name&email=eq.${OWNER}`); to = o ?? { email: OWNER }; }

  const flags: string[] = [];
  if (!none(r.lesoes)) flags.push('Lesões / limitações');
  if (!none(r.cirurgias)) flags.push('Cirurgias');
  if (!none(r.medicacao)) flags.push('Medicação');
  if (Array.isArray(r.condicoes) && r.condicoes.length && !r.condicoes.includes('Nenhum')) flags.push('Condições de saúde');
  if (!none(r.alergias)) flags.push('Alergias / intolerâncias');
  if (['parq1', 'parq2', 'parq3', 'parq4'].some((k) => r[k] === 'Sim')) flags.push('Questionário de risco com resposta "Sim"');

  const items: [string, string][] = [];
  const add = (l: string, v: unknown) => { const t = Array.isArray(v) ? v.join(', ') : String(v ?? ''); if (t) items.push([l, t.slice(0, 160)]); };
  add('Objetivo', r.objetivo); add('Experiência', r.exp); add('Treina em', r.onde); add('Dias por semana', r.dias); add('Altura (cm)', r.altura); add('Peso (kg)', r.peso);
  const first = String(client.name ?? 'O aluno').split(' ')[0];
  const url = 'https://app.stayperfit.pt/';

  let pushed = 0;
  if (to.id) {
    const subs = await get(`push_subscriptions?select=id,endpoint,p256dh,auth&user_id=eq.${to.id}`);
    const payload = JSON.stringify({ title: `Anamnese de ${first}`, body: flags.length ? `${flags.length} ponto(s) de atenção` : 'Anamnese submetida', url, tag: `anamnese-${client.id}` });
    await Promise.all((Array.isArray(subs) ? subs : []).map(async (s) => {
      try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400 }); pushed++; }
      catch (e) { const c = (e as { statusCode?: number }).statusCode; if (c === 404 || c === 410) await fetch(`${SB}/rest/v1/push_subscriptions?id=eq.${s.id}`, { method: 'DELETE', headers: H }); }
    }));
  }

  const email = await sendEmail({
    to: to.email,
    subject: `Anamnese de ${client.name}`,
    html: layout({
      preheader: `${client.name} preencheu a anamnese`,
      title: `${first} preencheu a anamnese`,
      bodyHtml: `${flags.length ? `<p style="margin:0 0 14px;padding:14px 16px;background:#2a1a00;border-radius:12px;color:#ffb347"><b>Pontos de atenção</b><br>${flags.map(esc).join('<br>')}</p>` : '<p style="margin:0 0 14px">Sem pontos de atenção na saúde.</p>'}${rows(items)}`,
      cta: { label: 'Ver anamnese completa', url },
      footer: 'Aviso automático da app StayPerfit',
    }),
  });
  return new Response(JSON.stringify({ to: to.email, pushed, email }), { status: 200 });
});
