// Corre 1x/dia (pg_cron): 15 dias depois do Projeto 15 dias, convida a pessoa a marcar a chamada gratuita.
import { layout, sendEmail } from './email.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };
const get = (p: string) => fetch(`${SB}/rest/v1/${p}`, { headers: H }).then((r) => r.json());

Deno.serve(async (req) => {
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) return new Response('unauthorized', { status: 401 });
  const booking = Deno.env.get('BOOKING_URL') ||
    `https://api.whatsapp.com/send/?phone=351915123589&text=${encodeURIComponent('Olá! Terminei o Projeto 15 dias da StayPerfit e quero marcar a minha chamada gratuita.')}`;
  const cutoff = encodeURIComponent(new Date(Date.now() - 15 * 24 * 3600e3).toISOString());
  const due = await get(`leads?select=id,email,created_at&source=like.${encodeURIComponent('Projeto 15 dias*')}&followup_sent_at=is.null&email=not.is.null&created_at=lte.${cutoff}&order=created_at.asc&limit=50`);
  if (!Array.isArray(due)) return new Response(JSON.stringify({ error: due }), { status: 500 });

  const done = new Set<string>();
  const out: unknown[] = [];
  for (const l of due) {
    const email = String(l.email).toLowerCase();
    const mark = () => fetch(`${SB}/rest/v1/leads?id=eq.${l.id}`, { method: 'PATCH', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify({ followup_sent_at: new Date().toISOString() }) });
    // uma só vez por email; e não enviar a quem já pediu a chamada por outro formulário ou já recebeu este email
    const e = encodeURIComponent(email);
    const other = await get(`leads?select=id&email=ilike.${e}&or=(followup_sent_at.not.is.null,source.not.like.${encodeURIComponent('Projeto 15 dias*')})&limit=1`);
    if (done.has(email) || (Array.isArray(other) && other.length)) { await mark(); out.push({ id: l.id, skipped: true }); continue; }
    const r = await sendEmail({
      to: email,
      subject: 'Como correu o Projeto 15 dias? Marca a tua chamada gratuita',
      html: layout({
        preheader: '30 minutos para perceber os teus resultados e o próximo passo.',
        title: 'Passaram 15 dias. Como correu?',
        bodyHtml: `<p style="margin:0 0 12px">Já passaram 15 dias desde que recebeste o teu plano. Queremos saber como te sentes e o que conseguiste.</p>
<p style="margin:0 0 12px">Marca uma <b style="color:#fff">chamada gratuita de 30 minutos</b> com a nossa equipa: vemos os teus resultados, ajustamos o plano ao teu objetivo e explicamos como podemos acompanhar-te de perto.</p>
<p style="margin:0">Carrega no botão para abrir o WhatsApp, com a mensagem já escrita, e diz-nos o dia e a hora que te dão mais jeito.</p>`,
        cta: { label: 'Marcar chamada gratuita', url: booking },
      }),
    });
    if (r.ok) { done.add(email); await mark(); }
    out.push({ id: l.id, ok: r.ok });
  }
  return new Response(JSON.stringify({ due: due.length, out }), { status: 200 });
});
