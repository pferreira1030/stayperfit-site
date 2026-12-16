// StayPerfit — análise de fotografias de refeições com IA (Claude)
// Só para alunos com o Contador Pro ativo (permissions.contadorPro) e para gestores/PT.
// A chave ANTHROPIC_API_KEY fica nos segredos das Edge Functions e nunca sai do servidor.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import Anthropic from 'npm:@anthropic-ai/sdk@1.21.0';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

// Fotografias incluídas em cada plano: o anual tem o dobro do mensal
const LIMITES: Record<string, { dia: number; mes: number }> = {
  'contador-pro': { dia: 5, mes: 30 },
  'contador-pro-anual': { dia: 10, mes: 60 },
};
// Lucro mínimo garantido: o gasto de IA de cada aluno, por mês, nunca passa do que deixa LUCRO_MIN de lucro
// depois de IVA e da comissão do GoCardless. Custos contados por cima (dólar = euro, preço do modelo mais caro).
const LUCRO_MIN = 3.0;                 // € por aluno e por mês
const IVA = 0.23;
const gcFee = (v: number) => Math.min(4, v * 0.01 + 0.25);   // GoCardless (1% + 0,20 €, com folga)
const PRECO_IN = 5 / 1e6, PRECO_OUT = 25 / 1e6;             // € por token (por cima)
const MAX_OUT = 3000;
const RESERVA = 3000 * PRECO_IN + MAX_OUT * PRECO_OUT;        // pior custo possível de uma análise
const MEDIA = 0.04;                                          // custo típico, só para mostrar "restantes"
async function orcamentoMes(plano: string) {
  const key = /^contador-pro(-[a-z0-9]+)?$/.test(plano) ? plano : 'contador-pro';
  const { data: p } = await admin.from('gc_products').select('amount,interval_months').eq('key', key).maybeSingle();
  if (!p) return 0;
  const total = Number(p.amount) / 100;
  return Math.max(0, (total / (1 + IVA) - gcFee(total)) / (Number(p.interval_months) || 1) - LUCRO_MIN);
}
const MAX_B64 = 6_000_000;             // ~4,5 MB de imagem
const TIPOS = ['image/jpeg', 'image/png', 'image/webp'] as const;
type Tipo = (typeof TIPOS)[number];

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['itens', 'nota'],
  properties: {
    itens: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['nome', 'gramas', 'kcal', 'proteina', 'hidratos', 'gordura', 'confianca'],
        properties: {
          nome: { type: 'string' },
          gramas: { type: 'number' },
          kcal: { type: 'number' },
          proteina: { type: 'number' },
          hidratos: { type: 'number' },
          gordura: { type: 'number' },
          confianca: { type: 'string', enum: ['alta', 'media', 'baixa'] },
        },
      },
    },
    nota: { type: 'string' },
  },
};

const SISTEMA = `És um nutricionista português a ajudar um aluno de um personal trainer a registar o que comeu.
Recebes uma fotografia de uma refeição (e, por vezes, uma descrição do aluno).
Para cada alimento visível:
- dá-lhe um nome curto em português de Portugal (ex.: "Arroz branco cozido", "Peito de frango grelhado");
- estima a quantidade em gramas tal como está no prato (cozinhado, se for o caso), usando o tamanho do prato, talheres e embalagens como referência;
- calcula as kcal, proteína, hidratos de carbono e gordura dessa quantidade (não por 100 g), com base em tabelas de composição de alimentos portuguesas (INSA) ou rótulos habituais em Portugal;
- indica a confiança da estimativa (alta, media ou baixa).
Inclui molhos, óleos e bebidas quando se veem. Se a descrição do aluno contradisser a imagem, segue a descrição.
Em "nota", escreve uma frase curta para o aluno (ex.: o que convém confirmar). Se não houver comida na imagem, devolve "itens" vazio e explica em "nota".`;

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405);

  // 1) Quem chama
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: who, error: whoErr } = await admin.auth.getUser(token);
  if (whoErr || !who?.user) return json({ error: 'Sessão inválida' }, 401);
  const uid = who.user.id;
  const isAdmin = (who.user.app_metadata as Record<string, unknown> | undefined)?.role === 'admin';

  // 2) Funcionalidade paga: o aluno tem de ter o Contador Pro ativo
  let plano = 'contador-pro';
  if (!isAdmin) {
    const { data: row, error } = await admin.from('client_data').select('data').eq('client_id', uid).maybeSingle();
    if (error) return json({ error: 'Não foi possível verificar o acesso.' }, 500);
    const perms = (row?.data as Record<string, any> | null)?.permissions || {};
    if (perms.contadorPro !== true) return json({ error: 'Funcionalidade paga: ativa o Contador Pro para usar a fotografia com IA.', code: 'pro_required' }, 402);
    plano = String((row?.data as Record<string, any> | null)?.contadorProPlano || 'contador-pro');
  }

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) return json({ error: 'A análise com IA ainda não está configurada.', code: 'not_configured' }, 503);

  // 3) Pedido
  let body: { image?: string; media_type?: string; hint?: string };
  try { body = await req.json(); } catch { return json({ error: 'Pedido inválido' }, 400); }
  const image = String(body.image || '').replace(/^data:[^,]+,/, '');
  const mediaType = (TIPOS as readonly string[]).includes(String(body.media_type)) ? (body.media_type as Tipo) : 'image/jpeg';
  if (!image || image.length > MAX_B64 || !/^[A-Za-z0-9+/=]+$/.test(image)) return json({ error: 'Imagem inválida ou demasiado grande.' }, 400);
  const hint = String(body.hint || '').slice(0, 300).trim();

  // 4) Limite diário
  const { data: n, error: bumpErr } = await admin.rpc('food_ai_bump', { uid });
  if (bumpErr) return json({ error: 'Não foi possível registar a utilização.' }, 500);
  const lim = LIMITES[plano] || LIMITES['contador-pro'];
  const anual = plano === 'contador-pro-anual';
  if (!isAdmin && Number(n) > lim.dia) return json({ error: `Atingiste o limite de ${lim.dia} fotografias por dia. Volta a tentar amanhã.` + (anual ? '' : ' No plano anual tens o dobro.'), code: 'limit' }, 429);
  // Limite mensal de fotografias do plano + orçamento de IA do mês (garante o lucro mínimo)
  let gasto = 0, orc = Infinity, feitas = 0;
  if (!isAdmin) {
    const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' });
    const { data: us } = await admin.from('food_ai_usage').select('cost,ok').eq('user_id', uid).gte('day', hoje.slice(0, 8) + '01');
    gasto = (us || []).reduce((t: number, r: { cost: number }) => t + Number(r.cost || 0), 0);
    feitas = (us || []).reduce((t: number, r: { ok: number }) => t + Number(r.ok || 0), 0);
    orc = await orcamentoMes(plano);
    if (feitas >= lim.mes || gasto + RESERVA > orc) return json({ error: `Já usaste as ${lim.mes} fotografias com IA incluídas este mês.` + (anual ? '' : ' No plano anual tens o dobro.') + ' O código de barras e a pesquisa continuam ilimitados.', code: 'limit' }, 429);
  }

  // 5) Claude
  const client = new Anthropic({ apiKey });
  try {
    const response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: MAX_OUT,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: SISTEMA,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: image } },
          { type: 'text', text: hint ? `Descrição do aluno: ${hint}` : 'Analisa esta refeição.' },
        ],
      }],
    });
    const u = response.usage as unknown as Record<string, number>;
    const custo = ((u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0)) * PRECO_IN + (u.output_tokens || 0) * PRECO_OUT;
    await admin.rpc('food_ai_cost', { uid, c: Math.round(custo * 10000) / 10000 });
    gasto += custo;
    if (response.stop_reason === 'refusal') return json({ error: 'Não foi possível analisar esta imagem. Experimenta outra fotografia.' }, 422);
    if (response.stop_reason === 'max_tokens') return json({ error: 'A análise ficou incompleta. Tenta outra vez.' }, 502);
    const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    let out: { itens: Array<Record<string, unknown>>; nota: string };
    try { out = JSON.parse(text); } catch { return json({ error: 'Resposta inesperada da IA. Tenta outra vez.' }, 502); }
    const r1 = (v: unknown) => Math.max(0, Math.round(Number(v) * 10) / 10 || 0);
    const itens = (Array.isArray(out.itens) ? out.itens : []).slice(0, 15).map((i) => ({
      nome: String(i.nome || 'Alimento').slice(0, 80),
      gramas: Math.round(Math.max(0, Number(i.gramas) || 0)),
      kcal: Math.round(Math.max(0, Number(i.kcal) || 0)),
      proteina: r1(i.proteina), hidratos: r1(i.hidratos), gordura: r1(i.gordura),
      confianca: ['alta', 'media', 'baixa'].includes(String(i.confianca)) ? i.confianca : 'media',
    }));
    return json({ itens, nota: String(out.nota || '').slice(0, 300), restantes: isAdmin ? null : Math.max(0, Math.min(lim.dia - Number(n), lim.mes - feitas - 1, Math.floor((orc - gasto - RESERVA) / MEDIA) + 1)) });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return json({ error: 'A chave da IA não é válida.', code: 'not_configured' }, 503);
    if (e instanceof Anthropic.RateLimitError) return json({ error: 'Muitos pedidos neste momento. Tenta daqui a um minuto.' }, 429);
    if (e instanceof Anthropic.BadRequestError && /credit balance/i.test(String((e as Error).message))) return json({ error: 'A análise com IA está temporariamente indisponível. Tenta mais tarde.', code: 'not_configured' }, 503);
    if (e instanceof Anthropic.BadRequestError) return json({ error: 'Imagem não suportada. Experimenta outra fotografia.' }, 400);
    if (e instanceof Anthropic.APIError) return json({ error: 'O serviço de IA está indisponível. Tenta mais tarde.' }, 502);
    return json({ error: 'Erro inesperado. Tenta outra vez.' }, 500);
  }
});
