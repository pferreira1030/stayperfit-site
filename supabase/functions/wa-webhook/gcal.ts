// Google Calendar via conta de serviço (o calendário é partilhado com o email da conta de serviço).
// Segredos: GOOGLE_SA_JSON (chave JSON da conta de serviço) e GOOGLE_CALENDAR_ID (por omissão, o email do calendário).
const b64u = (b: ArrayBuffer | string) => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : new Uint8Array(b);
  let s = ''; bytes.forEach((x) => (s += String.fromCharCode(x)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const calendarConfigured = () => !!Deno.env.get('GOOGLE_SA_JSON') && !!Deno.env.get('GOOGLE_CALENDAR_ID');

let cached: { token: string; exp: number } | null = null;
async function accessToken() {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const sa = JSON.parse(Deno.env.get('GOOGLE_SA_JSON')!);
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64u(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/calendar', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const pem = String(sa.private_key).replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${claim}`)));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }) });
  const j = await r.json();
  if (!j.access_token) throw new Error('google token: ' + JSON.stringify(j).slice(0, 200));
  cached = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
  return cached.token;
}

const cal = () => encodeURIComponent(Deno.env.get('GOOGLE_CALENDAR_ID')!);

export async function busy(fromIso: string, toIso: string): Promise<{ start: number; end: number }[]> {
  const r = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST', headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ timeMin: fromIso, timeMax: toIso, items: [{ id: Deno.env.get('GOOGLE_CALENDAR_ID') }] }),
  });
  const j = await r.json();
  const list = j?.calendars?.[Deno.env.get('GOOGLE_CALENDAR_ID')!]?.busy ?? [];
  return list.map((b: any) => ({ start: new Date(b.start).getTime(), end: new Date(b.end).getTime() }));
}

export async function createEvent(startIso: string, minutes: number, summary: string, description: string) {
  const end = new Date(new Date(startIso).getTime() + minutes * 60_000).toISOString();
  const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${cal()}/events`, {
    method: 'POST', headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ summary, description, start: { dateTime: startIso, timeZone: 'Europe/Lisbon' }, end: { dateTime: end, timeZone: 'Europe/Lisbon' }, reminders: { useDefault: false, overrides: [{ method: 'email', minutes: 1440 }, { method: 'popup', minutes: 1440 }, { method: 'popup', minutes: 30 }] } }),
  });
  if (!r.ok) throw new Error('evento: ' + (await r.text()).slice(0, 300));
  return await r.json();
}
