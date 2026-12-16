// Cria a página de pagamento GoCardless (débito direto SEPA) para o site e para a app.
//  { plan: 'mensal'|'trimestral', name, email }            -> novo cliente (site)
//  { plan, email, renew: true }                            -> renovação de um cliente existente (app)
import { GC, gcHeaders, getPlan } from './plans.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ORIGINS = ['https://stayperfit.pt', 'https://www.stayperfit.pt', 'https://app.stayperfit.pt', 'https://pferreira1030.github.io'];

const cors = (req: Request) => {
  const o = req.headers.get('origin') ?? '';
  return { 'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0], 'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info', 'Vary': 'Origin' };
};
const json = (req: Request, body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== 'POST') return json(req, { error: 'método inválido' }, 405);
  if (!Deno.env.get('GOCARDLESS_TOKEN')) return json(req, { error: 'Pagamentos ainda não configurados.' }, 503);

  const b = await req.json().catch(() => null);
  const plan = await getPlan(String(b?.plan ?? ''));
  const email = String(b?.email ?? '').trim().toLowerCase();
  let name = String(b?.name ?? '').trim().slice(0, 80);
  if (!plan || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 120) return json(req, { error: 'Dados inválidos.' }, 400);

  if (b?.renew) {
    // só para emails que já são clientes; usa o nome do perfil
    const r = await fetch(`${SB}/rest/v1/profiles?select=name&role=eq.client&email=ilike.${encodeURIComponent(email)}`, { headers: { apikey: SRK, Authorization: `Bearer ${SRK}` } });
    const rows = await r.json().catch(() => []);
    if (!Array.isArray(rows) || !rows.length) return json(req, { error: 'Não encontrámos essa conta. Fala com o teu treinador.' }, 404);
    name = rows[0].name || name;
  }
  if (!name) return json(req, { error: 'Indica o teu nome.' }, 400);
  const [given, ...rest] = name.split(/\s+/);

  const br = await fetch(`${GC}/billing_requests`, {
    method: 'POST', headers: gcHeaders(),
    body: JSON.stringify({ billing_requests: { mandate_request: { scheme: 'sepa_core', currency: 'EUR', description: plan.name }, metadata: { plan: String(b.plan), email, renew: b?.renew ? '1' : '0' } } }),
  }).then((r) => r.json());
  const brId = br?.billing_requests?.id;
  if (!brId) { console.error('billing_request', JSON.stringify(br)); return json(req, { error: 'Não foi possível iniciar o pagamento.', detail: String(br?.error?.message ?? '').slice(0, 200) }, 502); }

  const fl = await fetch(`${GC}/billing_request_flows`, {
    method: 'POST', headers: gcHeaders(),
    body: JSON.stringify({ billing_request_flows: {
      redirect_uri: /^contador-pro(-|$)/.test(String(b.plan)) ? 'https://app.stayperfit.pt/?pro=ok' : 'https://stayperfit.pt/obrigado',
      exit_uri: b?.renew ? 'https://app.stayperfit.pt/' : 'https://stayperfit.pt/#planos',
      prefilled_customer: { email, given_name: given, family_name: rest.join(' ') || given },
      links: { billing_request: brId },
    } }),
  }).then((r) => r.json());
  const url = fl?.billing_request_flows?.authorisation_url;
  if (!url) { console.error('flow', JSON.stringify(fl)); return json(req, { error: 'Não foi possível abrir a página de pagamento.', detail: String(fl?.error?.message ?? '').slice(0, 200) }, 502); }
  return json(req, { url });
});
