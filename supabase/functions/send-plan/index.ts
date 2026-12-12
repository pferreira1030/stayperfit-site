// Projeto 15 dias: recebe o email + respostas do questionário, guarda o lead e envia os PDFs por email.
import { esc, layout, sendEmail } from './email.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const BASE = 'https://stayperfit.pt/';
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

const PDFS = {
  treino_casa: ['Plano de Treino · Casa', 'Full Body · 3x/semana · Sem equipamento', 'SPF_Treino_Casa.pdf'],
  treino_ginasio: ['Plano de Treino · Ginásio', 'Full Body · 3x/semana · Iniciante', 'SPF_Treino_Ginasio.pdf'],
  alim_hip: ['Plano Alimentar · Hipertrofia', '~2200 kcal · Ganho muscular', 'SPF_Plano_Alimentar_Hipertrofia.pdf'],
  alim_def: ['Plano Alimentar · Perda de Peso', '~1800 kcal · Definição', 'SPF_Plano_Alimentar_PerdaDePeso.pdf'],
} as const;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const b = await req.json().catch(() => null);
  const email = String(b?.email ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 120) return json({ error: 'email' }, 400);
  const objetivo = ['perda', 'hipertrofia', 'ambos'].includes(b?.objetivo) ? b.objetivo : 'ambos';
  const local = b?.local === 'casa' ? 'casa' : 'ginasio';

  // anti-abuso: 1 envio por email/24h e máx. 60/hora no total
  const q = (p: string) => fetch(`${SB}/rest/v1/${p}`, { headers: H }).then((r) => r.json());
  const since24 = encodeURIComponent(new Date(Date.now() - 24 * 3600e3).toISOString());
  const since1 = encodeURIComponent(new Date(Date.now() - 3600e3).toISOString());
  const src = encodeURIComponent('Projeto 15 dias*');
  const same = await q(`leads?select=id&email=eq.${encodeURIComponent(email)}&source=like.${src}&created_at=gte.${since24}`);
  const hour = await q(`leads?select=id&source=like.${src}&created_at=gte.${since1}`);
  if (Array.isArray(same) && same.length >= 3) return json({ ok: true, note: 'already' });
  if (Array.isArray(hour) && hour.length >= 60) return json({ error: 'limit' }, 429);

  const list = [local === 'casa' ? PDFS.treino_casa : PDFS.treino_ginasio];
  if (objetivo === 'perda') list.push(PDFS.alim_def);
  else if (objetivo === 'hipertrofia') list.push(PDFS.alim_hip);
  else list.push(PDFS.alim_hip, PDFS.alim_def);

  const now = new Date();
  await fetch(`${SB}/rest/v1/leads`, {
    method: 'POST', headers: { ...H, Prefer: 'return=minimal' },
    body: JSON.stringify({
      name: email.split('@')[0].slice(0, 80), email, source: `Projeto 15 dias (${objetivo}, ${local})`,
      date: now.toLocaleDateString('pt-PT', { timeZone: 'Europe/Lisbon' }),
      time: now.toLocaleTimeString('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' }),
      created_at: now.toISOString(),
    }),
  });

  const items = list.map(([n, t, f]) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 10px"><tr><td style="background:#161616;border:1px solid #2a2a2a;border-radius:14px;padding:14px 16px">
      <a href="${BASE}${f}" style="color:#ffffff;font-weight:600;text-decoration:none;font-size:15px">${esc(n)}</a><br>
      <span style="color:#8a8a8a;font-size:13px">${esc(t)}</span><br>
      <a href="${BASE}${f}" style="color:#ff5a5a;font-size:13px;text-decoration:none">Abrir PDF &rarr;</a>
    </td></tr></table>`).join('');

  const r = await sendEmail({
    to: email,
    subject: 'O teu plano do Projeto 15 dias',
    html: layout({
      preheader: 'Os teus PDFs de treino e alimentação estão aqui.',
      title: 'O teu plano está pronto',
      bodyHtml: `<p style="margin:0 0 16px">Com base nas tuas respostas, estes são os PDFs que preparámos para ti. Abre, guarda e começa hoje.</p>${items}<p style="margin:16px 0 0">Quer ajuda para ir mais longe? Responde a este email ou fala connosco por WhatsApp.</p>`,
      cta: { label: 'Falar por WhatsApp', url: 'https://api.whatsapp.com/send/?phone=351915123589&text=' + encodeURIComponent('Olá! Recebi o plano do Projeto 15 dias e gostava de saber mais.') },
    }),
  });
  return json({ ok: true, sent: r });
});
