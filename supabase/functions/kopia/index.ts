// Independent backup of the portal's file storage.
//
// Layer 1 — a safety copy inside Supabase (private bucket `kopie`, table kopie_pliki):
//   Scheduled (pg_cron, header x-cron-key):
//     POST { action: "zbierz" }     every 15 minutes: every new / changed object of the protected buckets is copied to
//                                   kopie/<bucket>/<wersja>/<path>; a source that disappeared is only marked — its copy stays
//     POST { action: "sprzataj" }   once a day: retention (portal_ustawienia "kopie": { dni_po_usunieciu });
//                                   attachments of e-mails (maile-wyslane): 30 days from when no mail uses the file
//     POST { action: "zdrowie" }    problems for the daily watchdog (texts without any personal data)
//   Portal administrator (JWT, app_metadata.portal_admin):
//     POST { action: "stan" }                         totals per bucket, last run, what waits for the external copy, errors
//     POST { action: "lista", bucket?, fraza?, usuniete? }   kept versions (to find the one to restore)
//     POST { action: "przywroc", id }                 copies a kept version back to its place — never over an existing file;
//                                                     an attachment of an e-mail: only while a mail still uses it
// Layer 2 — the external copy (the office's hosting; header x-kopia-key, secret KOPIA_KEY):
//     POST { action: "czekajace", limit?, po_id? }    records not yet confirmed, each with a link valid for 10 minutes
//     POST { action: "potwierdz", id, sha256, rozmiar }   the external copy holds it (size and checksum must match)
//     POST { action: "usuniete" }                     copies removed by the retention — to be removed outside too
//     POST { action: "potwierdz_usuniecie", ids }
//   The key opens scans of personal documents, so: nothing but pending items can be listed, calls are rate-limited
//   and counted (kopie_limit), links are short-lived, and nothing here ever logs a path, a link or a key.

import { createHash } from "node:crypto";
import {
  BUCKET_KOPII, BUCKET_MAILE, BUCKETY, DNI_MAILE, dniRetencji, doCzyszczenia, type Nowy, poprawnySha, problemy, type Rekord, wLimicie, zaplanuj, type Zrodlo,
} from "./logic.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CRON_KEY = Deno.env.get("CRON_KEY") ?? "";
const KOPIA_KEY = Deno.env.get("KOPIA_KEY") ?? "";

const MAX_PLIKOW = 40, MAX_BAJTOW = 60 * 1024 * 1024, MAX_MS = 40_000;   // one run of "zbierz"
const LINK_S = 600;            // a download link for the external copy lives 10 minutes
const LIMIT_MIN = 240;         // calls per minute with the external copy's key
const STRONA = 1000;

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
const srv = (extra: Record<string, string> = {}) => ({ apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, ...extra });
function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: srv({ "Content-Type": "application/json", ...(init.headers as Record<string, string> ?? {}) }) });
}
async function dbJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await db(path, init);
  if (!r.ok) { await r.body?.cancel(); throw new Error("baza " + r.status); }
  return await r.json() as T;
}
async function dbOk(path: string, init: RequestInit = {}) {
  const r = await db(path, init);
  await r.body?.cancel();
  if (!r.ok) throw new Error("baza " + r.status);
}
function sameKey(a: string, b: string) {
  if (!b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const isCron = (req: Request) => sameKey(req.headers.get("x-cron-key") ?? "", CRON_KEY);
const isKopia = (req: Request) => sameKey(req.headers.get("x-kopia-key") ?? "", KOPIA_KEY);
async function adminEmail(req: Request): Promise<string | null> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
  if (!r.ok) { await r.body?.cancel(); return null; }
  const u = await r.json();
  return u?.app_metadata?.portal_admin === true ? String(u.email ?? "administrator") : null;
}
const idOf = (v: unknown) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const krotko = (e: unknown) => String((e as Error)?.message ?? e).replace(/https?:\S+/g, "(adres)").slice(0, 120);
async function log(akcja: string, ok: boolean, info: unknown, kto: string | null = null) {
  try { await dbOk("kopie_log", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ akcja, ok, kto, info }) }); }
  catch (_e) { console.error("kopie_log: zapis nieudany"); }
}
async function setting(k: string) {
  const r = await dbJson<{ value: unknown }[]>(`portal_ustawienia?key=eq.${k}&select=value`);
  return r[0]?.value ?? null;
}
const inList = (ids: number[]) => `in.(${ids.join(",")})`;
function* porcje<T>(a: T[], n: number) { for (let i = 0; i < a.length; i += n) yield a.slice(i, i + n); }

// ---- storage (service key; the bucket `kopie` has no policies at all)
const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
function st(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/storage/v1/${path}`, { ...init, headers: srv(init.headers as Record<string, string> ?? {}) });
}
// server-side copy; `nadpisz` only for our own bucket (a repeated attempt), never for a restore
async function kopiuj(zBucket: string, zKlucz: string, doBucket: string, doKlucz: string, nadpisz: boolean): Promise<"ok" | "jest" | "brak" | string> {
  const r = await st("object/copy", {
    method: "POST", headers: { "Content-Type": "application/json", ...(nadpisz ? { "x-upsert": "true" } : {}) },
    body: JSON.stringify({ bucketId: zBucket, sourceKey: zKlucz, destinationBucket: doBucket, destinationKey: doKlucz }),
  });
  if (r.ok) { await r.body?.cancel(); return "ok"; }
  // deno-lint-ignore no-explicit-any
  const b: any = await r.json().catch(() => ({}));
  const kod = String(b?.statusCode ?? r.status), opis = String(b?.error ?? "") + " " + String(b?.message ?? "");
  if (kod === "409" || /duplicate|already exists/i.test(opis)) return "jest";
  if (kod === "404" || /not.?found/i.test(opis)) return "brak";
  return "magazyn " + kod;
}
// reads the copy back: proves it is readable, gives its real size and checksum
async function skrot(klucz: string): Promise<{ sha256: string; rozmiar: number }> {
  const r = await st(`object/${BUCKET_KOPII}/${enc(klucz)}`);
  if (!r.ok || !r.body) { await r.body?.cancel(); throw new Error("odczyt kopii " + r.status); }
  const h = createHash("sha256");
  let n = 0;
  for await (const kawalek of r.body) { h.update(kawalek); n += kawalek.length; }
  return { sha256: h.digest("hex"), rozmiar: n };
}
async function usunKopie(klucz: string): Promise<boolean> {
  const r = await st(`object/${BUCKET_KOPII}/${enc(klucz)}`, { method: "DELETE" });
  // deno-lint-ignore no-explicit-any
  const b: any = r.ok ? (await r.body?.cancel(), {}) : await r.json().catch(() => ({}));
  return r.ok || String(b?.statusCode ?? r.status) === "404" || /not.?found/i.test(String(b?.error ?? "") + String(b?.message ?? ""));
}
async function link(klucz: string): Promise<string | null> {
  const r = await st(`object/sign/${BUCKET_KOPII}/${enc(klucz)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: LINK_S }) });
  if (!r.ok) { await r.body?.cancel(); return null; }
  const u = (await r.json())?.signedURL;
  return typeof u === "string" && u.startsWith("/") ? `${SUPABASE_URL}/storage/v1${u}` : null;
}

// ---- zbierz
async function zrodla(): Promise<Zrodlo[]> {
  const out: Zrodlo[] = [];
  let b = "", s = "";
  for (let i = 0; i < 500; i++) {
    const part = await dbJson<Zrodlo[]>("rpc/kopie_lista_zrodel", { method: "POST", body: JSON.stringify({ p_buckets: BUCKETY, p_po_bucket: b, p_po_sciezka: s, p_limit: STRONA }) });
    out.push(...part);
    if (part.length < STRONA) return out;
    b = part[part.length - 1].bucket; s = part[part.length - 1].sciezka;
  }
  throw new Error("lista źródeł: za dużo stron");
}
const POLA = "id,bucket,sciezka,wersja,etag,zrodlo_updated_at,skopiowano_at,proba_at,proby,zrodlo_usuniete_at,kopia_sciezka,rozmiar";
type Wiersz = Rekord & { kopia_sciezka: string; rozmiar: number | null };
async function aktywne(): Promise<Wiersz[]> {
  const out: Wiersz[] = [];
  let po = 0;
  for (let i = 0; i < 500; i++) {
    const part = await dbJson<Wiersz[]>(`kopie_pliki?select=${POLA}&wyczyszczono_at=is.null&zastapiona_at=is.null&id=gt.${po}&order=id.asc&limit=${STRONA}`);
    out.push(...part);
    if (part.length < STRONA) return out;
    po = part[part.length - 1].id;
  }
  throw new Error("rekordy: za dużo stron");
}
// copies one claimed record; the record keeps the error text when it fails and is tried again by a later run
async function skopiuj(id: number, bucket: string, sciezka: string, kopia: string): Promise<boolean> {
  try {
    const w = await kopiuj(bucket, sciezka, BUCKET_KOPII, kopia, true);
    if (w === "brak") throw new Error("źródło zniknęło przed skopiowaniem");
    if (w !== "ok" && w !== "jest") throw new Error(w);
    const s = await skrot(kopia);
    await dbOk(`kopie_pliki?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ skopiowano_at: new Date().toISOString(), rozmiar: s.rozmiar, sha256: s.sha256, blad: null }) });
    return true;
  } catch (e) {
    try { await dbOk(`kopie_pliki?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ blad: krotko(e) }) }); } catch (_e) { /* the next run tries again anyway */ }
    return false;
  }
}
async function zbierz() {
  const t0 = Date.now();
  const [z, r] = await Promise.all([zrodla(), aktywne()]);
  const plan = zaplanuj(z, r, t0);
  for (const ids of porcje(plan.usuniete, 200)) {
    await dbOk(`kopie_pliki?id=${inList(ids)}&zrodlo_usuniete_at=is.null`, { method: "PATCH", body: JSON.stringify({ zrodlo_usuniete_at: new Date(t0).toISOString() }) });
  }
  for (const ids of porcje(plan.wrocily, 200)) {
    await dbOk(`kopie_pliki?id=${inList(ids)}`, { method: "PATCH", body: JSON.stringify({ zrodlo_usuniete_at: null }) });
  }
  type Praca = { rozmiar: number | null; nowy?: Nowy; ponow?: Wiersz };
  const wszystko: Praca[] = [
    ...plan.nowe.map((n) => ({ rozmiar: n.rozmiar, nowy: n })),
    ...(plan.ponow as Wiersz[]).map((p) => ({ rozmiar: p.rozmiar, ponow: p })),
  ];
  // attachments of e-mails go last: many of them at once must not delay the copies of the other buckets
  const maile = (p: Praca) => Number((p.nowy ?? p.ponow)!.bucket === BUCKET_MAILE);
  const teraz = wLimicie(wszystko.sort((a, b) => maile(a) - maile(b)), MAX_PLIKOW, MAX_BAJTOW);
  let skopiowane = 0, bledy = 0, zajete = 0, zrobione = 0;
  for (const p of teraz) {
    if (Date.now() - t0 > MAX_MS) break;
    zrobione++;
    if (p.nowy) {
      const n = p.nowy;
      // the insert is the claim: of two overlapping runs only one gets the row back
      const w = await dbJson<{ id: number }[]>("kopie_pliki?on_conflict=bucket,sciezka,wersja&select=id", {
        method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
        body: JSON.stringify({ bucket: n.bucket, sciezka: n.sciezka, wersja: n.wersja, etag: n.etag, zrodlo_updated_at: n.zrodlo_updated_at, rozmiar: n.rozmiar, kopia_sciezka: n.kopia_sciezka }),
      });
      if (!w.length) { zajete++; continue; }
      if (await skopiuj(w[0].id, n.bucket, n.sciezka, n.kopia_sciezka)) {
        skopiowane++;
        for (const ids of porcje(n.zastepuje, 200)) {
          await dbOk(`kopie_pliki?id=${inList(ids)}&zastapiona_at=is.null`, { method: "PATCH", body: JSON.stringify({ zastapiona_at: new Date().toISOString() }) });
        }
      } else bledy++;
    } else if (p.ponow) {
      const o = p.ponow;
      const w = await dbJson<{ id: number }[]>(`kopie_pliki?id=eq.${o.id}&skopiowano_at=is.null&proby=eq.${o.proby}&select=id`, {
        method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ proba_at: new Date().toISOString(), proby: o.proby + 1 }),
      });
      if (!w.length) { zajete++; continue; }
      if (await skopiuj(o.id, o.bucket, o.sciezka, o.kopia_sciezka)) skopiowane++; else bledy++;
    }
  }
  const info = {
    zrodla: z.length, skopiowane, bledy, zajete, zostalo: wszystko.length - zrobione,
    usuniete_zrodla: plan.usuniete.length, wrocily: plan.wrocily.length, pominiete: plan.pominiete, ms: Date.now() - t0,
  };
  const ok = bledy === 0;
  const stary = (await setting("kopie_stan")) as Record<string, unknown> | null;
  await dbOk("portal_ustawienia", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key: "kopie_stan", value: { zbierz_at: new Date().toISOString(), zbierz_ok_at: ok ? new Date().toISOString() : stary?.zbierz_ok_at ?? null, ostatni: info }, updated_at: new Date().toISOString() }),
  });
  if (skopiowane || bledy || plan.usuniete.length || plan.wrocily.length || plan.pominiete) await log("zbierz", ok, info);
  return { ok, ...info };
}

// ---- sprzataj (retention)
async function sprzataj() {
  const teraz = Date.now();
  const dni = dniRetencji(await setting("kopie"));
  const granica = new Date(teraz - dni * 86400000).toISOString();
  const kand = await dbJson<{ id: number; bucket: string; kopia_sciezka: string; zrodlo_usuniete_at: string | null; zastapiona_at: string | null }[]>(
    `kopie_pliki?select=id,bucket,kopia_sciezka,zrodlo_usuniete_at,zastapiona_at&bucket=neq.${BUCKET_MAILE}&wyczyszczono_at=is.null&or=(zrodlo_usuniete_at.lte.${granica},zastapiona_at.lte.${granica})&order=id.asc&limit=300`);
  // attachments of e-mails: when the database cannot say which are unused, none of them is touched
  let maile: { id: number; kopia_sciezka: string }[] = [], sprawdzone = false;
  try {
    const m = await dbJson<typeof maile>("rpc/kopie_maile_do_usuniecia", { method: "POST", body: JSON.stringify({ p_dni: DNI_MAILE }) });
    if (Array.isArray(m)) { maile = m; sprawdzone = true; }
  } catch (_e) { /* reported below */ }
  if (!sprawdzone) console.error("kopia: nie sprawdzono użycia załączników e-maili");
  const razem = kand.length + maile.length;
  let usuniete = 0, bledy = 0;
  for (const k of [...kand.filter((x) => doCzyszczenia(x, teraz, dni)), ...maile]) {
    if (Date.now() - teraz > MAX_MS) break;
    try {
      if (!(await usunKopie(k.kopia_sciezka))) throw new Error("magazyn");
      await dbOk(`kopie_pliki?id=eq.${k.id}`, { method: "PATCH", body: JSON.stringify({ wyczyszczono_at: new Date().toISOString() }) });
      usuniete++;
    } catch (_e) { bledy++; }
  }
  // the record of a purged copy goes once the external copy has removed its file too (or never had it)
  const tydzien = new Date(teraz - 7 * 86400000).toISOString();
  await dbOk(`kopie_pliki?wyczyszczono_at=lte.${tydzien}&or=(zewn_at.is.null,zewn_usunieto_at.not.is.null)`, { method: "DELETE" });
  await dbOk(`kopie_limit?okno=lte.${new Date(teraz - 60 * 86400000).toISOString()}`, { method: "DELETE" });
  await dbOk(`kopie_log?at=lte.${new Date(teraz - 400 * 86400000).toISOString()}`, { method: "DELETE" });
  const info = { dni, dni_maile: DNI_MAILE, maile_sprawdzone: sprawdzone, usuniete, bledy, zostalo: Math.max(0, razem - usuniete - bledy) };
  const ok = bledy === 0 && sprawdzone;
  if (usuniete || !ok) await log("sprzataj", ok, info);
  return { ok, ...info };
}

async function stan() {
  // deno-lint-ignore no-explicit-any
  const [s, ks, ust] = await Promise.all([dbJson<any>("rpc/kopie_stan", { method: "POST", body: "{}" }), setting("kopie_stan"), setting("kopie")]);
  // deno-lint-ignore no-explicit-any
  const k = (ks ?? {}) as any;
  const p = problemy({ zbierz_ok_at: k.zbierz_ok_at ?? null, czeka_zewn: Number(s.czeka_zewn) || 0, najstarszy_czekajacy_at: s.najstarszy_czekajacy_at ?? null, bledy: Number(s.bledy) || 0 }, Date.now());
  return { ...s, zbierz_at: k.zbierz_at ?? null, zbierz_ok_at: k.zbierz_ok_at ?? null, ostatni: k.ostatni ?? null, dni_po_usunieciu: dniRetencji(ust), problemy: p };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);
  // who is calling is settled before anything else — an unknown caller learns nothing, not even which actions exist
  const cron = isCron(req), zewn = !cron && isKopia(req);
  const hasKey = req.headers.has("x-cron-key") || req.headers.has("x-kopia-key");
  if (hasKey && !cron && !zewn) return json({ error: "Brak dostępu." }, 401, origin);
  // deno-lint-ignore no-explicit-any
  let body: any;
  try {
    if (cron) {
      try { body = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400, origin); }
      if (body?.action === "zbierz") return json(await zbierz(), 200, origin);
      if (body?.action === "sprzataj") return json(await sprzataj(), 200, origin);
      if (body?.action === "zdrowie") { const s = await stan(); return json({ ok: s.problemy.length === 0, problems: s.problemy }, 200, origin); }
      return json({ error: "Nieznana akcja." }, 400, origin);
    }

    if (zewn) {
      if (!(await dbJson<boolean>("rpc/kopie_limit_hit", { method: "POST", body: JSON.stringify({ p_max: LIMIT_MIN }) }))) {
        return json({ error: "Za dużo wywołań — spróbuj za minutę." }, 429, origin);
      }
      try { body = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400, origin); }
      if (body?.action === "czekajace") {
        const limit = Math.min(25, Math.max(1, Number(body.limit) || 20)), po = idOf(body.po_id) ?? 0;
        const r = await db(`kopie_pliki?select=id,bucket,wersja,sciezka,rozmiar,kopia_sciezka&skopiowano_at=not.is.null&zewn_at=is.null&wyczyszczono_at=is.null&id=gt.${po}&order=id.asc&limit=${limit}`, { headers: { Prefer: "count=exact" } });
        if (!r.ok) { await r.body?.cancel(); throw new Error("baza " + r.status); }
        const razem = Number((r.headers.get("Content-Range") ?? "").split("/")[1]) || 0;
        const rows: { id: number; bucket: string; wersja: string; sciezka: string; rozmiar: number; kopia_sciezka: string }[] = await r.json();
        const pliki = [];
        for (const x of rows) {
          const url = await link(x.kopia_sciezka);
          if (url) pliki.push({ id: x.id, bucket: x.bucket, wersja: x.wersja, sciezka: x.sciezka, rozmiar: x.rozmiar, url });
        }
        return json({ pliki, zostalo: Math.max(0, razem - rows.length), ostatni_id: rows.length ? rows[rows.length - 1].id : null }, 200, origin);
      }
      if (body?.action === "potwierdz") {
        const id = idOf(body.id), rozmiar = Number(body.rozmiar);
        if (!id || !poprawnySha(body.sha256) || !Number.isSafeInteger(rozmiar) || rozmiar < 0) return json({ error: "Nieprawidłowe dane." }, 400, origin);
        const rec = (await dbJson<{ id: number; rozmiar: number | null; sha256: string | null; zewn_at: string | null }[]>(
          `kopie_pliki?select=id,rozmiar,sha256,zewn_at&id=eq.${id}&skopiowano_at=not.is.null&wyczyszczono_at=is.null`))[0];
        if (!rec) return json({ error: "Nie ma takiej kopii." }, 404, origin);
        if (Number(rec.rozmiar) !== rozmiar || (rec.sha256 && rec.sha256 !== body.sha256)) {
          await log("potwierdz", false, { id, powod: Number(rec.rozmiar) !== rozmiar ? "rozmiar" : "sha256" });
          return json({ error: "Plik nie zgadza się z kopią (rozmiar lub suma kontrolna)." }, 409, origin);
        }
        if (!rec.zewn_at) await dbOk(`kopie_pliki?id=eq.${id}&zewn_at=is.null`, { method: "PATCH", body: JSON.stringify({ zewn_at: new Date().toISOString(), zewn_sha256: body.sha256 }) });
        return json({ ok: true }, 200, origin);
      }
      if (body?.action === "usuniete") {
        const od = new Date(Date.now() - 120 * 86400000).toISOString();
        const pliki = await dbJson<unknown[]>(`kopie_pliki?select=id,bucket,wersja,sciezka&wyczyszczono_at=gte.${od}&zewn_at=not.is.null&zewn_usunieto_at=is.null&order=id.asc&limit=200`);
        return json({ pliki }, 200, origin);
      }
      if (body?.action === "potwierdz_usuniecie") {
        const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(idOf).filter((x: number | null): x is number => x !== null))].slice(0, 200) as number[];
        if (!ids.length) return json({ error: "Nieprawidłowe dane." }, 400, origin);
        await dbOk(`kopie_pliki?id=${inList(ids)}&wyczyszczono_at=not.is.null&zewn_usunieto_at=is.null`, { method: "PATCH", body: JSON.stringify({ zewn_usunieto_at: new Date().toISOString() }) });
        return json({ ok: true }, 200, origin);
      }
      return json({ error: "Nieznana akcja." }, 400, origin);
    }

    const kto = await adminEmail(req);
    if (!kto) return json({ error: "Brak uprawnień administratora." }, 403, origin);
    try { body = await req.json(); } catch { return json({ error: "Nieprawidłowy JSON." }, 400, origin); }
    if (body?.action === "stan") {
      const dziennik = await dbJson<unknown[]>("kopie_log?select=at,akcja,ok,kto,info&order=id.desc&limit=15");
      return json({ ...(await stan()), dziennik }, 200, origin);
    }
    if (body?.action === "lista") {
      const q = ["select=id,bucket,sciezka,wersja,rozmiar,zrodlo_updated_at,skopiowano_at,zastapiona_at,zrodlo_usuniete_at,zewn_at", "wyczyszczono_at=is.null", "skopiowano_at=not.is.null", "order=id.desc", "limit=200"];
      if (typeof body.bucket === "string" && BUCKETY.includes(body.bucket)) q.push(`bucket=eq.${body.bucket}`);
      if (body.usuniete === true) q.push("zrodlo_usuniete_at=not.is.null");
      const fraza = String(body.fraza ?? "").replace(/[*%(),\\"]/g, " ").trim().slice(0, 80);
      if (fraza) q.push(`sciezka=ilike.${encodeURIComponent("*" + fraza + "*")}`);
      return json({ pliki: await dbJson<unknown[]>(`kopie_pliki?${q.join("&")}`) }, 200, origin);
    }
    if (body?.action === "przywroc") {
      const id = idOf(body.id);
      if (!id) return json({ error: "Brak numeru kopii." }, 400, origin);
      const rec = (await dbJson<{ id: number; bucket: string; sciezka: string; kopia_sciezka: string }[]>(
        `kopie_pliki?select=id,bucket,sciezka,kopia_sciezka&id=eq.${id}&skopiowano_at=not.is.null&wyczyszczono_at=is.null`))[0];
      if (!rec || !BUCKETY.includes(rec.bucket)) return json({ error: "Nie ma takiej kopii (albo została już usunięta po okresie przechowywania)." }, 404, origin);
      // an attachment of an e-mail nothing uses would come back as a file no cleaning ever finds; a "yes" also keeps
      // the cleaning away from this path for an hour (no answer from the database = an error below, nothing restored)
      if (rec.bucket === BUCKET_MAILE && (await dbJson<boolean>("rpc/kopie_maile_przywroc", { method: "POST", body: JSON.stringify({ p_sciezka: rec.sciezka }) })) !== true) {
        await log("przywroc", false, { id, bucket: rec.bucket, wynik: "nieużywany" }, kto);
        return json({ error: "Tego załącznika nie można przywrócić: nie używa go już żadna wiadomość w rejestrze albo plik jest przeznaczony do usunięcia." }, 409, origin);
      }
      // no overwrite flag: the storage itself refuses when a file is there now
      const w = await kopiuj(BUCKET_KOPII, rec.kopia_sciezka, rec.bucket, rec.sciezka, false);
      await log("przywroc", w === "ok", { id, bucket: rec.bucket, wynik: w === "ok" ? "przywrócono" : w === "jest" ? "plik istnieje" : w === "brak" ? "brak kopii" : "błąd" }, kto);
      if (w === "ok") return json({ ok: true, id, bucket: rec.bucket, sciezka: rec.sciezka }, 200, origin);
      if (w === "jest") return json({ error: "W tym miejscu jest już plik — niczego nie nadpisuję." }, 409, origin);
      if (w === "brak") return json({ error: "Nie znaleziono pliku kopii w magazynie." }, 404, origin);
      return json({ error: "Nie udało się przywrócić pliku (" + w + ")." }, 502, origin);
    }
    return json({ error: "Nieznana akcja." }, 400, origin);
  } catch (e) {
    console.error("kopia:", krotko(e));
    if (cron) await log(String(body?.action ?? "cron").slice(0, 20), false, { error: krotko(e) });
    return json({ error: "Wewnętrzny błąd serwera." }, 500, origin);
  }
});
