// Negócio (GoCardless) na app: dados e ações. Só o administrador (dono) pode usar.
import { esc, layout, sendEmail } from './email.ts';
import { GC, gcHeaders, getPlan } from './plans.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const OWNER = (Deno.env.get('NOTIFY_TO') ?? 'pferreira1030@gmail.com').toLowerCase();
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-webhook-secret', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const gcGet = (path: string) => fetch(`${GC}/${path}`, { headers: gcHeaders() }).then((r) => r.json());
async function gcAll(resource: string, query = '') {
  const out: any[] = []; let after = '';
  for (let i = 0; i < 6; i++) {
    const d = await gcGet(`${resource}?limit=500${query}${after ? `&after=${after}` : ''}`);
    if (d?.error) throw new Error(d.error.message || 'GoCardless');
    out.push(...(d?.[resource] ?? []));
    after = d?.meta?.cursors?.after; if (!after) break;
  }
  return out;
}
const gcAction = (path: string, key: string) => fetch(`${GC}/${path}`, { method: 'POST', headers: gcHeaders({ 'Idempotency-Key': key }), body: JSON.stringify({ data: {} }) }).then((r) => r.json());
const ID = /^(SB|PM|MD|CU)[A-Z0-9]{6,30}$/;

async function isOwner(req: Request) {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return false;
  const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SRK, Authorization: `Bearer ${token}` } });
  if (!r.ok) return false;
  const u = await r.json();
  return u?.app_metadata?.role === 'admin' && String(u?.email ?? '').toLowerCase() === OWNER;
}

async function allData() {
  const since = new Date(); since.setUTCMonth(since.getUTCMonth() - 12);
  const [creditors, customers, mandates, subs, payments, products, profiles] = await Promise.all([
    gcGet('creditors'), gcAll('customers'), gcAll('mandates'), gcAll('subscriptions'),
    gcAll('payments', `&created_at[gte]=${since.toISOString()}`),
    fetch(`${SB}/rest/v1/gc_products?select=*&order=sort,created_at`, { headers: H }).then((r) => r.json()),
    fetch(`${SB}/rest/v1/profiles?select=id,name,email&role=eq.client`, { headers: H }).then((r) => r.json()),
  ]);
  const cust = new Map(customers.map((c: any) => [c.id, c]));
  const mand = new Map(mandates.map((m: any) => [m.id, m]));
  const app = new Map((Array.isArray(profiles) ? profiles : []).map((p: any) => [String(p.email).toLowerCase(), p]));
  const who = (mandateId: string) => {
    const c: any = cust.get((mand.get(mandateId) as any)?.links?.customer);
    const email = String(c?.email ?? '').toLowerCase();
    const name = [c?.given_name, c?.family_name].filter(Boolean).join(' ') || c?.company_name || '';
    const a: any = app.get(email);
    return { name: a?.name || name, email, clientId: a?.id || null };
  };
  const cr = creditors?.creditors?.[0];
  return {
    creditor: cr ? { name: cr.name, verification: cr.verification_status, id: cr.id } : null,
    products,
    subscriptions: subs.map((s: any) => ({
      id: s.id, name: s.name, amount: s.amount, interval: s.interval, unit: s.interval_unit, status: s.status, created: s.created_at,
      next: s.upcoming_payments?.[0]?.charge_date ?? null, plan: s.metadata?.plan ?? '', ...who(s.links?.mandate),
    })),
    payments: payments.map((p: any) => ({
      id: p.id, amount: p.amount, status: p.status, date: p.charge_date, created: p.created_at, description: p.description ?? '',
      subscription: p.links?.subscription ?? null, ...who(p.links?.mandate),
    })),
    mandates: mandates.map((m: any) => ({ id: m.id, status: m.status, created: m.created_at, ...who(m.id) })),
  };
}

async function paymentLink(b: any) {
  const plan = await getPlan(String(b.product ?? ''));
  const email = String(b.email ?? '').trim().toLowerCase();
  const name = String(b.name ?? '').trim().slice(0, 80) || email.split('@')[0];
  if (!plan || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: 'Produto ou email inválido.' };
  const [given, ...rest] = name.split(/\s+/);
  const br = await fetch(`${GC}/billing_requests`, { method: 'POST', headers: gcHeaders(), body: JSON.stringify({ billing_requests: {
    mandate_request: { scheme: 'sepa_core', currency: 'EUR', description: plan.name }, metadata: { plan: String(b.product), email, renew: '1' } } }) }).then((r) => r.json());
  const brId = br?.billing_requests?.id;
  if (!brId) return { error: br?.error?.message || 'Não foi possível criar o pedido.' };
  const fl = await fetch(`${GC}/billing_request_flows`, { method: 'POST', headers: gcHeaders(), body: JSON.stringify({ billing_request_flows: {
    redirect_uri: 'https://stayperfit.pt/obrigado', exit_uri: 'https://app.stayperfit.pt/',
    prefilled_customer: { email, given_name: given, family_name: rest.join(' ') || given }, links: { billing_request: brId } } }) }).then((r) => r.json());
  const url = fl?.billing_request_flows?.authorisation_url;
  if (!url) return { error: fl?.error?.message || 'Não foi possível criar o link.' };
  if (b.send) {
    const valor = `${(plan.amount / 100).toFixed(2).replace('.', ',')} €`;
    await sendEmail({ to: email, subject: 'Ativa o teu pagamento StayPerfit', html: layout({ preheader: 'Débito direto SEPA', title: `Olá${given ? ', ' + esc(given) : ''}`,
      bodyHtml: `<p style="margin:0 0 12px">Para ativares o <b style="color:#fff">${esc(plan.name.replace(' StayPerfit', ''))}</b> (${valor} de ${plan.interval} em ${plan.interval} ${plan.interval === 1 ? 'mês' : 'meses'}), autoriza o débito direto no botão abaixo. Demora 1 minuto.</p>`,
      cta: { label: 'Autorizar pagamento', url } }) });
  }
  return { url, sent: !!b.send };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405);
  const b = await req.json().catch(() => ({}));
  const test = req.headers.get('x-webhook-secret') === Deno.env.get('WEBHOOK_SECRET') && b?.action === 'all';
  if (!test && !(await isOwner(req))) return json({ error: 'Sem permissão' }, 403);
  if (!Deno.env.get('GOCARDLESS_TOKEN')) return json({ error: 'GoCardless não está ligado.' }, 503);
  try {
    switch (b?.action) {
      case 'all': return json(await allData());
      case 'product_save': {
        const p = b.product ?? {};
        const key = String(p.key || p.name || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
        const amount = Math.round(Number(p.amount) * 100), months = Number(p.interval_months);
        if (!key || !String(p.name ?? '').trim() || !(amount > 0) || ![1, 2, 3, 4, 6, 12].includes(months)) return json({ error: 'Dados do produto inválidos.' }, 400);
        const row = { key, name: String(p.name).trim().slice(0, 80), amount, interval_months: months, days: Math.round(months * 30.5) + 2, active: p.active !== false, sort: Number(p.sort) || 0, updated_at: new Date().toISOString() };
        const r = await fetch(`${SB}/rest/v1/gc_products?on_conflict=key`, { method: 'POST', headers: { ...H, Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(row) });
        return json(r.ok ? { ok: true, product: (await r.json())[0] } : { error: await r.text() }, r.ok ? 200 : 400);
      }
      case 'sub_cancel': case 'sub_pause': case 'sub_resume': {
        if (!ID.test(String(b.id))) return json({ error: 'id inválido' }, 400);
        const act = b.action.slice(4);
        const d = await gcAction(`subscriptions/${b.id}/actions/${act}`, `${act}-${b.id}-${Date.now()}`);
        return json(d?.subscriptions ? { ok: true, status: d.subscriptions.status } : { error: d?.error?.message || 'Ação recusada pelo GoCardless.' }, d?.subscriptions ? 200 : 400);
      }
      case 'payment_retry': case 'payment_cancel': {
        if (!ID.test(String(b.id))) return json({ error: 'id inválido' }, 400);
        const act = b.action.slice(8);
        const d = await gcAction(`payments/${b.id}/actions/${act}`, `${act}-${b.id}-${Date.now()}`);
        return json(d?.payments ? { ok: true, status: d.payments.status } : { error: d?.error?.message || 'Ação recusada pelo GoCardless.' }, d?.payments ? 200 : 400);
      }
      case 'payment_link': { const r = await paymentLink(b); return json(r, r.error ? 400 : 200); }
      default: return json({ error: 'Ação desconhecida' }, 400);
    }
  } catch (e) { return json({ error: String((e as Error)?.message ?? e).slice(0, 200) }, 502); }
});
