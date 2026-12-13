// Chamado pelo trigger da BD quando entra um lead novo:
//  1) avisa o treinador; 2) envia ao lead um email com o botão para marcar a chamada de 30 min .
import { esc, layout, rows, sendEmail } from './email.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = (path: string) => fetch(`${SB}/rest/v1/${path}`, { headers: { apikey: SRK, Authorization: `Bearer ${SRK}` } }).then((r) => r.json());

Deno.serve(async (req) => {
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) return new Response('unauthorized', { status: 401 });
  const lead = await req.json().catch(() => null);
  if (!lead) return new Response('bad request', { status: 400 });

  const coach = Deno.env.get('NOTIFY_TO') ?? 'pferreira1030@gmail.com';
  const booking = Deno.env.get('BOOKING_URL') || `https://api.whatsapp.com/send/?phone=351915123589&text=${encodeURIComponent('Olá! Deixei o meu email no site da StayPerfit e quero marcar a minha chamada gratuita de 30 minutos. Que dias e horas tens disponíveis?')}`;
  const name = String(lead.name ?? '').slice(0, 80);
  const first = name.split(' ')[0] || name;
  const out: Record<string, unknown> = {};

  // 1) aviso ao treinador
  const items: [string, string][] = [['Nome', esc(name)], ['Origem', esc(lead.source)], ['Data', `${esc(lead.date)} ${esc(lead.time)}`]];
  if (lead.email) items.splice(1, 0, ['Email', `<a href="mailto:${esc(lead.email)}" style="color:#ff5a5a">${esc(lead.email)}</a>`]);
  if (lead.phone) items.splice(1, 0, ['Telefone', esc(lead.phone)]);
  out.coach = await sendEmail({
    to: coach,
    replyTo: lead.email || undefined,
    subject: `Novo lead: ${name}`,
    html: layout({
      preheader: `${name} deixou os dados no site`,
      title: 'Novo lead no site',
      bodyHtml: `<p style="margin:0 0 12px">Alguém pediu a chamada de avaliação gratuita.</p>${rows(items)}`,
      cta: lead.email ? { label: 'Responder por email', url: `mailto:${lead.email}` } : undefined,
      footer: 'Aviso automático do site StayPerfit',
    }),
  });

  // 2) confirmação ao lead (com limites anti-abuso: 1 por email/24h e máx. 30/hora no total)
  if (lead.email && !/^(Projeto 15 dias|WhatsApp)/.test(String(lead.source ?? ''))) {
    const e = encodeURIComponent(String(lead.email).toLowerCase());
    const since24 = encodeURIComponent(new Date(Date.now() - 24 * 3600e3).toISOString());
    const since1 = encodeURIComponent(new Date(Date.now() - 3600e3).toISOString());
    const same = await db(`leads?select=id&email=ilike.${e}&created_at=gte.${since24}`);
    const hour = await db(`leads?select=id&created_at=gte.${since1}`);
    if (Array.isArray(same) && same.length <= 1 && Array.isArray(hour) && hour.length <= 30) {
      out.lead = await sendEmail({
        to: String(lead.email),
        subject: 'Marca a tua chamada gratuita por WhatsApp',
        html: layout({
          preheader: 'Escolhe o dia e a hora que te der mais jeito.',
          title: `Olá ${first}, vamos falar?`,
          bodyHtml: `<p style="margin:0 0 12px">Recebemos o teu pedido. O próximo passo é uma <b style="color:#fff">chamada gratuita de 30 minutos</b> para perceber os teus objetivos e ver como te podemos ajudar.</p>
<p style="margin:0">Carrega no botão para abrir o WhatsApp, com a mensagem já escrita, e diz-nos o dia e a hora que te dão mais jeito. Respondemos o mais depressa possível.</p>`,
          cta: { label: 'Marcar por WhatsApp', url: booking },
        }),
      });
    } else out.lead = 'skipped (limite)';
  }
  return new Response(JSON.stringify(out), { status: 200 });
});
