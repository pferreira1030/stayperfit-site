// Produtos (planos) de pagamento. A fonte é a tabela gc_products, gerida na app (Negócio > Produtos);
// estes valores ficam só como reserva se a tabela não responder.
export type Plan = { name: string; amount: number; interval: number; delayMonths: number; days: number };
export const PLANS: Record<string, Plan> = {
  mensal: { name: 'Coaching Mensal StayPerfit', amount: 3500, interval: 1, delayMonths: 0, days: 33 },
  trimestral: { name: 'Coaching Trimestral StayPerfit', amount: 9900, interval: 3, delayMonths: 0, days: 95 },
};
export async function getPlan(key: string): Promise<Plan | undefined> {
  if (!/^[a-z0-9_-]{1,40}$/.test(key)) return undefined;
  try {
    const SB = Deno.env.get('SUPABASE_URL')!, SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const r = await fetch(`${SB}/rest/v1/gc_products?select=name,amount,interval_months,days,active&key=eq.${key}`, { headers: { apikey: SRK, Authorization: `Bearer ${SRK}` } });
    const [p] = await r.json();
    if (p) return p.active ? { name: p.name, amount: p.amount, interval: p.interval_months, delayMonths: 0, days: p.days } : undefined;
  } catch (_) { /* usa a reserva */ }
  return PLANS[key];
}
// Para testes, define GC_API=https://api-sandbox.gocardless.com nos Secrets do Supabase.
export const GC = Deno.env.get('GC_API') || 'https://api.gocardless.com';
export function gcHeaders(extra: Record<string, string> = {}) {
  return { Authorization: `Bearer ${Deno.env.get('GOCARDLESS_TOKEN')}`, 'GoCardless-Version': '2015-07-06', 'Content-Type': 'application/json', ...extra };
}
