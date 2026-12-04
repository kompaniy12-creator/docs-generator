// maile — the registry of e-mails sent by the portal (page maile.html). Nothing is sent from here, except the
// administrator’s own samples ("probki", probki.ts): only ever to the caller’s own address from the verified token.
// Deployed with --no-verify-jwt: the function checks the caller itself.
//
// Portal (JWT; section Kadry or Księgowość and the key klienci.maile). Every row is judged here by its `dzial`
// (logic.ts): a person sees only what the same key opens at its source; administrators see everything. A row one
// may not see answers exactly like a row that does not exist.
//   { action: "lista", szukaj?, od?, do?, dzial?, wynik?, nip?, zgloszenie?, strona?, wstrzymane? }   (the last: administrators)
//   { action: "szczegoly", id }            the text (already masked when it was stored) and the list of files
//   { action: "zalacznik", id, nr }        bytes, always a download, checked against the stored SHA-256   } key
//   { action: "eml", id }                  a copy of the message as a file, marked as a copy              } …pobieranie
// Administrators:
//   { action: "usun", id }                 removes one mail (never a row of Poczta: its log guards against double sending);
//                                          409 when it is held
//   { action: "wstrzymaj", id, powod }     the hold "nie usuwać — spór", also for a row of Poczta (id p<number>):
//   { action: "zwolnij", id }              neither the retention nor "usun" touches a held mail (enforced in the database)
//   { action: "dziennik", id? }            who opened, downloaded or deleted what
//   { action: "probki_info" }              the address the samples would go to (the caller’s, from the token) and their list
//   { action: "probki" }                   one sample of every portal mail, fictional data, ONLY to the caller’s own address;
//                                          nothing else in the request is read; once per 10 minutes (maile_probki_zajmij)
// Scheduler (x-cron-key):
//   { action: "sprzataj" }                 retention (the send log of Poczta too) and files nobody uses any more; may be repeated
//
// Opening and downloading is logged BEFORE anything is handed out; without the entry nothing is. Mail of the module
// Poczta appears by its metadata only (poczta_wyslane); its text stays in the mailbox.
//
// A hold and its reason are for administrators only. Everybody else sees a held mail exactly as if it were not held:
// past a period its text, its files or the whole record is closed to them, whatever the hold still keeps.

import { mozna, odmowa, wylaczone } from "../_shared/uprawnienia.ts";
import { bezpiecznaNazwa, BUCKET, MAX_RAZEM } from "../_shared/maile.ts";
import { ADRES, CO_ILE_MIN, nazwyProbek, poczta, wyslijProbki } from "./probki.ts";
import {
  budujEml, type Czesc, DOMYSLNE, DZIALY, DZIAL_ROZSYLKI, dzialyOsoby, filtry, ID_POCZTY, type Ja, maskaAdresu, MAX_MIESIECY, NA_STRONE, type Okresy, okresy, pelneAdresy,
  poOkresie, POWOD_MAX, POWOD_MIN, powodWstrzymania, poZwolnieniu, SCIEZKA, UUID, wolno,
} from "./logic.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CRON_KEY = Deno.env.get("CRON_KEY") ?? "";
const KLUCZ = "klienci.maile", KLUCZ_POBIERANIE = "klienci.maile.pobieranie";
// per person and day; when the counter cannot be read the call is refused
const LIMITY = { lista: 3000, otwarcie: 500, pobranie: 200 };

// deno-lint-ignore no-explicit-any
type Any = any;
const PORTAL_ORIGIN = "https://docgenerator.td-group.pl";
function cors(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin ?? "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
    "Access-Control-Max-Age": "7200", ...(origin === PORTAL_ORIGIN ? { "Timing-Allow-Origin": origin } : {}),
  };
}
function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(origin) } });
}
// a file: a download whatever it contains, never shown as a page
function plik(bytes: Uint8Array, nazwa: string, origin: string | null) {
  const n = bezpiecznaNazwa(nazwa), ascii = n.replace(/[^A-Za-z0-9 ._-]/g, "_");
  return new Response(bytes as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(n).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())}`,
      "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": "no-store", ...cors(origin),
    },
  });
}
const srv = (h: Record<string, string> = {}) => ({ apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", ...h });
class BladBazy extends Error { constructor(readonly status: number, gdzie: string) { super("baza " + status + " " + gdzie); } }
async function baza<T = Any>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: srv(init.headers as Record<string, string>) });
  if (!r.ok) { await r.body?.cancel(); throw new BladBazy(r.status, path.split("?")[0]); }
  const t = await r.text();
  return (t ? JSON.parse(t) : null) as T;
}
const rpc = <T = Any>(fn: string, args: unknown) => baza<T>("rpc/" + fn, { method: "POST", body: JSON.stringify(args) });

function isCron(req: Request) {
  const k = req.headers.get("x-cron-key") ?? "";
  if (!CRON_KEY || k.length !== CRON_KEY.length) return false;
  let diff = 0;
  for (let i = 0; i < k.length; i++) diff |= k.charCodeAt(i) ^ CRON_KEY.charCodeAt(i);
  return diff === 0;
}
async function portalUser(req: Request): Promise<(Ja & { sekcja: boolean }) | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
  if (!r.ok) { await r.body?.cancel(); return null; }
  const u = await r.json(), m = u?.app_metadata ?? {};
  if (m.portal !== true || !u.email) return null;
  const admin = m.portal_admin === true;
  return { email: String(u.email).toLowerCase(), admin, meta: m, sekcja: admin || !Array.isArray(m.portal_sections) || m.portal_sections.includes("kadry") || m.portal_sections.includes("onboarding") };
}
async function limit(rodzaj: keyof typeof LIMITY, email: string): Promise<boolean> {
  return (await rpc<boolean>("klienci_limit", { p_klucz: `maile-${rodzaj}:${email}`, p_max: LIMITY[rodzaj], p_ile: 1 })) === true;
}
// throws when the entry cannot be written — and then nothing is handed out
async function zapiszDostep(ja: Ja, akcja: "otwarcie" | "zalacznik" | "eml", mail: string, szczegoly: string | null = null) {
  await baza("maile_dostep", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ kto: ja.email, akcja, mail, szczegoly }) });
}
async function ustawienia() { return okresy((await baza<Any[]>("portal_ustawienia?key=eq.maile&select=value"))[0]?.value); }

// ---------------------------------------------------------------- files nobody uses: marked, removed, forgotten
// Each step may be repeated: a marked file is never given to a new mail, removing a missing object is not an error.
async function sprzatajPliki(rund: number): Promise<number> {
  let ile = 0;
  for (let i = 0; i < rund; i++) {
    const sciezki = (await rpc<string[]>("maile_pliki_zbedne", { p_limit: 50 })).filter((s) => SCIEZKA.test(s));
    if (!sciezki.length) break;
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, { method: "DELETE", headers: srv(), body: JSON.stringify({ prefixes: sciezki }) });
    await r.body?.cancel();
    if (!r.ok) throw new Error("magazyn " + r.status);
    await baza(`maile_pliki?usuwany_at=not.is.null&sciezka=in.(${sciezki.join(",")})`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
    ile += sciezki.length;
    if (sciezki.length < 50) break;
  }
  return ile;
}

// ---------------------------------------------------------------- one row
type Wiersz = Any & { id: string; dzial: string | null };
/** The holds of these rows. Only ever asked for an administrator. */
async function wstrzymane(ids: string[]): Promise<Record<string, Any>> {
  const w = ids.length ? await baza<Any[]>(`maile_wstrzymane?mail=in.(${ids.join(",")})&select=mail,powod,kto,at`) : [];
  return Object.fromEntries(w.map(({ mail, ...h }) => [mail, h]));
}
/** A row this person may be shown now — also before the nightly cleaning gets to it. */
async function wiersz(ja: Ja, id: unknown): Promise<Wiersz | null> {
  if (typeof id !== "string") return null;
  const w = await zBazy(id);
  if (!w || !wolno(ja, w.dzial)) return null;
  const o = okresyDla(ja, await ustawienia());
  if (ja.admin) w.wstrzymanie = (await wstrzymane([w.id]))[w.id] ?? null;
  if (w.wstrzymanie) return w;
  return poOkresie(w.czas, o?.zapis ?? MAX_MIESIECY) ? null : ja.admin ? w : bezPrzeterminowanych(w, o);
}
/** With wrong settings nothing is deleted, but what a hold keeps must stay closed to others: they get the defaults. */
const okresyDla = (ja: Ja, o: Okresy | null) => o ?? (ja.admin ? null : DOMYSLNE);
function bezPrzeterminowanych(w: Wiersz, o: Okresy | null): Wiersz {
  if (o && poOkresie(w.czas, o.tresc) && typeof w.tresc === "string") w = { ...w, tresc: null, bez_tresci: w.bez_tresci ?? "retencja" };
  if (o && poOkresie(w.czas, o.zalaczniki)) w = { ...w, zalaczniki: (w.zalaczniki ?? []).map(({ sciezka: _s, sha256: _h, ...z }: Any) => z) };
  return w;
}
async function zBazy(id: string): Promise<Wiersz | null> {
  if (UUID.test(id)) return (await baza<Any[]>(`maile_wyslane?id=eq.${id}&select=*`))[0] ?? null;
  if (!ID_POCZTY.test(id)) return null;
  const p = (await baza<Any[]>(`poczta_wyslane?id=eq.${id.slice(1)}&select=id,at,kto,skrzynka,odbiorcy_do,odbiorcy_dw,odbiorcy_udw,temat,message_id,zalaczniki,wynik`))[0];
  return p ? {
    id, czas: p.at, funkcja: "poczta", rodzaj: "poczta", dzial: "poczta." + p.skrzynka, od: null, do_adresy: p.odbiorcy_do, dw: p.odbiorcy_dw, udw: p.odbiorcy_udw,
    temat: p.temat, tresc: null, bez_tresci: "poczta", zalaczniki: [], zalacznikow: p.zalaczniki, klient_nazwa: null, nip: null, zgloszenia: [], kto: p.kto,
    wynik: p.wynik === "wyslano" ? "ok" : p.wynik === "blad" ? "blad" : "niepewny", message_id: p.message_id, blad: null,
  } : null;
}
const zAdresami = (ja: Ja, w: Wiersz) => pelneAdresy(ja, w.dzial) ? w : { ...w, ...Object.fromEntries(["do_adresy", "dw", "udw"].map((k) => [k, (w[k] ?? []).map(maskaAdresu)])) };
// The stored file, or null when there is no copy. A copy that does not match its checksum is never handed out.
async function pobierz(z: Any): Promise<Uint8Array | null> {
  if (!z || typeof z.sciezka !== "string" || !SCIEZKA.test(z.sciezka) || z.sciezka.slice(0, 64) !== z.sha256) return null;
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${z.sciezka}`, { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });
  if (!r.ok) { await r.body?.cancel(); return null; }
  const b = new Uint8Array(await r.arrayBuffer());
  const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
  if (h !== z.sha256) { console.error("maile: suma kontrolna pliku"); return null; }
  return b;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  const blad = (error: string, status = 400) => json({ error }, status, origin);
  const brak = () => blad("Nie znaleziono wiadomości.", 404);
  let body: Any;
  try {
    const raw = await req.text();
    if (raw.length > 5000) return blad("Za duże zapytanie.", 413);
    body = JSON.parse(raw);
  } catch { return blad("Nieprawidłowy JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return blad("Nieprawidłowy JSON.");
  const action = body.action;

  try {
    if (action === "sprzataj") {
      if (!isCron(req)) return blad("Brak dostępu.", 403);
      const o = await ustawienia();
      let zapisy: unknown = null;
      // wrong settings: no record is removed on a guess (the page warns administrators); files nobody uses still go
      if (o) zapisy = await rpc("maile_sprzataj", { p_tresc: o.tresc, p_zapis: o.zapis, p_zalaczniki: o.zalaczniki });
      else console.error("maile: nieprawidłowe okresy w ustawieniach");
      const pliki = await sprzatajPliki(40);
      return o ? json({ ok: true, usunieto: zapisy, pliki }, 200, origin) : json({ error: "Nieprawidłowe okresy w ustawieniach.", pliki }, 500, origin);
    }

    const ja = await portalUser(req);
    if (!ja || !ja.sekcja) return blad("Brak dostępu (portal, sekcja Kadry albo Księgowość).", 403);
    // the per-function switch-off list, after the section check above
    const wyl = { admin: ja.admin, wyl: wylaczone(ja.meta) };
    if (!mozna(wyl, KLUCZ)) return json(odmowa(KLUCZ), 403, origin);
    const pobieranie = mozna(wyl, KLUCZ_POBIERANIE);
    if ((action === "zalacznik" || action === "eml") && !pobieranie) return json(odmowa(KLUCZ_POBIERANIE), 403, origin);
    if ((["usun", "dziennik", "wstrzymaj", "zwolnij", "probki", "probki_info"].includes(action) || (action === "lista" && body.wstrzymane === true)) && !ja.admin) return blad("Tylko administrator.", 403);

    if (action === "lista") {
      const q = filtry(body);
      if (!q.ok) return blad(q.error);
      if (!(await limit("lista", ja.email))) return blad("Dzienny limit przeglądania rejestru został wykorzystany.", 429);
      const dzialy = dzialyOsoby(ja), ust = await ustawienia(), o = okresyDla(ja, ust);
      const rows = !ja.admin && !dzialy.length ? [] : await rpc<Wiersz[]>("maile_lista", {
        ...q.f, p_admin: ja.admin, p_dzialy: ja.admin ? [] : dzialy, p_bez_adresow: pelneAdresy(ja, DZIAL_ROZSYLKI) ? [] : [DZIAL_ROZSYLKI], p_miesiecy: o?.zapis ?? MAX_MIESIECY,
      });
      // the database has filtered already; a row that should not be here is dropped once more
      const moje = rows.slice(0, NA_STRONE).filter((w) => wolno(ja, w.dzial)).map((w) => zAdresami(ja, w));
      const h = ja.admin ? await wstrzymane(moje.map((w) => w.id)) : {};
      return json({
        wiersze: moje.map((w) => ja.admin ? { ...w, wstrzymanie: h[w.id] ? { ...h[w.id], usunie: poZwolnieniu(w, o) } : null }
          : o && w.ma_tresc && poOkresie(w.czas, o.tresc) ? { ...w, ma_tresc: false, bez_tresci: "retencja" } : w), strona: q.strona, dalej: rows.length > NA_STRONE,
        dzialy: dzialy.map((d) => ({ id: d, nazwa: DZIALY[d] })), ja: { admin: ja.admin, pobieranie }, okresy: ust,
      }, 200, origin);
    }
    // samples: the address is the caller’s own, from the token checked by the auth server above; the body is not read
    if (action === "probki_info") {
      return json({ do: ADRES.test(ja.email) ? ja.email : null, probki: nazwyProbek(), co_ile_min: CO_ILE_MIN, poczta: poczta.skonfigurowana() }, 200, origin);
    }
    if (action === "probki") {
      const adres = ja.email;
      if (!ADRES.test(adres)) return blad("Twoje konto nie ma poprawnego adresu e-mail — próbek nie wysłano.", 409);
      if (!poczta.skonfigurowana()) return blad("Poczta portalu nie jest skonfigurowana — próbek nie wysłano.", 503);
      if ((await rpc<boolean>("maile_probki_zajmij", { p_kto: adres })) !== true) return blad(`Próbki można wysyłać raz na ${CO_ILE_MIN} minut — spróbuj później.`, 429);
      const wyniki = await wyslijProbki(adres, adres);
      return json({ ok: wyniki.every((w) => w.ok), do: adres, wyniki }, 200, origin);
    }
    if (action === "dziennik") {
      if (body.id !== undefined && !(typeof body.id === "string" && (UUID.test(body.id) || ID_POCZTY.test(body.id)))) return brak();
      return json({ wpisy: await baza(`maile_dostep?select=at,kto,akcja,mail,szczegoly${body.id ? "&mail=eq." + body.id : ""}&order=at.desc&limit=200`) }, 200, origin);
    }
    if (!["szczegoly", "zalacznik", "eml", "usun", "wstrzymaj", "zwolnij"].includes(action)) return blad("Nieznana akcja.");

    // how often a person asks is counted before the row is looked up, so ids cannot be tried out without end
    if (!(await limit(action === "szczegoly" ? "otwarcie" : "pobranie", ja.email))) return blad("Dzienny limit tej czynności został wykorzystany — spróbuj jutro albo poproś administratora.", 429);
    const w = await wiersz(ja, body.id);
    if (!w) return brak();

    if (action === "szczegoly") {
      await zapiszDostep(ja, "otwarcie", w.id);
      const z = zAdresami(ja, w);
      return json({
        mail: {
          id: w.id, czas: w.czas, rodzaj: w.rodzaj, dzial: w.dzial, od: w.od, do_adresy: z.do_adresy, dw: z.dw, udw: z.udw, temat: w.temat, tresc: w.tresc, bez_tresci: w.bez_tresci,
          zalaczniki: (w.zalaczniki ?? []).map((x: Any, nr: number) => ({ nr, nazwa: bezpiecznaNazwa(x?.nazwa), rozmiar: Number(x?.rozmiar) || 0, kopia: typeof x?.sciezka === "string" })),
          zalacznikow: w.zalacznikow ?? (w.zalaczniki ?? []).length, klient_nazwa: w.klient_nazwa, nip: w.nip, zgloszenia: w.zgloszenia ?? [], kto: w.kto, wynik: w.wynik, message_id: w.message_id, blad: w.blad,
          zalaczniki_po_okresie: (w.zalaczniki ?? []).length > 0 && w.zalaczniki.every((x: Any) => !("sha256" in x)), // (removed by the retention, not missing)
          ...(ja.admin ? { wstrzymanie: w.wstrzymanie } : {}),
        },
        ja: { admin: ja.admin, pobieranie },
      }, 200, origin);
    }
    if (action === "wstrzymaj") {
      const powod = powodWstrzymania(body.powod);
      if (!powod) return blad(`Podaj powód (od ${POWOD_MIN} do ${POWOD_MAX} znaków).`);
      const r = await rpc<string>("maile_wstrzymaj", { p_mail: w.id, p_powod: powod, p_kto: ja.email });
      return r === "ok" ? json({ ok: true }, 200, origin) : r === "jest" ? blad("Ta wiadomość jest już oznaczona „nie usuwać”.", 409) : brak();
    }
    if (action === "zwolnij") {
      return (await rpc<boolean>("maile_zwolnij", { p_mail: w.id, p_kto: ja.email })) === true ? json({ ok: true }, 200, origin) : blad("Ta wiadomość nie jest oznaczona „nie usuwać”.", 409);
    }
    // a row of Poczta has no text or files here, and its log entry is not this module's to delete
    if (w.funkcja === "poczta") return blad("Treść tej wiadomości jest w folderze „Wysłane” skrzynki (moduł Poczta).");
    if (action === "usun") {
      try {
        if (!(await rpc<boolean>("maile_usun", { p_id: w.id, p_kto: ja.email }))) return brak();
      } catch (e) {
        // the database decides (PT409): the hold may have been set a moment ago
        if (e instanceof BladBazy && e.status === 409) return blad("Ta wiadomość jest oznaczona „nie usuwać — spór”. Aby ją usunąć, najpierw zdejmij to oznaczenie (menu „⋯”).", 409);
        throw e;
      }
      // its files go now when nothing else uses them (one just sent: with the next cleaning)
      await sprzatajPliki(1).catch(() => console.error("maile: sprzątanie plików po usunięciu"));
      return json({ ok: true }, 200, origin);
    }
    if (action === "zalacznik") {
      const z = Number.isSafeInteger(body.nr) && body.nr >= 0 ? (w.zalaczniki ?? [])[body.nr] : null;
      if (!z) return brak();
      if (typeof z.sciezka !== "string") return blad("Rejestr nie ma kopii tego pliku.", 404);
      await zapiszDostep(ja, "zalacznik", w.id, "plik nr " + (body.nr + 1));
      const b = await pobierz(z);
      return b ? plik(b, z.nazwa, origin) : blad("Nie udało się odczytać kopii pliku.", 502);
    }
    // eml
    if (typeof w.tresc !== "string") return blad("Treść tej wiadomości nie jest przechowywana.", 404);
    await zapiszDostep(ja, "eml", w.id);
    const pliki: Czesc[] = [];
    let razem = 0;
    for (const z of w.zalaczniki ?? []) {
      razem += Number(z?.rozmiar) || 0;
      pliki.push({ nazwa: z?.nazwa, typ: String(z?.typ ?? ""), rozmiar: Number(z?.rozmiar) || 0, bytes: razem <= MAX_RAZEM ? await pobierz(z) : null });
    }
    return plik(budujEml(zAdresami(ja, w), pliki), `kopia-${String(w.czas).slice(0, 10)}-${w.id.slice(0, 8)}.eml`, origin);
  } catch (e) {
    console.error("maile", e instanceof Error ? e.message.replace(/[^\w .,:/-]/g, "").slice(0, 80) : "błąd");
    return blad("Wewnętrzny błąd serwera.", 500);
  }
});
