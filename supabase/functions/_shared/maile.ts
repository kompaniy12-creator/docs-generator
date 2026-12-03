// Wysłane e-maile — every e-mail the portal sends is recorded in maile_wyslane (see migrations/maile_wyslane.sql).
//
//   const info = await zRejestrem({ funkcja, rodzaj, dzial, … }, () => tr.sendMail({ … }));
//
// zRejestrem() runs the send exactly once and hands back its result or its very error; the record is made behind it
// (EdgeRuntime.waitUntil), so it can neither delay, fail nor repeat a send. What goes wrong here is a short code in
// the console, nothing else.
//
// LOOK: every mail sent through here uses the branded layout of mail_html.ts (ukladMaila + LOGO_ZALACZNIK, RODO_TEKST
// at the end of the text part); the registry gets the plain text, never the HTML. Only the Poczta module's own
// correspondence is sent as staff wrote it (see mail_html.ts; enforced by mail_html_test.ts).
//
// SECRETS ARE NEVER STORED: login mails of the client profile (BEZ_TRESCI) are recorded without text and files;
// everywhere else maskuj() replaces links that may open something, passwords, codes and tokens — before anything
// leaves this module. Of an error only its code is kept (the server's text may quote anything).

const env = (k: string) => Deno.env.get(k) ?? "";
export const BUCKET = "maile-wyslane";
export const MAX_PLIK = 20 * 1024 * 1024, MAX_RAZEM = 25 * 1024 * 1024, MAX_TRESC = 200000;
export const LINK_USUNIETY = "[link usunięty ze względów bezpieczeństwa]", DANE_USUNIETE = "[usunięto ze względów bezpieczeństwa]";
/** Sending functions whose mails are never stored with text or files (the table refuses them too). */
export const BEZ_TRESCI = new Set(["klient", "poczta"]);

export type Mail = {
  funkcja: string; rodzaj: string;
  /** The catalogue key a person needs to see the record (maile/logic.ts DZIALY); null = administrators only. */
  dzial: string | null;
  od: string; do: string | string[]; dw?: string | string[]; udw?: string | string[];
  temat: string; tekst?: string; html?: string;
  zalaczniki?: { nazwa: string; typ: string; bytes: Uint8Array }[];
  klient?: string | null; klientNazwa?: string | null; nip?: string | null; zgloszenia?: string[];
  /** Staff e-mail, or "system". */
  kto?: string;
  /** Values that are in the text and must not be stored (a personal link…), removed whatever they look like. */
  sekrety?: (string | null | undefined)[];
};
type Wynik = { ok: boolean; w: unknown };

// ---------------------------------------------------------------- masking
// Only these sites may keep a path: elsewhere an invitation or a meeting looks like any other address
// (meet.google.com/abc-defg-hij, example.com/login/482913), so just a bare home page stays.
const ZNANE = /(?:^|\.)(?:td-group\.pl|gov\.pl|zus\.pl|europa\.eu)$/i;
// One piece of a path or of a long word: letters in one case, a number, or a short "pit4" — anything else may be a key.
const ZWYKLE = /^(?:\p{Lu}?\p{Ll}{0,24}|\p{Lu}{1,24}|\d{1,8}|\p{Ll}{1,5}\d{1,2}|\d{1,2}\p{Ll}{1,5}|)$/u;
const podejrzane = (s: string) => s.split(/[-._]/).some((x) => !ZWYKLE.test(x));
function bezpiecznyLink(link: string): boolean {
  const m = /^(?:https?:\/\/)?([^/?#]+)([^]*)$/i.exec(link);
  // only a plain address of a page: no parameters, no fragment, no login part, no path on a foreign site, no key in the path
  if (!m || /^[a-z][a-z0-9+.-]*:\/\//i.test(m[1]) || /[?#@%;=]/.test(link)) return false;
  const host = m[1].replace(/:\d{1,5}$/, "");
  if (m[2].length > 1 && (!ZNANE.test(host) || /\/\d{4,8}(?:\/|$)/.test(m[2]))) return false; // (a number may be a one-time code)
  return /^[a-z0-9.-]{1,253}$/i.test(host) && host.split(".").every((x) => x.length <= 30 && !podejrzane(x)) && !m[2].split("/").some(podejrzane);
}
// with a scheme (any), or "domain/…" / "domain?…" / "domain#…" without one
const LINK = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s<>"'`]+|(?<![a-z0-9])(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}(?::\d{1,5})?[/?#][^\s<>"'`]*/gi;
const ETYKIETY = "has(?:ł|l)(?:o|a|em|u)|password|passwd|passphrase|парол[ьяюе]?м?|(?:kod|код|code)[\\p{L}]{0,3}[ \\t]+(?:dost[ęe]pu|logowania|jednorazow|weryfikac|autoryzac|aktywac|potwierdz|sms|pin|доступ|вход|вхід|входу|подтвержд|підтвердж|одноразов|активац)[\\p{L}]{0,10}|(?:verification|access|login|one-time|security)[ \\t]+code|pin|puk|otp|token|klucz[ \\t]+(?:api|dost[ęe]pu)|api[ _-]?key|secret|sekret";
// "hasło do pliku: abc", "hasło to abc", "Hasło:\nabc" — the rest of that line goes
const DANE = new RegExp(`(?<![\\p{L}\\d])((?:${ETYKIETY})(?![\\p{L}\\d])(?:[^\\n:=]{0,60}[:=]|[ \\t]+(?:to|jest|is|це|это)(?![\\p{L}\\d])[ \\t]*:?|[ \\t]+[–—-]|[ \\t]+(?=\\S*\\d)(?=\\S{4,})))\\s*[^\\n]+`, "giu");
const KLUCZE: RegExp[] = [
  /(?<![\p{L}\d])(?:kod|код|code)[ \t]*(?:[:=–—-]|(?:to|jest|is|це|это)(?![\p{L}\d])[ \t]*:?)\s*\d{4,8}(?![\d-])/giu, // "Kod: 482913", "kod to 482913" (a postal code stays)
  /\beyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)?/g,            // JWT
  /\b\d{6,12}:[\w-]{30,}/g,                              // Telegram bot token
  /\b(?:sk|pk|rk|sbp|sb|ghp|gho|xox[a-z])[-_][\w-]{16,}/g, // API keys
  /\b(?:bearer|basic)\s+[\w.~+/=-]{12,}/gi,
];
const DLUGIE = /[A-Za-z0-9+/_=-]{24,}/g;
// (an account number in one piece, PL + digits, is not a key)
const dlugiKlucz = (s: string) => !/^[A-Z]{2}\d{14,32}$/.test(s) && /[A-Za-z]/.test(s) && /\d/.test(s) && s.split("/").some((x) => x.replace(/=+$/, "").length >= 20 && podejrzane(x.replace(/=+$/, "")));

/** The text as it may be stored. Rather too much masked than too little. */
export function maskuj(tekst: unknown, sekrety: Mail["sekrety"] = []): string {
  let t = String(tekst ?? "").toWellFormed().replace(/\r\n?/g, "\n").replace(/[\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\u0000-\u0008\u000b-\u001f\u007f]/g, "");
  for (const s of sekrety) if (s && s.length >= 4) t = t.split(s).join(/:\/\/|\//.test(s) ? LINK_USUNIETY : DANE_USUNIETE);
  t = t.replace(LINK, (l) => {
    const ogon = /[.,;:!?)\]}»”]+$/.exec(l)?.[0] ?? "", sam = l.slice(0, l.length - ogon.length);
    return (bezpiecznyLink(sam) ? sam : LINK_USUNIETY) + ogon;
  });
  t = t.replace(DANE, (_c, przed) => `${przed} ${DANE_USUNIETE}`);
  for (const k of KLUCZE) t = t.replace(k, DANE_USUNIETE);
  return t.replace(DLUGIE, (s) => (dlugiKlucz(s) ? DANE_USUNIETE : s));
}
/** The same for a file name; its extension stays. */
function maskujNazwe(n: unknown, sekrety: Mail["sekrety"]): string {
  const nazwa = String(n ?? ""), roz = /\.[A-Za-z]{2,4}$/.exec(nazwa)?.[0] ?? "", sama = nazwa.slice(0, nazwa.length - roz.length);
  const m = maskuj(sama, sekrety);
  return m === sama ? nazwa : m + roz;
}
/** HTML is kept only as plain text: nothing to run, nothing to load, no hidden address behind a link. */
export function htmlNaTekst(html: string): string {
  const ENC: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return html.slice(0, MAX_TRESC * 2).replace(/<!--[^]*?(?:-->|$)/g, "").replace(/<(script|style|head|title)\b[^]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n").replace(/<[^<>]*>/g, "")
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (c, d, h, n) => {
      if (n) return ENC[String(n).toLowerCase()];
      const k = d ? Number(d) : parseInt(h, 16);
      return k > 31 && k <= 0x10ffff ? String.fromCodePoint(k) : c;
    }).replace(/\n{3,}/g, "\n\n").trim();
}

// ---------------------------------------------------------------- small checks
// (half of an emoji — also one made by a cut — would make the database refuse the whole record)
// deno-lint-ignore no-control-regex
const linia = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max).toWellFormed();
const adresy = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []).map((a) => linia(a, 254)).filter(Boolean).slice(0, 100);
/** A file name that is safe everywhere: no path, no control or direction characters, never empty or hidden. */
export function bezpiecznaNazwa(n: unknown): string {
  const s = linia(n, 400).replace(/[\\/:*?"<>|;]/g, "_").replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  const roz = /\.[A-Za-z0-9]{1,8}$/.exec(s)?.[0] ?? "";
  return s.length <= 120 ? s || "zalacznik" : (s.slice(0, 120 - roz.length) + roz).toWellFormed();
}
/** EAUTH, 550, ETIMEDOUT… — never the message of the error. */
export function kodBledu(e: unknown): string {
  // deno-lint-ignore no-explicit-any
  const x = (e ?? {}) as any;
  const k = [x.code, x.responseCode].map((v) => (typeof v === "string" || typeof v === "number" ? String(v) : "")).filter((v) => /^[A-Z][A-Z_]{1,20}$|^[2-5]\d\d$/.test(v));
  return k.join(" ") || "nieznany";
}
function idWiadomosci(w: unknown): string | null {
  const id = typeof w === "string" ? w : (w as { messageId?: unknown } | null)?.messageId;
  return typeof id === "string" && /^<[^<>\s]{1,290}>$/.test(id) ? id : null;
}
async function sha256(b: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------- what is stored
type Zal = { nazwa: string; typ: string; rozmiar: number; sha256: string; sciezka: string | null };
/** The record of a mail (without the copies of its files). */
export async function rekord(m: Mail, wynik: Wynik, czas: string, id: string) {
  const bez = BEZ_TRESCI.has(m.funkcja), sekrety = m.sekrety ?? [];
  const surowy = m.tekst ?? (m.html ? htmlNaTekst(m.html) : "");
  // masked first, cut afterwards: a cut must not leave half of a link behind
  let tresc: string | null = bez ? null : maskuj(surowy.slice(0, MAX_TRESC * 2), sekrety);
  if (tresc !== null && (tresc.length > MAX_TRESC || surowy.length > MAX_TRESC * 2)) tresc = tresc.slice(0, MAX_TRESC).toWellFormed() + "\n[dalsza część treści nie została zapisana]";
  const zalaczniki: Zal[] = [];
  for (const z of bez ? [] : (m.zalaczniki ?? []).slice(0, 50)) {
    zalaczniki.push({ nazwa: bezpiecznaNazwa(maskujNazwe(z.nazwa, sekrety)), typ: /^[a-z0-9.+-]{1,60}\/[a-z0-9.+-]{1,100}$/i.test(z.typ) ? z.typ : "application/octet-stream", rozmiar: z.bytes.length, sha256: await sha256(z.bytes), sciezka: null });
  }
  return {
    id, czas, funkcja: m.funkcja, rodzaj: m.rodzaj, dzial: m.dzial,
    od: linia(m.od, 300), do_adresy: adresy(m.do), dw: adresy(m.dw), udw: adresy(m.udw),
    temat: linia(maskuj(m.temat, sekrety), 300), tresc, bez_tresci: bez ? "bezpieczenstwo" : null, zalaczniki,
    klient: m.klient ? linia(m.klient, 300) : null, klient_nazwa: m.klientNazwa ? linia(m.klientNazwa, 300) : null,
    nip: /^\d{10}$/.test(m.nip ?? "") ? m.nip : null,
    zgloszenia: [...new Set(m.zgloszenia ?? [])].filter((x) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x)).slice(0, 200),
    kto: linia(m.kto, 254).toLowerCase() || "system", wynik: wynik.ok ? "ok" : "blad",
    message_id: wynik.ok ? idWiadomosci(wynik.w) : null, blad: wynik.ok ? null : kodBledu(wynik.w),
  };
}

// ---------------------------------------------------------------- storing
const naglowki = (h: Record<string, string> = {}) => ({ apikey: env("SUPABASE_SERVICE_ROLE_KEY"), Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": "application/json", ...h });
async function zadanie(url: string, init: RequestInit, ms: number): Promise<Response> {
  return await fetch(env("SUPABASE_URL") + url, { ...init, signal: AbortSignal.timeout(ms) });
}
class Kod extends Error {}
/** Copies one attachment into the bucket, or finds the copy made for another mail. */
async function skopiuj(z: Zal, bytes: Uint8Array): Promise<string> {
  const r = await zadanie("/rest/v1/rpc/maile_plik", { method: "POST", headers: naglowki(), body: JSON.stringify({ p_sha: z.sha256, p_rozmiar: z.rozmiar }) }, 10000);
  if (!r.ok) { await r.body?.cancel(); throw new Kod("plik " + r.status); }
  const p = (await r.json())[0] as { sciezka: string; gotowy: boolean } | undefined;
  if (!p || !new RegExp(`^${z.sha256}/[0-9a-f]{8}$`).test(p.sciezka)) throw new Kod("plik sciezka");
  if (p.gotowy) return p.sciezka;
  // the same content under the same path: writing it twice changes nothing
  const u = await zadanie(`/storage/v1/object/${BUCKET}/${p.sciezka}`, { method: "POST", headers: naglowki({ "Content-Type": "application/octet-stream", "x-upsert": "true" }), body: bytes as BodyInit }, 60000);
  await u.body?.cancel();
  if (!u.ok) throw new Kod("magazyn " + u.status);
  const g = await zadanie(`/rest/v1/maile_pliki?sciezka=eq.${encodeURIComponent(p.sciezka)}`, { method: "PATCH", headers: naglowki({ Prefer: "return=minimal" }), body: JSON.stringify({ gotowy: true }) }, 10000);
  await g.body?.cancel(); // when this one fails the next mail simply uploads the file again
  return p.sciezka;
}
export const opoznienie = { ms: 1500 }; // before the one repetition of the insert (tests set it to 0)
async function zapisz(m: Mail, wynik: Wynik, czas: string): Promise<void> {
  const r = await rekord(m, wynik, czas, crypto.randomUUID());
  // the record first, the files after it: whatever happens to the files, the mail is in the registry.
  // The id is ours, so repeating the insert cannot record the mail twice.
  for (let proba = 1; ; proba++) {
    let status = 0;
    try {
      const w = await zadanie("/rest/v1/maile_wyslane?on_conflict=id", { method: "POST", headers: naglowki({ Prefer: "resolution=ignore-duplicates,return=minimal" }), body: JSON.stringify(r) }, 10000);
      await w.body?.cancel();
      if (w.ok) break;
      status = w.status;
    } catch (_e) { /* no answer: worth one more try */ }
    if (proba >= 2 || (status && status < 500)) throw new Kod("zapis " + status);
    await new Promise((ok) => setTimeout(ok, opoznienie.ms));
  }
  if (!r.zalaczniki.length) return;
  let razem = 0, skopiowane = 0;
  for (const [i, z] of r.zalaczniki.entries()) {
    if (z.rozmiar > MAX_PLIK || (razem += z.rozmiar) > MAX_RAZEM) { console.error("maile: załącznik za duży"); continue; }
    try { z.sciezka = await skopiuj(z, m.zalaczniki![i].bytes); skopiowane++; }
    catch (e) { console.error("maile: załącznik", e instanceof Kod ? e.message : "wyjątek"); }
  }
  if (!skopiowane) return;
  const w = await zadanie(`/rest/v1/maile_wyslane?id=eq.${r.id}`, { method: "PATCH", headers: naglowki({ Prefer: "return=minimal" }), body: JSON.stringify({ zalaczniki: r.zalaczniki }) }, 10000);
  await w.body?.cancel();
  if (!w.ok) throw new Kod("zapis plików " + w.status);
}
// Starts the recording and returns at once; nothing can be thrown from here.
function zanotuj(m: Mail, wynik: Wynik, czas: string): void {
  try {
    const p = Promise.resolve().then(() => zapisz(m, wynik, czas)).catch((e) => { try { console.error("maile:", e instanceof Kod ? e.message : "wyjątek"); } catch { /* nothing more to do */ } });
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(p);
  } catch { /* the send is what matters */ }
}

/** Sends (once) and records what happened. The result, or the error, is the sender's own — untouched. */
export async function zRejestrem<T>(mail: Mail, wyslij: () => Promise<T>): Promise<T> {
  const czas = new Date().toISOString();
  let w: T;
  try { w = await wyslij(); }
  catch (e) { zanotuj(mail, { ok: false, w: e }, czas); throw e; }
  zanotuj(mail, { ok: true, w }, czas); // outside the try: a failure here must never look like a failed send
  return w;
}
