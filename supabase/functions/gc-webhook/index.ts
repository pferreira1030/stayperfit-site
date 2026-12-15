// Recebe os eventos do GoCardless: cria a subscrição quando o débito direto é autorizado
// e atualiza o estado de pagamento do cliente na app.
import { esc, layout, rows, sendEmail } from './email.ts';
import { GC, gcHeaders, getPlan } from './plans.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const COACH = Deno.env.get('NOTIFY_TO') ?? 'pferreira1030@gmail.com';

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function validSig(body: string, sig: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(Deno.env.get('GC_WEBHOOK_SECRET') ?? ''), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  if (mac.length !== sig.length) return false;
  let d = 0; for (let i = 0; i < mac.length; i++) d |= mac.charCodeAt(i) ^ sig.charCodeAt(i);
  return d === 0;
}
const get = (path: string) => fetch(`${GC}/${path}`, { headers: gcHeaders() }).then((r) => r.json());
const addMonths = (d: Date, m: number) => { const x = new Date(d); x.setUTCMonth(x.getUTCMonth() + m); return x; };
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function setClient(email: string, status: 'ativo' | 'em_falta', renov?: string) {
  const r = await fetch(`${SB}/rest/v1/rpc/set_client_payment`, {
    method: 'POST', headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_email: email, p_status: status, p_renov: renov ?? null }),
  });
  const n = await r.json().catch(() => 0);
  return Number(n) || 0;
}

async function customerOfMandate(mandateId: string) {
  const m = await get(`mandates/${mandateId}`);
  const c = await get(`customers/${m?.mandates?.links?.customer}`);
  return { email: String(c?.customers?.email ?? '').toLowerCase(), name: [c?.customers?.given_name, c?.customers?.family_name].filter(Boolean).join(' ') };
}

async function onEvent(ev: any) {
  // 1) Débito direto autorizado -> criar subscrição
  if (ev.resource_type === 'billing_requests' && ev.action === 'fulfilled') {
    const br = (await get(`billing_requests/${ev.links.billing_request}`))?.billing_requests;
    const mandate = br?.links?.mandate_request_mandate;
    const planKey = br?.metadata?.plan; const plan = await getPlan(String(planKey ?? ''));
    if (!mandate || !plan) return;
    const start = plan.delayMonths ? iso(addMonths(new Date(), plan.delayMonths)) : undefined;
    const sub = await fetch(`${GC}/subscriptions`, {
      method: 'POST', headers: gcHeaders({ 'Idempotency-Key': `sub-${br.id}` }),
      body: JSON.stringify({ subscriptions: { amount: plan.amount, currency: 'EUR', name: plan.name, interval_unit: 'monthly', interval: plan.interval,
        ...(start ? { start_date: start } : {}), links: { mandate }, metadata: { plan: planKey, email: br.metadata.email } } }),
    }).then((r) => r.json());
    if (!sub?.subscriptions?.id) { console.error('subscription', JSON.stringify(sub)); return; }
    const { email, name } = await customerOfMandate(mandate);
    const to = email || br.metadata.email;
    const isClient = (await setClient(to, 'ativo', iso(new Date(Date.now() + plan.days * 864e5)))) > 0;
    await sendEmail({
      to, subject: 'Pagamento configurado. Bem-vindo à StayPerfit',
      html: layout({ preheader: 'O teu débito direto está ativo.', title: `Bem-vindo${name ? ', ' + esc(name.split(' ')[0]) : ''}!`,
        bodyHtml: `<p style="margin:0 0 12px">O teu débito direto SEPA está autorizado e o teu <b style="color:#fff">${esc(plan.name.replace(' StayPerfit', ''))}</b> está ativo.</p>
<p style="margin:0">${isClient ? 'Já podes entrar na app com a tua conta.' : 'Vamos entrar em contacto contigo para criar a tua conta na app e começar o acompanhamento.'}</p>`,
        cta: { label: 'Abrir a app', url: 'https://app.stayperfit.pt' } }),
    });
    await sendEmail({
      to: COACH, replyTo: to, subject: `Novo pagamento: ${name || to}`,
      html: layout({ preheader: `${name || to} autorizou o débito direto`, title: isClient ? 'Cliente renovou' : 'Novo cliente a pagar',
        bodyHtml: rows([['Nome', esc(name)], ['Email', esc(to)], ['Plano', esc(plan.name.replace(' StayPerfit', ''))], ['Valor', `${(plan.amount / 100).toFixed(0)} € de ${plan.interval} em ${plan.interval} mês(es)`], ['Conta na app', isClient ? 'já existe e foi ativada' : 'ainda por criar']]),
        footer: 'Aviso automático do site StayPerfit' }),
    });
    return;
  }
  // 2) Pagamentos
  if (ev.resource_type === 'payments') {
    const ok = ev.action === 'confirmed' || ev.action === 'paid_out';
    const failed = ev.action === 'failed';
    const lost = ['charged_back', 'late_failure_settled'].includes(ev.action);
    if (!ok && !failed && !lost) return;
    const p = (await get(`payments/${ev.links.payment}`))?.payments;
    if (!p?.links?.mandate) return;
    const { email, name } = await customerOfMandate(p.links.mandate);
    if (!email) return;
    const valor = `${(p.amount / 100).toFixed(2).replace('.', ',')} €`;
    const first = esc((name || '').split(' ')[0] || '');
    if (failed) {
      // Gestão automática: 1.ª falha -> nova tentativa automática sem bloquear; 2.ª falha -> bloqueia o acesso
      const already = await fetch(`${SB}/rest/v1/gc_retries?select=payment_id&payment_id=eq.${p.id}`, { headers: { apikey: SRK, Authorization: `Bearer ${SRK}` } }).then((r) => r.json()).catch(() => []);
      if (!(Array.isArray(already) && already.length)) {
        const rt = await fetch(`${GC}/payments/${p.id}/actions/retry`, { method: 'POST', headers: gcHeaders({ 'Idempotency-Key': `retry-${p.id}` }), body: JSON.stringify({ data: {} }) }).then((r) => r.json()).catch(() => null);
        if (rt?.payments?.id) {
          await fetch(`${SB}/rest/v1/gc_retries`, { method: 'POST', headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ payment_id: p.id }) });
          await sendEmail({ to: email, subject: 'O teu pagamento não foi concluído', html: layout({ preheader: 'Vamos tentar novamente', title: `Olá${first ? ', ' + first : ''}`,
            bodyHtml: `<p style="margin:0 0 12px">O débito de <b style="color:#fff">${valor}</b> da tua mensalidade StayPerfit não foi concluído pelo banco.</p><p style="margin:0">Vamos tentar novamente nos próximos dias úteis. Confirma que a conta tem saldo; não precisas de fazer mais nada.</p>` }) });
          await sendEmail({ to: COACH, subject: `Pagamento falhado (nova tentativa automática): ${name || email}`, html: layout({ preheader: 'Nova tentativa agendada', title: 'Pagamento falhado', bodyHtml: `<p style="margin:0">O débito de ${valor} de <b style="color:#fff">${esc(name || email)}</b> falhou. Foi agendada uma nova tentativa automática e o acesso à app mantém-se até lá.</p>`, footer: 'Gestão automática StayPerfit' }) });
          return;
        }
      }
    }
    if (failed || lost) {
      await setClient(email, 'em_falta');
      await sendEmail({ to: email, subject: 'Pagamento em falta na StayPerfit', html: layout({ preheader: 'Regulariza para voltares a ter acesso', title: `Olá${first ? ', ' + first : ''}`,
        bodyHtml: `<p style="margin:0 0 12px">Não conseguimos cobrar <b style="color:#fff">${valor}</b> da tua mensalidade. O acesso à app fica suspenso até regularizares.</p><p style="margin:0">Podes renovar na própria app, no ecrã de entrada, ou responder a este email.</p>`, cta: { label: 'Abrir a app', url: 'https://app.stayperfit.pt' } }) });
      await sendEmail({ to: COACH, subject: `Pagamento falhado: ${name || email}`, html: layout({ preheader: 'Pagamento falhado', title: 'Pagamento falhado', bodyHtml: `<p style="margin:0">O débito de ${valor} de <b style="color:#fff">${esc(name || email)}</b> ${lost ? 'foi devolvido pelo banco' : 'falhou outra vez'}. O acesso à app foi bloqueado até regularizar.</p>`, footer: 'Gestão automática StayPerfit' }) });
      return;
    }
    let days = 33;
    if (p.links.subscription) { const sub = (await get(`subscriptions/${p.links.subscription}`))?.subscriptions; days = (await getPlan(String(sub?.metadata?.plan ?? '')))?.days ?? 33; }
    await setClient(email, 'ativo', iso(new Date(new Date(p.charge_date).getTime() + days * 864e5)));
    if (ev.action === 'confirmed') {
      await sendEmail({ to: email, subject: `Pagamento recebido: ${valor}`, html: layout({ preheader: 'Recibo do teu pagamento', title: 'Pagamento recebido',
        bodyHtml: rows([['Valor', valor], ['Data', esc(p.charge_date)], ['Descrição', esc(p.description || 'Mensalidade StayPerfit')], ['Referência', esc(p.id)]]) + '<p style="margin:14px 0 0">Obrigado. O teu acompanhamento continua ativo.</p>' }) });
    }
    return;
  }
  // 3) Assinatura ou mandato terminados: avisa o PT (o acesso termina sozinho na data de renovação)
  const subEnd = ev.resource_type === 'subscriptions' && ['cancelled', 'finished'].includes(ev.action);
  const mandEnd = ev.resource_type === 'mandates' && ['cancelled', 'expired', 'failed'].includes(ev.action);
  if (subEnd || mandEnd) {
    let mandate = ev.links?.mandate;
    if (subEnd) mandate = (await get(`subscriptions/${ev.links.subscription}`))?.subscriptions?.links?.mandate;
    const { email, name } = mandate ? await customerOfMandate(mandate) : { email: '', name: '' };
    await sendEmail({ to: COACH, subject: `${subEnd ? 'Assinatura terminada' : 'Débito direto cancelado'}: ${name || email || ev.links?.subscription || mandate}`,
      html: layout({ preheader: 'Aviso automático', title: subEnd ? 'Assinatura terminada' : 'Débito direto cancelado',
        bodyHtml: `<p style="margin:0">${esc(name || email || 'Um cliente')} ${subEnd ? 'deixou de ter assinatura ativa' : 'cancelou a autorização de débito direto'}. O acesso à app termina sozinho na data de renovação, se não houver novo pagamento.</p>`, footer: 'Gestão automática StayPerfit' }) });
  }
}

Deno.serve(async (req) => {
  const body = await req.text();
  if (!(await validSig(body, req.headers.get('webhook-signature') ?? ''))) return new Response('invalid signature', { status: 498 });
  const events = JSON.parse(body)?.events ?? [];
  for (const ev of events) { try { await onEvent(ev); } catch (e) { console.error('evento', ev?.id, String(e)); } }
  return new Response('ok');
});
