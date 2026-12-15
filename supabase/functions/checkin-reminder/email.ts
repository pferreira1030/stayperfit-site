// Modelo de email com o aspeto do site StayPerfit (preto, vermelho, branco).
export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const FONT = "'Geist','Inter',-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";

export function layout(opts: { preheader: string; title: string; bodyHtml: string; cta?: { label: string; url: string }; footer?: string }) {
  const { preheader, title, bodyHtml, cta, footer } = opts;
  const button = cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 8px"><tr><td style="background:#ff0000;border-radius:999px">
         <a href="${esc(cta.url)}" style="display:inline-block;padding:15px 30px;font:600 16px ${FONT};color:#ffffff;text-decoration:none">${esc(cta.label)}</a>
       </td></tr></table>`
    : '';
  return `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#080808">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#080808">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#080808"><tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
    <tr><td style="padding:0 4px 20px"><a href="https://stayperfit.pt"><img src="https://stayperfit.pt/logo.png" alt="StayPerfit" height="36" style="height:36px;width:auto;border:0;display:block"></a></td></tr>
    <tr><td style="background:#0f0f0f;border:1px solid #232323;border-radius:20px;padding:36px 32px">
      <div style="height:3px;width:44px;background:#ff0000;border-radius:2px;margin:0 0 22px"></div>
      <h1 style="margin:0 0 14px;font:700 26px/1.25 ${FONT};color:#ffffff;letter-spacing:-.01em">${esc(title)}</h1>
      <div style="font:400 16px/1.65 ${FONT};color:#d6d6d6">${bodyHtml}</div>
      ${button}
    </td></tr>
    <tr><td style="padding:22px 8px 0;font:400 12.5px/1.6 ${FONT};color:#7a7a7a;text-align:center">
      ${footer ?? 'StayPerfit &middot; Coaching de treino e nutrição'}<br>
      <a href="https://stayperfit.pt" style="color:#9a9a9a">stayperfit.pt</a> &middot;
      <a href="https://stayperfit.pt/privacidade" style="color:#9a9a9a">Privacidade</a>
    </td></tr>
  </table>
</td></tr></table></body></html>`;
}

export function rows(items: [string, string][]) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 0">${items
    .map(([k, v]) => `<tr><td style="padding:9px 0;border-top:1px solid #232323;font:500 13px ${FONT};color:#8a8a8a;width:120px">${esc(k)}</td><td style="padding:9px 0;border-top:1px solid #232323;font:600 15px ${FONT};color:#ffffff">${v}</td></tr>`)
    .join('')}</table>`;
}

export async function sendEmail(p: { to: string; subject: string; html: string; replyTo?: string }) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'StayPerfit <avisos@stayperfit.pt>', to: [p.to], subject: p.subject, html: p.html, ...(p.replyTo ? { reply_to: p.replyTo } : {}) }),
  });
  return { ok: r.ok, text: await r.text() };
}
