// Outage alert for the owner. Called by the external monitor (.github/workflows/monitor.yml) when the portal's
// database / sign-in stop answering, and once more when they are back. The alert path deliberately uses NO database:
// it must work while the database is down. One fixed recipient (secret ALARM_CHAT), fixed texts; the caller adds only
// a short technical note. Caller is checked by the ALARM_KEY secret (header x-alarm-key).
//
// Calls:
//   x-alarm-key  { stan: "awaria" | "ok", szczegoly?, restart?, wymus? }   alert (+ restart request)
//   x-alarm-key  { puls: true }               the monitor is alive (written to monitor_puls; only while the db is up)
//   x-cron-key   { action: "sprawdz_puls" }    pg_cron, every 30 min: tells the owner when the monitor has gone silent
//                                              (the two watch each other: GitHub watches the database, the database
//                                              watches GitHub)
const KEY = Deno.env.get("ALARM_KEY") ?? "";
const CRON_KEY = Deno.env.get("CRON_KEY") ?? "";
const CHAT = Deno.env.get("ALARM_CHAT") ?? "";
const TG = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
// Auto-restart (owner's decisions of 2026-10-13 and 2026-12-04): management token of the Supabase account, used for
// exactly these calls on this one project — read status/health, restart. Never returned, never logged.
const MGMT = Deno.env.get("SB_MGMT_TOKEN") ?? "";
const REF = "dpfxwkxpzqqjtmgqwozw";
const API = "https://api.supabase.com/v1/projects/" + REF;
const PULS_MAX_MIN = 40;

// Restarts the project unless a restart/restore is already running. Normally only when Supabase itself reports the
// database unhealthy; with `wymus` (the monitor has seen no answer for 15+ minutes) even when Supabase still says
// "healthy" — on 2026-12-04 the database hung for 6 hours while the project was reported ACTIVE_HEALTHY.
async function restart(wymus: boolean): Promise<string> {
  if (!MGMT) return "автоперезапуск не настроен";
  const h = { Authorization: "Bearer " + MGMT };
  try {
    const p = await fetch(API, { headers: h, signal: AbortSignal.timeout(20000) });
    const status = p.ok ? String((await p.json())?.status ?? "") : "";
    if (/RESTARTING|COMING_UP|RESTORING|UPGRADING|PAUS|INACTIVE|RESIZING/.test(status)) return "проект уже в состоянии " + status + " — не трогаю";
    if (!wymus) {
      const r = await fetch(API + "/health?services=db", { headers: h, signal: AbortSignal.timeout(30000) });
      if (!r.ok) return "не удалось узнать состояние базы (" + r.status + ") — подожду, через 15 минут перезапущу принудительно";
      const db = ((await r.json()) as Array<{ name: string; healthy: boolean }>).find((x) => x.name === "db");
      if (!db || db.healthy) return "Supabase считает базу исправной — подожду, через 15 минут перезапущу принудительно";
    }
    const x = await fetch(API + "/restart", { method: "POST", headers: h, signal: AbortSignal.timeout(30000) });
    return x.ok
      ? (wymus ? "база не отвечает 15+ минут — запустил перезапуск принудительно" : "база не отвечает — запустил перезапуск") + ", обычно это 5–7 минут"
      : "перезапуск не принят (" + x.status + ")";
  } catch (_e) { return "ошибка при обращении к Supabase — не перезапускаю"; }
}

function rowne(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const json = (b: unknown, s: number) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const srv = { apikey: SERVICE, Authorization: "Bearer " + SERVICE, "Content-Type": "application/json" };

async function telegram(tekst: string): Promise<boolean> {
  const r = await fetch(`https://api.telegram.org/bot${TG}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: CHAT, text: tekst, disable_web_page_preview: true }),
  });
  await r.body?.cancel();
  return r.ok;
}
const teraz = () => new Date().toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" });

async function puls(): Promise<Response> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/monitor_puls?on_conflict=id`, {
    method: "POST", headers: { ...srv, Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ id: 1, ostatni: new Date().toISOString() }), signal: AbortSignal.timeout(10000),
  });
  await r.body?.cancel();
  return json({ ok: r.ok }, r.ok ? 200 : 502);
}

async function sprawdzPuls(): Promise<Response> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/monitor_puls?id=eq.1&select=ostatni,zgloszono`, { headers: srv, signal: AbortSignal.timeout(10000) });
  if (!r.ok) { await r.body?.cancel(); return json({ error: "baza" }, 502); }
  const w = ((await r.json()) as Array<{ ostatni: string; zgloszono: string | null }>)[0];
  if (!w) return json({ ok: true, brak: true }, 200);
  const min = (Date.now() - Date.parse(w.ostatni)) / 60000;
  if (min < PULS_MAX_MIN) return json({ ok: true }, 200);
  // one message per silence, repeated at most every 6 hours
  if (w.zgloszono && Date.parse(w.zgloszono) > Date.parse(w.ostatni) && Date.now() - Date.parse(w.zgloszono) < 6 * 3600000) return json({ ok: true, juz: true }, 200);
  const ok = await telegram(`⚠️ Сторож портала молчит уже ${Math.round(min)} мин (${teraz()}). Сам портал работает, но сбои сейчас никто не отслеживает. Проверьте GitHub → docs-generator → Actions → monitor (Run workflow).`);
  if (ok) {
    const u = await fetch(`${SUPABASE_URL}/rest/v1/monitor_puls?id=eq.1`, { method: "PATCH", headers: { ...srv, Prefer: "return=minimal" }, body: JSON.stringify({ zgloszono: new Date().toISOString() }) });
    await u.body?.cancel();
  }
  return json({ ok }, ok ? 200 : 502);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!CHAT || !TG) return json({ error: "nie skonfigurowano" }, 503);
  const b = await req.json().catch(() => ({}));
  if (b?.action === "sprawdz_puls") {
    if (!CRON_KEY || !rowne(req.headers.get("x-cron-key") ?? "", CRON_KEY)) return json({ error: "forbidden" }, 403);
    return await sprawdzPuls();
  }
  if (!KEY || !rowne(req.headers.get("x-alarm-key") ?? "", KEY)) return json({ error: "forbidden" }, 403);
  if (b?.puls === true) return await puls();
  const stan = b?.stan === "ok" ? "ok" : "awaria";
  const szczegoly = String(b?.szczegoly ?? "").replace(/[^\p{L}\p{N} .,:;=()\/_-]/gu, " ").slice(0, 300);
  const akcja = stan === "awaria" && b?.restart === true ? await restart(b?.wymus === true) : "";
  const tekst = stan === "ok"
    ? `✅ Портал снова работает (${teraz()}).${szczegoly ? "\n" + szczegoly : ""}`
    : `🚨 Портал не отвечает: база данных / вход недоступны (${teraz()}).\n${szczegoly}\n${akcja ? "Действие: " + akcja + "." : "Перезапуск уже запускался недавно — жду результата."}`;
  const ok = await telegram(tekst);
  return json({ ok, restart: /запустил перезапуск/.test(akcja) }, ok ? 200 : 502);
});
