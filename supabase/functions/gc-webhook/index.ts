// Recebe os eventos do GoCardless: cria a subscrição quando o débito direto é autorizado
// e atualiza o estado de pagamento do cliente na app.
import { esc, layout, rows, sendEmail } from './email.ts';
import { GC, gcHeaders, PLANS } from './plans.ts';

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
    const planKey = br?.metadata?.plan; const plan = PLANS[planKey];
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
    const ok = ['confirmed', 'paid_out'].includes(ev.action);
    const bad = ['failed', 'charged_back', 'late_failure_settled'].includes(ev.action);
    if (!ok && !bad) return;
    const p = (await get(`payments/${ev.links.payment}`))?.payments;
    if (!p?.links?.mandate) return;
    const { email } = await customerOfMandate(p.links.mandate);
    if (!email) return;
    if (bad) { await setClient(email, 'em_falta'); await sendEmail({ to: COACH, subject: `Pagamento falhado: ${email}`, html: layout({ preheader: 'Pagamento falhado', title: 'Pagamento falhado', bodyHtml: `<p style="margin:0">O débito de <b style="color:#fff">${esc(email)}</b> falhou. O acesso à app foi bloqueado até regularizar.</p>`, footer: 'Aviso automático do site StayPerfit' }) }); return; }
    let days = 33;
    if (p.links.subscription) { const s = (await get(`subscriptions/${p.links.subscription}`))?.subscriptions; days = PLANS[s?.metadata?.plan]?.days ?? 33; }
    await setClient(email, 'ativo', iso(new Date(new Date(p.charge_date).getTime() + days * 864e5)));
  }
}

Deno.serve(async (req) => {
  const body = await req.text();
  if (!(await validSig(body, req.headers.get('webhook-signature') ?? ''))) return new Response('invalid signature', { status: 498 });
  const events = JSON.parse(body)?.events ?? [];
  for (const ev of events) { try { await onEvent(ev); } catch (e) { console.error('evento', ev?.id, String(e)); } }
  return new Response('ok');
});
