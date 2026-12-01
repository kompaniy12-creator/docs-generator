// An employer read from a scan that is not one of the office's clients is added to the clients base
// (owner's decision of 2026-11-27, setting akta_skany.klienci_auto, default on).
//   - only from a NIP read from the document itself, with a valid checksum, and a reading the model was sure of;
//     the uploader's hint never supplies a NIP; without a NIP, a name or a KRS number is used only when it
//     points to exactly one NIP (our own tables first, then the register)
//   - the firm's data come from the register (KRS through rejestr.io, else the sole traders' chain CEIDG -> GUS -> MF)
//   - the client is saved through the same RPC as "Dodaj klienta" in Baza klientów (klienci_zapisz: history, ids)
//     and is marked "do ustalenia" (table klienci_ze_skanow) until an administrator sets who looks after it
//   - one claim per NIP (primary key of klienci_ze_skanow), so two scans read side by side cannot add it twice;
//     a NIP the register does not know is remembered and not asked again
// The rules are here; every request goes through `Zaleznosci`, so the tests run without any network.
// Used by the scans (skany) and by the comparison with wFirma (wfirma-zgodnosc, zrodlo_nip "wfirma", own history label).
import { digits, norm } from "../akta/odczyt.ts";
import { firmaConfigured, getFirma } from "../_shared/firma.ts";
import { BladJdg, doZapisu, pobierzJdg } from "../_shared/jdg.ts";
import { bezDanychOsobowych, FORMY_LISTA, POLA_KLIENTA, MF_DZIENNIE_POJEDYNCZE, MF_KLUCZ, odcisk, walidujKlienta, type Wyciag, wyciagJdg, wyciagKrs, zmianyKlienta } from "../klienci-baza/logic.ts";
import { nipOk, rdzenNazwy } from "./logic.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
export const BIURO_NIP = "7831916366"; // the office itself is never added as its own client

/** The NIP an employer may be added under, read from the document — or null. */
export function nipZDokumentu(a: Any): string | null {
  const nip = digits(a?.pracodawca?.nip);
  if (!nipOk(nip) || nip === BIURO_NIP) return null;
  if (a?.pewnosc === "niska" || a?.czytelny === "nie") return null;
  return nip;
}
/** One NIP for a firm name out of rows {nip, nazwa} from our own tables — only when exactly one firm has that name. */
export function nipZNazwy(nazwa: unknown, wiersze: { nip: unknown; nazwa: unknown }[]): string | null {
  const r = rdzenNazwy(nazwa);
  if (r.length < 4) return null;
  const nipy = new Set(wiersze.filter((w) => rdzenNazwy(w.nazwa) === r).map((w) => digits(w.nip)).filter((n) => nipOk(n) && n !== BIURO_NIP));
  return nipy.size === 1 ? [...nipy][0] : null;
}
/** A client kept without a NIP (id "nazwa:…") that is this very firm: the same name (the order of words aside)
 *  and the same postal code. Without it the firm would be added a second time, next to its own entry.
 *  "niepewny": the name is there but the address does not confirm it, or more than one entry has it. */
export function bezNipPasujacy(dane: { nazwa?: string; adres?: string }, wiersze: { id: string; dane: Any }[]): { stan: "brak" | "niepewny" } | { stan: "jest"; id: string; dane: Any } {
  const rdzen = (s: unknown) => rdzenNazwy(s).split(" ").sort().join(" ");
  const kod = (s: unknown) => /\b\d{2}-\d{3}\b/.exec(String(s ?? ""))?.[0] ?? "";
  const r = rdzen(dane.nazwa);
  if (r.length < 3) return { stan: "brak" };
  const m = wiersze.filter((w) => String(w.id).startsWith("nazwa:") && rdzen(w.dane?.nazwa) === r);
  if (!m.length) return { stan: "brak" };
  return m.length === 1 && kod(dane.adres) && kod(dane.adres) === kod(m[0].dane?.adres) ? { stan: "jest", ...m[0] } : { stan: "niepewny" };
}
/** The register's legal form (or, from MF which has none, the firm's name) -> the list of Baza klientów. */
export function formaNaListe(forma: unknown, rejestr: string): string {
  const f = norm(forma);
  const mapa: [RegExp, string][] = [
    [/komandytowo akcyjna/, "spółka komandytowo-akcyjna"], [/prosta spolka akcyjna/, "prosta spółka akcyjna"], [/komandytowa|\bsp k\b/, "spółka komandytowa"],
    [/ograniczona odpowiedzialnoscia|z o o/, "spółka z o.o."], [/spolka akcyjna/, "spółka akcyjna"], [/jawna|\bsp j\b/, "spółka jawna"], [/partnerska/, "spółka partnerska"],
    [/cywilna|\bs c\b/, "spółka cywilna"], [/fundacja/, "fundacja"], [/stowarzyszenie/, "stowarzyszenie"], [/spoldzielnia/, "spółdzielnia"],
  ];
  const m = mapa.find(([re]) => re.test(f));
  if (m) return m[1];
  // outside KRS and not a partnership or an organisation: a sole trader
  if (rejestr !== "krs") return "JDG";
  return f ? "inna" : "";
}
/** The client's row as Baza klientów keeps it: full address in `adres`, the town in `miasto`. */
export function daneKlienta(w: Wyciag, nip: string, rejestr: string, f: Any = null): Record<string, string> {
  const adres = String(w.adres ?? "").trim();
  const miasto = String(f?.adres?.miejscowosc || f?.miasto || (/\d{2}-\d{3}\s+([^,]+)\s*$/.exec(adres)?.[1] ?? "")).trim();
  const ladnie = (s: string) => s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase()) : s;
  return { nazwa: String(w.nazwa ?? "").trim(), nip, forma: ((x) => FORMY_LISTA.includes(x) ? x : "")(formaNaListe(w.forma || (rejestr === "mf" ? w.nazwa : ""), rejestr)), adres, miasto: ladnie(miasto) };
}

export type ZRejestru = { stan: "ok"; rejestr: "krs" | "ceidg" | "gus" | "mf"; wyciag: Wyciag; dane: Any; surowe?: Any } | { stan: "brak"; powod: string } | { stan: "blad"; blad: string };
/** The register for one NIP, as both callers ask it: KRS first (rejestr.io, the portal's cache before a paid request),
 *  then the sole traders' chain CEIDG -> GUS -> MF. Every request is counted against the day's cap of register
 *  requests (key "rejestr", shared with Baza klientów); `limit` is the caller's counter. */
export function rejestr(limit: (klucz: string, max: number) => Promise<boolean>, maxDzien = 300): (nip: string) => Promise<ZRejestru> {
  return async (nip) => {
    if (firmaConfigured()) {
      if (!(await limit("rejestr", maxDzien))) return { stan: "blad", blad: "dzienny limit zapytań do rejestrów" };
      const f = await getFirma(nip, false);
      if (f.found !== false) return { stan: "ok", rejestr: "krs", wyciag: wyciagKrs(f), dane: f };
    }
    if (!(await limit("rejestr", maxDzien))) return { stan: "blad", blad: "dzienny limit zapytań do rejestrów" };
    try {
      const j = await pobierzJdg(nip, { mfWolno: () => limit(MF_KLUCZ, MF_DZIENNIE_POJEDYNCZE) });
      if (!j.znaleziono) return { stan: "brak", powod: j.powod ?? "brak w rejestrach" };
      return { stan: "ok", rejestr: j.zrodlo, wyciag: wyciagJdg(j), dane: { ...doZapisu(j), proby: j.proby } };
    } catch (e) {
      if (e instanceof BladJdg) return { stan: "blad", blad: e.message };
      throw e;
    }
  };
}
export type Zaleznosci = {
  db: (path: string, init?: RequestInit) => Promise<Response>;
  limit: (klucz: string, max: number, ile?: number) => Promise<boolean>;
  rejestr: (nip: string) => Promise<ZRejestru>;     // the register for one NIP (counted against the register cap inside)
  teraz?: () => Date;
};
export type Wynik =
  | { stan: "utworzony"; nip: string; nazwa: string; rejestr: string }
  | { stan: "istnieje"; nip: string; nazwa: string }
  | { stan: "nie_znaleziono" | "limit" | "w_toku" | "blad" | "wylaczone"; nip: string; powod: string };

const dzien = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(d);

/** Adds the employer under `nip` to the clients base, once. `dry`: only says what would be added. */
export async function zalozKlienta(nip: string, ctx: { skan_id?: string | null; link_id?: string | null; zrodlo_nip: "dokument" | "nazwa" | "krs" | "wfirma"; maxDzien: number; dry?: boolean; kto?: string }, z: Zaleznosci): Promise<Wynik & { dane?: Record<string, string> }> {
  const teraz = (z.teraz ?? (() => new Date()))();
  if (!nipOk(nip)) return { stan: "blad", nip, powod: "Nieprawidłowy NIP pracodawcy." };
  const jest = async () => (await (await z.db(`klienci_baza?id=eq.${nip}&select=id,nazwa`)).json().catch(() => []))[0];
  const k0 = ctx.dry ? null : await jest();
  // already in the base — the office's own firm too (internal entity): its staff's scans are filed to it like any firm's
  if (k0) return { stan: "istnieje", nip, nazwa: k0.nazwa };
  // the office's own NIP is never ADDED as a client (only checked in a dry run of the registers)
  if (nip === BIURO_NIP && !ctx.dry) return { stan: "blad", nip, powod: "NIP biura — biuro nie jest dodawane jako klient (dodaj je w Bazie klientów jako podmiot wewnętrzny)." };
  const prev = (await (await z.db(`klienci_ze_skanow?nip=eq.${nip}&select=stan,updated_at,powod`)).json().catch(() => []))[0];
  // a NIP the register did not know is not asked again for 30 days
  if (!ctx.dry && prev?.stan === "nie_znaleziono" && teraz.getTime() - Date.parse(prev.updated_at) < 30 * 86400000) return { stan: "nie_znaleziono", nip, powod: prev.powod ?? "Pracodawca spoza bazy — nie znaleziono w rejestrze." };
  if (!ctx.dry && prev?.stan === "w_toku" && teraz.getTime() - Date.parse(prev.updated_at) < 10 * 60000) return { stan: "w_toku", nip, powod: "Ten pracodawca jest właśnie dodawany do bazy klientów." };
  if (!ctx.dry) {
    // the claim: one row per NIP; a stale claim (a run that died) or an earlier refusal may be taken over
    if (prev) await (await z.db(`klienci_ze_skanow?nip=eq.${nip}&stan=in.(w_toku,odmowa,nie_znaleziono)`, { method: "DELETE" })).body?.cancel();
    const c = await z.db("klienci_ze_skanow?on_conflict=nip", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify({ nip, stan: "w_toku", skan_id: ctx.skan_id ?? null, link_id: ctx.link_id ?? null, zrodlo_nip: ctx.zrodlo_nip, updated_at: teraz.toISOString() }) });
    const wziete = c.ok ? await c.json().catch(() => []) : [];
    if (!wziete.length) return { stan: "w_toku", nip, powod: "Ten pracodawca jest właśnie dodawany do bazy klientów." };
    if (!(await z.limit("skany-klienci", ctx.maxDzien))) {
      await zamknij(z, nip, { stan: "odmowa", powod: "dzienny limit" }, teraz);
      return { stan: "limit", nip, powod: `Pracodawcy nie ma w bazie klientów — dzienny limit automatycznego dodawania (${ctx.maxDzien}) jest wyczerpany. Dodaj klienta ręcznie w Bazie klientów albo poczekaj do jutra.` };
    }
  }
  let r: ZRejestru;
  try { r = await z.rejestr(nip); } catch (e) { r = { stan: "blad", blad: String((e as Error)?.message ?? e).slice(0, 160) }; }
  if (r.stan === "brak") {
    const powod = "Pracodawca spoza bazy — nie znaleziono w rejestrze (NIP " + nip + ").";
    if (!ctx.dry) await zamknij(z, nip, { stan: "nie_znaleziono", powod }, teraz);
    return { stan: "nie_znaleziono", nip, powod };
  }
  if (r.stan === "blad") {
    // nothing is known: the claim is released, the next scan with this NIP asks again
    if (!ctx.dry) await (await z.db(`klienci_ze_skanow?nip=eq.${nip}&stan=eq.w_toku`, { method: "DELETE" })).body?.cancel();
    return { stan: "blad", nip, powod: "Pracodawcy nie ma w bazie klientów, a rejestr nie odpowiada — spróbuj później albo dodaj klienta ręcznie." };
  }
  const { dane, bledy } = walidujKlienta(daneKlienta(r.wyciag, nip, r.rejestr, r.dane));
  if (bledy.length || dane.nip !== nip) {
    if (!ctx.dry) await zamknij(z, nip, { stan: "odmowa", powod: ("dane z rejestru: " + bledy.join(" ")).slice(0, 300) }, teraz);
    return { stan: "blad", nip, powod: "Dane pracodawcy z rejestru są niepełne — dodaj klienta ręcznie w Bazie klientów." };
  }
  // the same firm already kept without a NIP: its entry gets the NIP, no second one is made
  let wpis: ReturnType<typeof bezNipPasujacy>;
  try {
    const q = await z.db("portal_klienci?id=like.nazwa%3A*&select=id,dane&limit=1000");
    if (!q.ok) throw new Error(String(q.status));
    wpis = bezNipPasujacy(dane, await q.json());
  } catch {
    if (!ctx.dry) await (await z.db(`klienci_ze_skanow?nip=eq.${nip}&stan=eq.w_toku`, { method: "DELETE" })).body?.cancel();
    return { stan: "blad", nip, powod: "Nie udało się sprawdzić bazy klientów — spróbuj później albo dodaj klienta ręcznie." };
  }
  let zapis = dane, stare: Any = {};
  if (wpis.stan === "jest") {
    stare = wpis.dane;
    // what the office wrote stays; the register only fills in what is empty
    const w = walidujKlienta(Object.fromEntries(POLA_KLIENTA.map(([p]) => [p, p === "nip" ? nip : stare?.[p] || (dane as Record<string, string>)[p] || ""])));
    if (w.bledy.length) wpis = { stan: "niepewny" }; else zapis = w.dane;
  }
  if (wpis.stan === "niepewny") {
    const powod = `W bazie klientów jest już „${dane.nazwa}” bez NIP — sprawdź, czy to ta sama firma, i wpisz jej NIP ${nip}.`;
    if (!ctx.dry) await zamknij(z, nip, { stan: "odmowa", powod: powod.slice(0, 300) }, teraz);
    return { stan: "blad", nip, powod };
  }
  if (ctx.dry) return wpis.stan === "jest" ? { stan: "istnieje", nip, nazwa: zapis.nazwa, dane: zapis } : { stan: "utworzony", nip, nazwa: dane.nazwa, rejestr: r.rejestr, dane };
  // who added it, in the client's history (Baza klientów); the scans' label unless the caller names itself
  const kto = (ctx.kto ? `${ctx.kto} (${dzien(teraz)})` : "system: skany (dodany automatycznie ze skanów " + dzien(teraz) + ")").slice(0, 200);
  const s = await z.db("rpc/klienci_zapisz", { method: "POST", body: JSON.stringify({ p_id: wpis.stan === "jest" ? wpis.id : null, p_nowe_id: nip, p_dane: zapis, p_kto: kto, p_zmiany: zmianyKlienta(stare, zapis) }) });
  if (!s.ok) {
    const t = await s.text().catch(() => "");
    if (t.includes("klient_istnieje") || t.includes("duplicate")) { await zamknij(z, nip, { stan: "utworzony", nazwa: dane.nazwa, powod: "klient już był w bazie" }, teraz); return { stan: "istnieje", nip, nazwa: dane.nazwa }; }
    await (await z.db(`klienci_ze_skanow?nip=eq.${nip}&stan=eq.w_toku`, { method: "DELETE" })).body?.cancel();
    return { stan: "blad", nip, powod: "Nie udało się dodać klienta — dodaj go ręcznie w Bazie klientów." };
  }
  await s.body?.cancel();
  // the register snapshot, as Baza klientów keeps it after "Pobierz z rejestru" (no birth dates / PESEL)
  const kolumny = { ...r.wyciag, nip, zrodlo: r.rejestr, odcisk: odcisk(r.wyciag), dane: bezDanychOsobowych(r.dane), surowe: bezDanychOsobowych(r.surowe ?? null), sprawdzono_at: teraz.toISOString(), klient: nip, fetched_at: teraz.toISOString(), zmiany: [] };
  const rej = await z.db("klienci_rejestr", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(kolumny) });
  if (!rej.ok) console.error("klient ze skanu: rejestr", rej.status);
  await rej.body?.cancel();
  await (await z.db(`klienci_baza?id=eq.${nip}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ rejestr_at: teraz.toISOString(), rejestr_blad: null }) })).body?.cancel();
  if (wpis.stan === "jest") {
    // nothing is "do ustalenia" here: the entry was the office's own
    await zamknij(z, nip, { stan: "utworzony", rejestr: r.rejestr, nazwa: zapis.nazwa, powod: "uzupełniono NIP klienta, który był w bazie bez NIP", uzupelniono_at: teraz.toISOString(), uzupelnil: "system" }, teraz);
    return { stan: "istnieje", nip, nazwa: zapis.nazwa };
  }
  await zamknij(z, nip, { stan: "utworzony", rejestr: r.rejestr, nazwa: dane.nazwa }, teraz);
  return { stan: "utworzony", nip, nazwa: dane.nazwa, rejestr: r.rejestr };
}
async function zamknij(z: Zaleznosci, nip: string, pola: Any, teraz: Date) {
  await (await z.db(`klienci_ze_skanow?nip=eq.${nip}`, { method: "PATCH", body: JSON.stringify({ ...pola, updated_at: teraz.toISOString() }) })).body?.cancel();
}
