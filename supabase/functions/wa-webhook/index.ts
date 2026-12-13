// Webhook do WhatsApp Cloud API: responde automaticamente a quem escreve.
//  - Saudação a contactos novos (ou que não escrevem há mais de 14 dias)
//  - Mensagem de ausência fora do horário (no máximo 1 vez a cada 12 horas por contacto)
import { busy, calendarConfigured, createEvent } from './gcal.ts';
import { esc, layout, rows, sendEmail } from './email.ts';

const SB = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const GRAPH = 'https://graph.facebook.com/v25.0';

const GREETING = Deno.env.get('WA_GREETING') ??
  'Olá! Obrigado por falares com a StayPerfit. Para marcarmos a tua chamada gratuita de 30 minutos, diz-nos que dias e horas te dão mais jeito esta semana. Respondemos o mais depressa possível.';
const SLOTS_BODY = 'Olá! Obrigado por falares com a StayPerfit. Escolhe abaixo a hora que te der mais jeito para a tua chamada gratuita de 30 minutos.';
const AWAY = 'Olá! Obrigado por falares com a StayPerfit. De momento estamos fora do horário de atendimento (seg a sex, 9h às 20h; sáb e dom, 9h às 13h), mas respondemos-te assim que possível. ';
const CLOSED_NOTE = '\n\nEstamos fora do horário de atendimento (seg a sex, 9h às 20h; sáb e dom, 9h às 13h), por isso respondemos-te assim que possível.';
const PLAN_MENSAL = 'Olá! Obrigado pelo interesse no *Coaching Mensal* da StayPerfit.\n\n*35 €/mês* (em vez de 45 €), sem compromisso de permanência.\n\nInclui:\n- Plano de treino e alimentar personalizados\n- Acesso à app StayPerfit\n- Check-in semanal com ajustes\n- Suporte por mensagem\n\nPara começarmos, diz-nos o teu *nome completo* e o teu *email*, e preparamos tudo para ti.';
const PLAN_TRIMESTRAL = 'Olá! Obrigado pelo interesse no *Coaching Trimestral* da StayPerfit.\n\n*33 €/mês*, faturado 99 € de 3 em 3 meses.\n\nInclui tudo o que tem o plano mensal e ainda:\n- Avaliação completa e relatório trimestral\n- Prioridade de resposta no suporte\n\nPara começarmos, diz-nos o teu *nome completo* e o teu *email*, e preparamos tudo para ti.';
const INFO = 'Olá! Obrigado por falares com a StayPerfit. O nosso acompanhamento inclui plano de treino e alimentar personalizados, acesso à app, check-in semanal com ajustes e suporte por mensagem.\n\nPlanos:\n- *Mensal*: 35 €/mês, sem compromisso de permanência\n- *Trimestral*: 33 €/mês (99 € de 3 em 3 meses)\n\nQueres marcar uma chamada gratuita de 30 minutos? Escreve *chamada*.';

function openNow(d = new Date()) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(d);
  const wd = p.find((x) => x.type === 'weekday')!.value; const h = Number(p.find((x) => x.type === 'hour')!.value) % 24;
  if (['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(wd)) return h >= 9 && h < 20;
  if (wd === 'Sat' || wd === 'Sun') return h >= 9 && h < 13;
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

const logErr = (msg: string) => fetch(`${SB}/rest/v1/wa_log`, { method: 'POST', headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ msg: msg.slice(0, 900) }) }).catch(() => {});
const rest = (path: string, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=representation', ...(init.headers ?? {}) } });

async function wa(body: unknown) {
  const r = await fetch(`${GRAPH}/${Deno.env.get('WA_PHONE_ID')}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${Deno.env.get('WA_TOKEN')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...(body as object) }),
  });
  if (!r.ok) console.error('envio falhou', r.status, (await r.text()).slice(0, 300));
  return r.ok;
}
const sendText = (to: string, text: string) => wa({ to, type: 'text', text: { body: text, preview_url: false } });

// ── Horários para a chamada (30 min) ──
const lisbonParts = (d: Date) => {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', weekday: 'short', hour: 'numeric', hour12: false, day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return { wd: g('weekday'), h: Number(g('hour')) % 24, key: `${g('year')}-${g('month')}-${g('day')}` };
};
const label = (iso: string) => {
  const t = new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  return t.replace(/\./g, '').replace(',', '').slice(0, 24);
};
const longLabel = (iso: string) => new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

// Horários livres agrupados por dia (os próximos 8 dias)
async function freeByDay(): Promise<{ key: string; slots: string[] }[]> {
  const from = new Date(Date.now() + 2 * 3600e3); from.setUTCMinutes(0, 0, 0);
  const to = new Date(from.getTime() + 8 * 864e5);
  const busyList = await busy(from.toISOString(), to.toISOString());
  const perDay: Record<string, string[]> = {}; const order: string[] = [];
  for (let t = from.getTime(); t < to.getTime(); t += 3600e3) {
    const d = new Date(t); const { wd, h, key } = lisbonParts(d);
    const okHour = (wd === 'Sat' || wd === 'Sun') ? [10, 12].includes(h) : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(wd) ? [10, 15, 18].includes(h) : false;
    if (!okHour) continue;
    const end = t + 30 * 60e3;
    if (busyList.some((b) => t < b.end && end > b.start)) continue;
    (perDay[key] ??= []).push(d.toISOString().replace('.000Z', 'Z'));
    if (!order.includes(key)) order.push(key);
  }
  return order.map((key) => ({ key, slots: perDay[key] }));
}
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const dayLabel = (iso: string) => new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso));
const hourLabel = (iso: string) => new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

// Passo 1: escolher o dia (lista dos dias com horários livres)
async function offerSlots(to: string, body: string) {
  if (!calendarConfigured()) return false;
  let days: { key: string; slots: string[] }[] = [];
  try { days = await freeByDay(); } catch (e) { console.error('calendario', String(e)); await logErr('calendario: ' + String(e)); return false; }
  if (!days.length) return false;
  const rows = days.slice(0, 10).map((d) => ({ id: 'day:' + d.key, title: cap(dayLabel(d.slots[0])).slice(0, 24), description: `${d.slots.length} horário${d.slots.length === 1 ? '' : 's'} livre${d.slots.length === 1 ? '' : 's'}` }));
  return await wa({ to, type: 'interactive', interactive: { type: 'list', body: { text: body }, action: { button: 'Escolher o dia', sections: [{ title: 'Dias disponíveis', rows }] } } });
}

// Passo 2: escolher a hora desse dia
async function offerHours(to: string, key: string) {
  let days: { key: string; slots: string[] }[] = [];
  try { days = await freeByDay(); } catch (e) { await logErr('calendario: ' + String(e)); return; }
  const d = days.find((x) => x.key === key);
  if (!d) { await offerSlots(to, 'Esse dia já não tem horários livres. Escolhe outro dia:'); return; }
  await wa({ to, type: 'interactive', interactive: { type: 'list', body: { text: `${cap(dayLabel(d.slots[0]))}: escolhe a hora da tua chamada gratuita de 30 minutos.` }, action: { button: 'Escolher a hora', sections: [{ title: 'Horas livres', rows: d.slots.map((s) => ({ id: 'slot:' + s, title: hourLabel(s), description: 'Chamada gratuita' })) }] } } });
}

async function bookSlot(to: string, iso: string, name: string) {
  const start = new Date(iso).getTime();
  if (!isFinite(start) || start < Date.now()) { await offerSlots(to, 'Esse horário já não está disponível. Escolhe outro:'); return; }
  let b: { start: number; end: number }[] = [];
  try { b = await busy(new Date(start - 1).toISOString(), new Date(start + 30 * 60e3 + 1).toISOString()); } catch (e) { console.error('calendario', String(e)); }
  if (b.some((x) => start < x.end && start + 30 * 60e3 > x.start)) { await offerSlots(to, 'Esse horário acabou de ser ocupado. Escolhe outro:'); return; }
  let ev: any = null;
  try { ev = await createEvent(iso, 30, `Chamada StayPerfit: ${name || to}`, `Chamada gratuita de 30 minutos marcada por WhatsApp.\nContacto: +${to}\nWhatsApp: https://wa.me/${to}`); }
  catch (e) { console.error('evento', String(e)); await logErr('evento: ' + String(e)); await sendText(to, 'Não conseguimos confirmar o horário automaticamente. Diz-nos aqui o dia e a hora que preferes e marcamos já a seguir.'); return; }
  // aviso por email ao treinador
  try {
    await sendEmail({
      to: Deno.env.get('NOTIFY_TO') ?? 'pferreira1030@gmail.com',
      subject: `Chamada marcada: ${name || '+' + to} (${longLabel(iso)})`,
      html: layout({
        preheader: `Nova chamada gratuita marcada por WhatsApp para ${longLabel(iso)}`,
        title: 'Nova chamada marcada',
        bodyHtml: `<p style="margin:0 0 14px">Um contacto marcou uma chamada gratuita de 30 minutos pelo WhatsApp. Já está no Google Calendar, com lembrete no dia anterior.</p>${rows([['Nome', esc(name || '—')], ['Telefone', esc('+' + to)], ['Quando', esc(longLabel(iso))], ['Duração', '30 minutos']])}`,
        cta: { label: 'Abrir conversa no WhatsApp', url: `https://wa.me/${to}` },
        footer: 'Aviso automático do WhatsApp StayPerfit',
      }),
    });
  } catch (e) { await logErr('email chamada: ' + String(e)); }
  await sendText(to, `Marcado! A tua chamada gratuita de 30 minutos é *${longLabel(iso)}*. Ligamos-te para este número. Se precisares de alterar, escreve-nos aqui.`);
}

// Quem responde ao pedido de nome e email (planos) fica registado como lead; o treinador recebe aviso por email.
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/;
const PLAN_INFO: Record<string, { label: string; first: string }> = {
  mensal: { label: 'Coaching Mensal', first: 'O primeiro débito de 35 € é feito agora e depois todos os meses, sem permanência.' },
  trimestral: { label: 'Coaching Trimestral', first: 'O primeiro débito de 99 € é feito agora e depois de 3 em 3 meses.' },
};
// Cria a página de pagamento GoCardless (mesma função usada no site) e envia o link.
async function sendPayLink(to: string, plan: string, name: string, email: string) {
  const info = PLAN_INFO[plan];
  let url = '';
  try {
    const r = await fetch(`${SB}/functions/v1/gocardless`, { method: 'POST', headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json', Origin: 'https://stayperfit.pt' }, body: JSON.stringify({ plan, name, email }) });
    url = String((await r.json().catch(() => ({})))?.url ?? '');
    if (!url) await logErr('pagamento: ' + r.status);
  } catch (e) { await logErr('pagamento: ' + String(e)); }
  const first = name.split(' ')[0];
  if (!url) { await sendText(to, `Obrigado, ${first}! Recebemos os teus dados para o *${info.label}*. Enviamos-te o link de pagamento aqui o mais depressa possível.`); return; }
  await sendText(to, `Obrigado, ${first}! Falta só um passo para começares o *${info.label}*.\n\nAutoriza o débito direto SEPA neste link seguro (GoCardless):\n${url}\n\n${info.first}\n\nAssim que concluíres, recebes um email de confirmação e enviamos-te o acesso à app StayPerfit.`);
}

async function captureLead(to: string, contactName: string, text: string, plan: string) {
  const email = (text.match(EMAIL)?.[0] ?? '').toLowerCase().replace(/[.,;]+$/, '');
  const given = text.replace(EMAIL, '').replace(/[\n,;:]+/g, ' ').replace(/\b(nome|email|e-mail|o meu|é|sou|chamo-me|me chamo)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const name = (given.length >= 3 && given.length <= 80 ? given : contactName || email.split('@')[0]).slice(0, 80);
  const since = encodeURIComponent(new Date(Date.now() - 24 * 3600e3).toISOString());
  const same = await rest(`leads?select=id&email=eq.${encodeURIComponent(email)}&source=like.WhatsApp*&created_at=gte.${since}`).then((r) => r.json()).catch(() => []);
  if (!Array.isArray(same) || same.length === 0) {
    const now = new Date();
    await rest('leads', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
      name, email, phone: '+' + to, source: plan ? `WhatsApp (${PLAN_INFO[plan].label})` : 'WhatsApp (dados do plano)',
      date: now.toLocaleDateString('pt-PT', { timeZone: 'Europe/Lisbon' }), time: now.toLocaleTimeString('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' }),
    }) });
  }
  await rest(`wa_contacts?wa_id=eq.${to}`, { method: 'PATCH', body: JSON.stringify({ lead_name: name, lead_email: email }) });
  if (plan) await sendPayLink(to, plan, name, email);
  else await sendText(to, `Obrigado, ${name.split(' ')[0]}! Recebemos o teu nome e email. Que plano queres começar? Escreve *mensal* (35 €/mês, sem permanência) ou *trimestral* (33 €/mês, faturado 99 € de 3 em 3 meses).`);
}

async function onMessage(m: any, contactName: string) {
  const from = String(m.from ?? ''); const id = String(m.id ?? '');
  if (!/^\d{6,20}$/.test(from)) return;
  const cur = await rest(`wa_contacts?wa_id=eq.${from}&select=*`).then((r) => r.json());
  const row = Array.isArray(cur) ? cur[0] : null;
  if (row?.last_msg_id === id) return; // reenvio do mesmo evento
  const now = Date.now();
  const isNew = !row || now - new Date(row.last_seen).getTime() > 14 * 864e5;
  const open = openNow();
  const text = String(m.text?.body ?? '').toLowerCase();
  const pick = m.type === 'interactive' ? String(m.interactive?.list_reply?.id ?? m.interactive?.button_reply?.id ?? '') : '';
  let sentAway = false;

  const chosen = /trimestral/.test(text) ? 'trimestral' : /\bmensal\b/.test(text) ? 'mensal' : '';
  if (!row) await rest('wa_contacts?on_conflict=wa_id', { method: 'POST', body: JSON.stringify({ wa_id: from }) });
  if (chosen) await rest(`wa_contacts?wa_id=eq.${from}`, { method: 'PATCH', body: JSON.stringify({ plan: chosen }) });
  const plan = chosen || (row?.plan ?? '');
  if (pick.startsWith('day:')) await offerHours(from, pick.slice(4));
  else if (pick.startsWith('slot:')) await bookSlot(from, pick.slice(5), contactName);
  else if (EMAIL.test(String(m.text?.body ?? ''))) await captureLead(from, contactName, String(m.text.body), plan);
  else if (chosen && row?.lead_email) await sendPayLink(from, chosen, row.lead_name || contactName || row.lead_email, row.lead_email);
  else if (chosen === 'trimestral') await sendText(from, PLAN_TRIMESTRAL + (open ? '' : CLOSED_NOTE));
  else if (chosen === 'mensal') await sendText(from, PLAN_MENSAL + (open ? '' : CLOSED_NOTE));
  else if (/chamada|agendar|marcar/.test(text)) { if (!(await offerSlots(from, SLOTS_BODY))) await sendText(from, GREETING); }
  else if (/acompanhamento|como funciona/.test(text)) await sendText(from, INFO + (open ? '' : CLOSED_NOTE));
  else if (isNew && open) { if (!(await offerSlots(from, SLOTS_BODY))) await sendText(from, GREETING); }
  else if (!open && (!row?.last_away || now - new Date(row.last_away).getTime() > 12 * 3600e3)) { await sendText(from, AWAY); sentAway = true; }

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
    for (const e of JSON.parse(body)?.entry ?? []) for (const c of e.changes ?? []) for (const m of c.value?.messages ?? []) await onMessage(m, String(c.value?.contacts?.[0]?.profile?.name ?? ''));
  } catch (err) { console.error('webhook', String(err)); }
  return new Response('ok');
});
