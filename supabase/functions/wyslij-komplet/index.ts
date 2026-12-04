// Sends the generated packet of a submission to the employer for signing:
// by e-mail from the office mailbox (SMTP of mail.td-group.pl, kadry@td-group.pl;
// needs the SMTP_PASS secret) and / or to the client's
// Telegram chat (TELEGRAM_BOT_TOKEN + the chat id from the clients sheet).
// PORTAL ONLY, Kadry section. The PDF is the one the generator saved for this
// submission (payload.komplet.path in the portal-documents bucket).
//
// POST { action: "test_mail" }  -> { ok } — verifies the SMTP login, sends nothing
// POST { action: "info", id }
//   -> { komplet, filename, email_zgloszenie, email_baza, telegram, mail_configured }
// POST { action: "send", id, email?, mail: bool, telegram: bool }   (the send log keeps the mail's Message-ID)
//   -> { mail: "ok" | "skipped" | "not_configured" | "<error>", telegram: same, status }

import nodemailer from "npm:nodemailer@6.9.14";
import { loadKlienci, okMail } from "../_shared/klienci.ts";
import { zRejestrem } from "../_shared/maile.ts";
import { blok, h, LOGO_ZALACZNIK, ukladMaila, RODO_TEKST } from "../_shared/mail_html.ts";
import { kluczAkcji, mozna, odmowa, wylaczone, type Wyl } from "../_shared/uprawnienia.ts";
import { blokadaKlienta, komunikatBlokady } from "../windykacja/blokada.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const TG = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
// The mail goes out through the office's own server, so it really comes from
// kadry@td-group.pl and passes the domain's strict SPF / DMARC. Port 465 (implicit
// TLS): edge functions may not open 25 / 587.
const SMTP_HOST = Deno.env.get("SMTP_HOST") ?? "smtp.jdm.pl";
const SMTP_PORT = Number(Deno.env.get("SMTP_PORT") ?? "465");
const SMTP_USER = Deno.env.get("SMTP_USER") ?? "kadry@td-group.pl";
const SMTP_PASS = Deno.env.get("SMTP_PASS") ?? "";
const MAIL_FROM = `TD Consulting Group — Kadry <${SMTP_USER}>`;
const BUCKET = "portal-documents";

function cors(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin ?? "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
  };
}
function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors(origin) } });
}
// Uprawnienia szczegółowe: the catalogue key of each action (the rest of them need the page's key)
const BAZA = "kadry.zgloszenia";
const AKCJE: Record<string, string> = { send: "kadry.zgloszenia.wyslij" };
async function portalUser(req: Request): Promise<{ email: string; admin: boolean; wyl: Wyl } | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const u = await r.json();
  const secs = u?.app_metadata?.portal_sections;
  const kadry = u?.app_metadata?.portal_admin === true || !Array.isArray(secs) || secs.includes("kadry");
  return u?.app_metadata?.portal === true && kadry ? { email: u.email ?? "", admin: u.app_metadata.portal_admin === true, wyl: wylaczone(u.app_metadata) } : null;
}
// x-portal-funkcja: the database's record of changes in submissions (zatrudnienie_zmiany) names the function
function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", "x-portal-funkcja": "wyslij-komplet", ...(init.headers ?? {}) },
  });
}

// Daily caps of sends (table klienci_limity through klienci_limit(): one atomic counter per key and day).
// When the counter cannot be read the send is refused — a komplet is never sent uncounted.
const NA_OSOBE = 40, RAZEM = 120;
async function limit(klucz: string, max: number): Promise<boolean> {
  try {
    const r = await db("rpc/klienci_limit", { method: "POST", body: JSON.stringify({ p_klucz: klucz, p_max: max, p_ile: 1 }) });
    return r.ok ? (await r.json()) === true : (await r.body?.cancel(), false);
  } catch (e) { console.error("limit", e instanceof Error ? e.name : "error"); return false; }
}
export const jedenAdres = (s: string) => s.length <= 254 && okMail(s) && !/[,;:<>()\[\]"\\]/.test(s);
// may the address just used be kept as the firm's: the client's own, the base has none, not the office's mailbox
export const doBazy = (to: string, zeZgloszenia: unknown, wBazie: string): boolean =>
  !wBazie && jedenAdres(to) && to.toLowerCase() === String(zeZgloszenia ?? "").trim().toLowerCase() && !/@td-group\.pl$/i.test(to);
// scans recorded by `zadania` that belong to an older komplet file (they arrived before the current file was generated)
// or are unreadable; with no generation time the scans are kept (zadania/skany.ts then counts every send as this file's)
// deno-lint-ignore no-explicit-any
export function skanyNieaktualne(p: any): boolean {
  const s = p?.skany_wplynely;
  if (!s) return false;
  const sAt = Date.parse(String(s.at ?? "")), kAt = Date.parse(String(p?.komplet?.at ?? ""));
  return isNaN(sAt) || (!isNaN(kAt) && sAt < kAt);
}
// the client's contact data from the client base (by NIP)
async function clientContact(nip: string): Promise<{ email: string; chat: string }> {
  if (!/^\d{10}$/.test(nip)) return { email: "", chat: "" };
  try {
    const k = (await loadKlienci()).get(nip);
    return { email: k?.email ?? "", chat: k?.chat ?? "" };
  } catch (e) { console.error("klienci", e); return { email: "", chat: "" }; }
}

// The request comes first: the client must send the signed scans back as a reply to THIS mail — the daily run of
// `zadania` finds the reply in kadry@ by its In-Reply-To / References and reminds the client until it arrives.
export function messageText(worker: string, firma: string, typ: string) {
  const umowa = typ === "praca" ? "umowa o pracę" : "umowa zlecenie";
  return `Dzień dobry,

w załączniku przesyłamy komplet dokumentów do zatrudnienia: ${worker} (${umowa})${firma ? ", " + firma.replace(/\.$/, "") : ""}.

PROSIMY O ODESŁANIE PODPISANYCH SKANÓW W ODPOWIEDZI NA TĘ WIADOMOŚĆ:
1. Proszę wydrukować wszystkie dokumenty z załącznika.
2. Dokumenty podpisuje pracownik oraz osoba reprezentująca firmę.
3. Proszę zeskanować wszystkie strony (PDF albo czytelne zdjęcia).
4. Proszę kliknąć „Odpowiedz” na tę wiadomość i dołączyć skany jako załączniki.

Dlaczego to ważne: umowa musi być podpisana przed dopuszczeniem pracownika do pracy, a podpisane dokumenty pracodawca przechowuje w dokumentacji pracowniczej.

Dopóki skany do nas nie wpłyną, będziemy co kilka dni przypominać o nich w tym wątku. Jeżeli dokumenty zostały już odesłane inną drogą, prosimy o krótką informację w odpowiedzi.

Pozdrawiamy
Dział kadr — TD Consulting Group

${RODO_TEKST}`;
}

// The same mail as HTML (the text above stays its plain-text part and the registry's record): same wording, laid out.
export function messageHtml(worker: string, firma: string, typ: string) {
  const umowa = typ === "praca" ? "umowa o pracę" : "umowa zlecenie";
  return ukladMaila({
    tytul: `Dokumenty do podpisu — ${worker}`,
    zajawka: "Komplet dokumentów do zatrudnienia w załączniku. Prosimy o odesłanie podpisanych skanów w odpowiedzi.",
    tresc: h`${blok.akapit("Dzień dobry,")}
${blok.akapit("w załączniku przesyłamy **komplet dokumentów do zatrudnienia**:")}
${blok.dane([["Pracownik", worker], ["Rodzaj umowy", umowa], ["Firma", firma]])}
${blok.kroki("Prosimy o odesłanie podpisanych skanów w odpowiedzi na tę wiadomość", [
  "Proszę wydrukować wszystkie dokumenty z załącznika.",
  "Dokumenty podpisuje **pracownik** oraz **osoba reprezentująca firmę**.",
  "Proszę zeskanować wszystkie strony (PDF albo czytelne zdjęcia).",
  "Proszę kliknąć **„Odpowiedz”** na tę wiadomość i dołączyć skany jako załączniki.",
])}
${blok.sekcja("Dlaczego to ważne", "Umowa musi być podpisana przed dopuszczeniem pracownika do pracy, a podpisane dokumenty pracodawca przechowuje w dokumentacji pracowniczej.")}
${blok.notka("Dopóki skany do nas nie wpłyną, będziemy co kilka dni przypominać o nich w tym wątku. Jeżeli dokumenty zostały już odesłane inną drogą, prosimy o krótką informację w odpowiedzi.")}
${blok.podpis()}`,
  });
}

// The Telegram caption: replies to the bot never reach the portal (the shared bot is read by another program), so the
// signed scans are asked for by e-mail — as a reply to the mail sent now, or to kadry@ when no mail went out.
export function telegramText(worker: string, firma: string, typ: string, mailTo: string | null) {
  const umowa = typ === "praca" ? "umowa o pracę" : "umowa zlecenie";
  const jak = mailTo
    ? `Ten sam komplet wysłaliśmy e-mailem na adres ${mailTo}. PODPISANE SKANY PROSIMY ODESŁAĆ E-MAILEM — klikając „Odpowiedz” na tamtą wiadomość i dołączając skany. Odpowiedzi tutaj, w Telegramie, nie trafiają do działu kadr.`
    : "PODPISANE SKANY PROSIMY ODESŁAĆ E-MAILEM na adres kadry@td-group.pl. Odpowiedzi tutaj, w Telegramie, nie trafiają do działu kadr.";
  return `Dzień dobry,

w załączniku przesyłamy komplet dokumentów do zatrudnienia: ${worker} (${umowa})${firma ? ", " + firma : ""}.

Prosimy wydrukować wszystkie dokumenty, podpisać je (pracownik oraz osoba reprezentująca firmę) i zeskanować wszystkie strony.

${jak}

Umowa musi być podpisana przed dopuszczeniem pracownika do pracy.

Dział kadr — TD Consulting Group`;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  const me = await portalUser(req);
  if (!me) return json({ error: "Brak dostępu (portal, sekcja Kadry)." }, 403, origin);

  let body: { action?: string; id?: string; email?: string; mail?: boolean; telegram?: boolean };
  try { body = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400, origin); }
  // the per-function switch-off list, after the section check above
  const klucz = kluczAkcji(AKCJE, body?.action, BAZA);
  if (!mozna(me, klucz)) return json(odmowa(klucz), 403, origin);
  // Checks the mailbox login without sending anything.
  if (body.action === "test_mail") {
    if (!SMTP_PASS) return json({ ok: false, error: "Brak hasła (SMTP_PASS)." }, 200, origin);
    try {
      await nodemailer.createTransport({ host: SMTP_HOST, port: SMTP_PORT, secure: true, auth: { user: SMTP_USER, pass: SMTP_PASS } }).verify();
      return json({ ok: true, user: SMTP_USER, host: SMTP_HOST }, 200, origin);
    } catch (e) {
      return json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) }, 200, origin);
    }
  }
  if (!/^[0-9a-f-]{36}$/i.test(body.id ?? "")) return json({ error: "Brak identyfikatora zgłoszenia." }, 400, origin);

  try {
    const r = await db(`zatrudnienie_zgloszenia?id=eq.${body.id}&select=id,worker_name,status,payload`);
    const row = r.ok ? (await r.json())[0] : null;
    if (!row) return json({ error: "Nie znaleziono zgłoszenia." }, 404, origin);
    const p = row.payload ?? {};
    const komplet = p.komplet ?? null;
    const contact = await clientContact(String(p.z_nip ?? "").replace(/\D/g, ""));
    // the client's service is suspended until its debt is paid (module windykacja): no komplet goes out
    const blokada = await blokadaKlienta(String(p.z_nip ?? "").replace(/\D/g, ""), "komplet");

    if (body.action === "info") {
      return json({
        komplet: !!komplet?.path, filename: komplet?.filename ?? "", wygenerowano: komplet?.at ?? null,
        email_zgloszenie: okMail(p.z_email ?? "") ? p.z_email : "",
        email_baza: okMail(contact.email) ? contact.email : "",
        telegram: !!(TG && contact.chat), mail_configured: !!SMTP_PASS, mail_from: SMTP_USER,
        wyslano: Array.isArray(p.wyslano) ? p.wyslano : [],
        blokada: blokada ? { kwota: blokada.kwota, od: blokada.od, komunikat: komunikatBlokady(blokada) } : null,
      }, 200, origin);
    }
    if (body.action !== "send") return json({ error: "Nieznana akcja." }, 400, origin);
    if (blokada) return json({ error: komunikatBlokady(blokada), kod: "blokada" }, 423, origin);
    if (!komplet?.path) return json({ error: "Najpierw wygeneruj komplet dokumentów dla tego zgłoszenia." }, 400, origin);
    if (!body.mail && !body.telegram) return json({ error: "Wybierz e-mail lub Telegram." }, 400, origin);

    // The path sits in the submission's payload, which a Kadry user can edit: it is read with the
    // service role, so only a komplet the portal itself saved is accepted — the exact shape
    // history.js writes ("umowa-zlecenie/<date>/<id>.pdf"), known to the document history, and a PDF.
    const path = String(komplet.path);
    const ZLY = "Zapisany komplet ma nieprawidłową ścieżkę pliku — wygeneruj komplet ponownie.";
    if (!/^umowa-zlecenie\/\d{4}-\d{2}-\d{2}\/[A-Za-z0-9-]{1,64}\.pdf$/.test(path) || path.includes("..")) return json({ error: ZLY, kod: "sciezka" }, 400, origin);
    const h = await db(`portal_doc_history?pdf_path=eq.${encodeURIComponent(path)}&doc_type=eq.umowa-zlecenie&select=id&limit=1`);
    if (!h.ok || !(await h.json()).length) return json({ error: ZLY, kod: "sciezka" }, 400, origin);
    const file = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
      headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
    });
    if (!file.ok) return json({ error: "Nie udało się odczytać pliku kompletu." }, 502, origin);
    const pdf = new Uint8Array(await file.arrayBuffer());
    if (!(pdf.length > 4 && pdf[0] === 0x25 && pdf[1] === 0x50 && pdf[2] === 0x44 && pdf[3] === 0x46)) return json({ error: ZLY, kod: "sciezka" }, 400, origin);
    const filename = String(komplet.filename || "komplet.pdf").replace(/[^A-Za-z0-9_.\-]+/g, "_").slice(0, 120) || "komplet.pdf";
    const text = messageText(row.worker_name ?? "", p.z_nazwa ?? "", p.u_typ ?? "");
    const html = messageHtml(row.worker_name ?? "", p.z_nazwa ?? "", p.u_typ ?? "");

    let mail = "skipped", telegram = "skipped", messageId: string | null = null, subject = "";
    const to = String((body.email ?? "").trim() || p.z_email || contact.email || "");
    // one recipient only: a single plain address (no lists, no display names), checked before anything is counted
    if (body.mail && SMTP_PASS && !jedenAdres(to)) return json({ error: "Podaj jeden poprawny adres e-mail klienta (bez przecinków i dodatkowych adresów).", kod: "adres" }, 400, origin);
    // a komplet carries a worker's full personal data: sends are counted per person and per day
    if (!(await limit(`wyslij:${me.email.toLowerCase()}`, NA_OSOBE))) return json({ error: `Osiągnięto dzienny limit wysyłek kompletów z Twojego konta (${NA_OSOBE}). Spróbuj jutro albo poproś administratora.`, kod: "limit" }, 429, origin);
    if (!(await limit("wyslij:razem", RAZEM))) return json({ error: `Osiągnięto dzienny limit wysyłek kompletów z portalu (${RAZEM}). Spróbuj jutro albo poproś administratora.`, kod: "limit" }, 429, origin);
    if (body.mail) {
      if (!SMTP_PASS) mail = "not_configured";
      else if (!okMail(to)) mail = "Brak poprawnego adresu e-mail klienta.";
      else {
        try {
          const tr = nodemailer.createTransport({ host: SMTP_HOST, port: SMTP_PORT, secure: true, auth: { user: SMTP_USER, pass: SMTP_PASS } });
          subject = `Dokumenty do podpisu — ${row.worker_name ?? ""}`;
          const info = await zRejestrem({
            funkcja: "wyslij-komplet", rodzaj: "komplet", dzial: "kadry.zgloszenia", od: MAIL_FROM, do: to, udw: SMTP_USER, temat: subject, tekst: text,
            zalaczniki: [{ nazwa: filename, typ: "application/pdf", bytes: pdf }],
            nip: String(p.z_nip ?? "").replace(/\D/g, ""), klientNazwa: String(p.z_nazwa ?? ""), zgloszenia: [row.id], kto: me.email,
          }, () => tr.sendMail({
            from: MAIL_FROM, to, bcc: SMTP_USER, // a copy stays in the office mailbox
            // text + HTML (multipart/alternative); the logo is an inline image of the HTML, not a file for the registry
            subject, text, html, attachments: [{ filename, content: pdf, contentType: "application/pdf" }, LOGO_ZALACZNIK()],
          }));
          // the thread the reminders answer and the client's reply is matched by (zadania/skany.ts)
          const mid = (info as { messageId?: unknown } | null)?.messageId;
          messageId = typeof mid === "string" && /^<[^<>\s]{1,290}>$/.test(mid) ? mid : null;
          mail = "ok";
        } catch (e) {
          console.error("smtp", e);
          mail = "Błąd wysyłki e-mail: " + String((e as Error)?.message ?? e).slice(0, 120);
        }
      }
    }
    if (body.telegram) {
      if (!TG || !contact.chat) telegram = "Brak czatu Telegram tego klienta w bazie.";
      else {
        const fd = new FormData();
        fd.append("chat_id", contact.chat);
        // Telegram allows 1024 characters: whole paragraphs only, the request block always fits
        fd.append("caption", telegramText(row.worker_name ?? "", p.z_nazwa ?? "", p.u_typ ?? "", mail === "ok" ? to : null).split("\n\n").reduce((c, a) => (c.length + a.length + 2 <= 1000 ? (c ? c + "\n\n" : "") + a : c), ""));
        fd.append("document", new Blob([pdf], { type: "application/pdf" }), filename);
        // the bot token is part of the URL and a network error's text carries the URL: never log it as it is
        try {
          const t = await fetch(`https://api.telegram.org/bot${TG}/sendDocument`, { method: "POST", body: fd });
          telegram = t.ok ? "ok" : "Błąd wysyłki Telegram (" + t.status + ").";
          if (!t.ok) console.error("telegram", t.status, (await t.text()).split(TG).join("***").slice(0, 300));
        } catch (e) {
          console.error("telegram: błąd sieci", e instanceof Error ? e.name : "error");
          telegram = "Błąd wysyłki Telegram (brak połączenia).";
        }
      }
    }

    const sent = mail === "ok" || telegram === "ok";
    if (sent) {
      const log = (Array.isArray(p.wyslano) ? p.wyslano : []).concat([{
        at: new Date().toISOString(), by: me.email,
        email: mail === "ok" ? to : null, telegram: telegram === "ok",
        ...(mail === "ok" ? { message_id: messageId, temat: subject } : {}),
      }]);
      // a new komplet by e-mail asks for new signatures: a pause of the reminders no longer applies, nor do scans of an
      // OLDER komplet file; scans that came back for this very file stay (a re-send must not wipe a real arrival)
      const zmiany: Record<string, unknown> = mail === "ok" ? { wyslano: log, przypomnienia_stop: null, ...(skanyNieaktualne(p) ? { skany_wplynely: null } : {}) } : { wyslano: log };
      // only the send log is merged into the record (zatrudnienie_payload_zmien): a field HR changed in the card while
      // this send was under way is not written back with the value read at the start
      const kto: Record<string, string> = /^[\x21-\x7e]{3,254}$/.test(me.email) ? { "x-portal-kto": me.email } : {};
      await (await db("rpc/zatrudnienie_payload_zmien", {
        method: "POST", headers: kto, body: JSON.stringify({ p_id: row.id, p_zmiany: zmiany, p_oczekiwane: {} }),
      })).body?.cancel();
      await (await db(`zatrudnienie_zgloszenia?id=eq.${row.id}`, {
        method: "PATCH", headers: kto, body: JSON.stringify({ status: "wyslane" }),
      })).body?.cancel();
    }
    // The address the client gave in the form, now checked and used by HR, becomes the firm's address in the
    // clients base — only when the base has none (the public form can never change an address already there).
    // An address typed by HR only for this one send is not saved. Never fails the send that has just gone out.
    if (mail === "ok" && doBazy(to, p.z_email, contact.email)) {
      try {
        const z = await db("rpc/klienci_email_uzupelnij", { method: "POST", body: JSON.stringify({ p_nip: String(p.z_nip ?? "").replace(/\D/g, ""), p_email: to, p_kto: me.email }) });
        if (!z.ok) console.error("e-mail do bazy klientów", z.status);
        await z.body?.cancel();
      } catch (e) { console.error("e-mail do bazy klientów", e instanceof Error ? e.name : "error"); }
    }
    return json({ mail, telegram, to: mail === "ok" ? to : null, status: sent ? "wyslane" : row.status }, 200, origin);
  } catch (e) {
    console.error(e);
    return json({ error: "Wewnętrzny błąd serwera." }, 500, origin);
  }
});
