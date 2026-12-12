// Envia um email ao treinador quando entra um lead novo (chamado por trigger da BD).
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

Deno.serve(async (req) => {
  if (req.headers.get('x-webhook-secret') !== Deno.env.get('WEBHOOK_SECRET')) {
    return new Response('unauthorized', { status: 401 });
  }
  const lead = await req.json().catch(() => null);
  if (!lead) return new Response('bad request', { status: 400 });
  const to = Deno.env.get('NOTIFY_TO') ?? 'pferreira1030@gmail.com';
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'StayPerfit <avisos@stayperfit.pt>',
      to: [to],
      subject: `Novo lead: ${String(lead.name ?? '').slice(0, 60)}`,
      html: `<p><b>Novo lead no site StayPerfit</b></p>
<p>Nome: ${esc(lead.name)}<br>Telefone: ${esc(lead.phone)}<br>Origem: ${esc(lead.source)}<br>Data: ${esc(lead.date)} ${esc(lead.time)}</p>
<p><a href="https://wa.me/${esc(String(lead.phone ?? '').replace(/\D/g, ''))}">Abrir no WhatsApp</a></p>`,
    }),
  });
  return new Response(await r.text(), { status: r.ok ? 200 : 502 });
});
