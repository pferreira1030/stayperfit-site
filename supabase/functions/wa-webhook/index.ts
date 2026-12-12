// Webhook do WhatsApp Cloud API: responde automaticamente a quem escreve.
//  - Saudação a contactos novos (ou que não escrevem há mais de 14 dias)
//  - Mensagem de ausência fora do horário (no máximo 1 vez a cada 12 horas por contacto)
const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const GRAPH = 'https://graph.facebook.com/v25.0';

const GREETING = Deno.env.get('WA_GREETING') ??
  'Olá! Obrigado por falares com a StayPerfit. Para marcarmos a tua chamada gratuita de 30 minutos, diz-nos que dias e horas te dão mais jeito esta semana. Respondemos o mais depressa possível.';
const AWAY = Deno.env.get('WA_AWAY') ??
  'Olá! De momento estamos fora do horário de atendimento (seg a sex, 9h às 20h; sáb, 9h às 13h). Respondemos-te assim que possível. Entretanto, diz-nos o teu objetivo (perder peso, ganhar massa, melhorar a forma) para já prepararmos a conversa.';

const NEW_AWAY = Deno.env.get('WA_NEW_AWAY') ??
  'Olá! Obrigado por falares com a StayPerfit. De momento estamos fora do horário de atendimento (seg a sex, 9h às 20h; sáb, 9h às 13h), mas respondemos-te assim que possível. Entretanto, diz-nos o teu objetivo (perder peso, ganhar massa, melhorar a forma) e que dias e horas te dão mais jeito para a chamada gratuita de 30 minutos.';

function openNow(d = new Date()) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(d);
  const wd = p.find((x) => x.type === 'weekday')!.value; const h = Number(p.find((x) => x.type === 'hour')!.value) % 24;
  if (['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(wd)) return h >= 9 && h < 20;
  if (wd === 'Sat') return h >= 9 && h < 13;
  return false;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function validSig(body: string, header: string) {
  const secret = Deno.env.get('WA_APP_SECRET');
  if (!secret) return false; // sem segredo, recusa tudo (evita abusos)
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = 'sha256=' + hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  if (mac.length !== header.length) return false;
  let d = 0; for (let i = 0; i < mac.length; i++) d |= mac.charCodeAt(i) ^ header.charCodeAt(i);
  return d === 0;
}

const rest = (path: string, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=representation', ...(init.headers ?? {}) } });

async function sendText(to: string, text: string) {
  const r = await fetch(`${GRAPH}/${Deno.env.get('WA_PHONE_ID')}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${Deno.env.get('WA_TOKEN')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text, preview_url: false } }),
  });
  if (!r.ok) console.error('envio falhou', r.status, (await r.text()).slice(0, 300));
}

async function onMessage(m: any) {
  const from = String(m.from ?? ''); const id = String(m.id ?? '');
  if (!/^\d{6,20}$/.test(from)) return;
  const cur = await rest(`wa_contacts?wa_id=eq.${from}&select=*`).then((r) => r.json());
  const row = Array.isArray(cur) ? cur[0] : null;
  if (row?.last_msg_id === id) return; // reenvio do mesmo evento
  const now = Date.now();
  const isNew = !row || now - new Date(row.last_seen).getTime() > 14 * 864e5;
  const open = openNow();
  let sentAway = false;
  if (isNew && open) await sendText(from, GREETING);
  else if (!open && (!row?.last_away || now - new Date(row.last_away).getTime() > 12 * 3600e3)) { await sendText(from, isNew ? NEW_AWAY : AWAY); sentAway = true; }
  await rest('wa_contacts?on_conflict=wa_id', { method: 'POST', body: JSON.stringify({ wa_id: from, last_seen: new Date().toISOString(), last_msg_id: id, last_away: sentAway ? new Date().toISOString() : (row?.last_away ?? null) }) });
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === 'GET') { // verificação do webhook pela Meta
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === Deno.env.get('WA_VERIFY_TOKEN') && Deno.env.get('WA_VERIFY_TOKEN');
    return ok ? new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 }) : new Response('forbidden', { status: 403 });
  }
  const body = await req.text();
  if (!(await validSig(body, req.headers.get('x-hub-signature-256') ?? ''))) return new Response('invalid signature', { status: 401 });
  try {
    for (const e of JSON.parse(body)?.entry ?? []) for (const c of e.changes ?? []) for (const m of c.value?.messages ?? []) await onMessage(m);
  } catch (err) { console.error('webhook', String(err)); }
  return new Response('ok');
});
