export const PLANS: Record<string, { name: string; amount: number; interval: number; delayMonths: number; days: number }> = {
  mensal: { name: 'Coaching Mensal StayPerfit', amount: 3500, interval: 1, delayMonths: 0, days: 33 },
  trimestral: { name: 'Coaching Trimestral StayPerfit', amount: 9900, interval: 3, delayMonths: 1, days: 95 },
};
// Para testes, define GC_API=https://api-sandbox.gocardless.com nos Secrets do Supabase.
export const GC = Deno.env.get('GC_API') || 'https://api.gocardless.com';
export function gcHeaders(extra: Record<string, string> = {}) {
  return { Authorization: `Bearer ${Deno.env.get('GOCARDLESS_TOKEN')}`, 'GoCardless-Version': '2015-07-06', 'Content-Type': 'application/json', ...extra };
}
