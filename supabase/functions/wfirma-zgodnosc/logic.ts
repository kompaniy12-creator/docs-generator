// Zgodność z wFirma — the rules, free of any I/O (tests: logic_test.ts).
// wFirma's public API has no employees module, so the list of each client firm's staff is read from the office's
// wFirma account in a browser and handed over as JSON (format below, checked by `waliduj`). The list is compared
// with the portal's Rejestr (zatrudnienie_zgloszenia) and the owner's decisions of 2026-11-27 are applied:
//   a) active in wFirma, no card in the Rejestr     -> a card is created (status zatrudniony, payload._import wfirma);
//      board members (O) are not employees: reported only
//   b) active in the Rejestr, not active in wFirma  -> never archived automatically: a task for the firm's HR person
//   c) the same person under another firm            -> a task
//   d) another contract end date                     -> a task (nothing overwritten)
// Archived cards are never touched (only reported). Names match ignoring accents, case, order and hyphens.
//
// The JSON (one complete staff list per listed firm — a firm missing from `firmy` is not compared at all):
// { "pobrano_at": "2026-11-27T21:00:00Z",
//   "firmy": [ { "nip": "5260001246", "nazwa": "Firma" | null, "wfirma_id": "123" | 123 | null,
//                "pracownicy": [ { "nazwisko_imie": "Nazwisko Imię", "umowa": "P" | "Z" | "D" | "O" | "?",
//                                  "od": "YYYY-MM-DD" | null, "do": "YYYY-MM-DD" | null } ] } ] }
// umowa: P umowa o pracę · Z umowa zlecenie · D umowa o dzieło · O organ zarządzający (powołanie) · ? nieznana

// deno-lint-ignore no-explicit-any
type Any = any;

export const UMOWY = ["P", "Z", "D", "O", "?"] as const;
export type Umowa = typeof UMOWY[number];
export type PracownikWf = { nazwisko_imie: string; umowa: Umowa; od: string | null; do: string | null };
export type FirmaWf = { nip: string; nazwa: string | null; wfirma_id: string | null; pracownicy: PracownikWf[] };
export type Dane = { pobrano_at: string; firmy: FirmaWf[] };

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
export const dataOk = (v: unknown): v is string => { const t = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(v + "T00:00:00Z") : NaN; return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === v && (v as string) >= "1950-01-01" && (v as string) <= "2100-12-31"; };
export function nipOk(v: unknown): boolean {
  const d = digits(v);
  if (d.length !== 10 || /^(\d)\1{9}$/.test(d)) return false;
  const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  return w.reduce((s, x, i) => s + x * Number(d[i]), 0) % 11 === Number(d[9]);
}
/** A name as a key: no accents, lower case, words in any order ("Kowalski Jan" = "JAN KOWALSKI"). */
export const klucz = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/gi, "l").toLowerCase().split(/[\s-]+/).filter(Boolean).sort().join(" ");
const NAZWISKO = /^[\p{L}][\p{L}\p{M}' .-]{0,118}[\p{L}.]$/u;

/** The JSON handed over -> the data the comparison may trust. Any error refuses the whole file (a half-read list
 *  would raise false "not in wFirma" tasks). */
export function waliduj(j: Any, teraz = Date.now()): { ok: true; dane: Dane; ostrzezenia: string[] } | { ok: false; bledy: string[] } {
  const bledy: string[] = [], ostrzezenia: string[] = [];
  if (!j || typeof j !== "object" || Array.isArray(j)) return { ok: false, bledy: ["Plik nie jest obiektem JSON."] };
  const pob = Date.parse(String(j.pobrano_at ?? ""));
  if (!/^\d{4}-\d{2}-\d{2}T/.test(String(j.pobrano_at ?? "")) || isNaN(pob)) bledy.push("pobrano_at: brak albo zły format daty i godziny (ISO, np. 2026-11-27T21:00:00Z).");
  else if (pob > teraz + 3600000) bledy.push("pobrano_at: data z przyszłości.");
  else if (teraz - pob > 14 * 86400000) bledy.push("pobrano_at: dane starsze niż 14 dni — pobierz je ponownie.");
  if (!Array.isArray(j.firmy) || !j.firmy.length) bledy.push("firmy: brak listy firm.");
  else if (j.firmy.length > 500) bledy.push("firmy: więcej niż 500 firm.");
  const firmy: FirmaWf[] = [], nipy = new Set<string>();
  (Array.isArray(j.firmy) ? j.firmy.slice(0, 500) : []).forEach((f: Any, i: number) => {
    const g = `firmy[${i}]`, nip = digits(f?.nip);
    if (!nipOk(nip)) { bledy.push(`${g}.nip: nieprawidłowy NIP.`); return; }
    if (nipy.has(nip)) { bledy.push(`${g}.nip: firma ${nip} występuje dwa razy.`); return; }
    nipy.add(nip);
    if (f.nazwa != null && (typeof f.nazwa !== "string" || f.nazwa.length > 200)) bledy.push(`${g}.nazwa: tekst do 200 znaków albo null.`);
    if (f.wfirma_id != null && !/^\d{1,12}$/.test(String(f.wfirma_id))) bledy.push(`${g}.wfirma_id: liczba albo null.`);
    if (!Array.isArray(f.pracownicy)) { bledy.push(`${g}.pracownicy: brak listy (pusta lista to []).`); return; }
    if (f.pracownicy.length > 2000) { bledy.push(`${g}.pracownicy: więcej niż 2000 pozycji.`); return; }
    const pr: PracownikWf[] = [];
    f.pracownicy.forEach((p: Any, k: number) => {
      const h = `${g}.pracownicy[${k}]`, n = String(p?.nazwisko_imie ?? "").replace(/\s+/g, " ").trim();
      if (!NAZWISKO.test(n) || n.split(" ").length < 2) { bledy.push(`${h}.nazwisko_imie: „Nazwisko Imię” (co najmniej dwa słowa, tylko litery).`); return; }
      if (!(UMOWY as readonly string[]).includes(p?.umowa)) { bledy.push(`${h}.umowa: jedna z P, Z, D, O, ?.`); return; }
      const od = p.od == null || p.od === "" ? null : p.od, d = p.do == null || p.do === "" ? null : p.do;
      if (od !== null && !dataOk(od)) { bledy.push(`${h}.od: data RRRR-MM-DD albo null.`); return; }
      if (d !== null && !dataOk(d)) { bledy.push(`${h}.do: data RRRR-MM-DD albo null.`); return; }
      if (od && d && d < od) { bledy.push(`${h}: koniec umowy przed jej początkiem.`); return; }
      pr.push({ nazwisko_imie: n, umowa: p.umowa, od, do: d });
    });
    if (!pr.length) ostrzezenia.push(`Firma ${nip}: pusta lista pracowników w wFirma.`);
    firmy.push({ nip, nazwa: typeof f.nazwa === "string" && f.nazwa.trim() ? f.nazwa.trim() : null, wfirma_id: f.wfirma_id == null ? null : String(f.wfirma_id), pracownicy: pr });
  });
  if (bledy.length) return { ok: false, bledy: bledy.slice(0, 50) };
  return { ok: true, dane: { pobrano_at: new Date(pob).toISOString(), firmy }, ostrzezenia };
}

// ---------------------------------------------------------------- the comparison
/** A card of the Rejestr as the comparison needs it (payload fields flattened). */
export type Karta = { id: string; worker_name: string | null; status: string; z_nip: string | null; z_nazwa?: string | null; p_imiona?: string | null; p_nazwisko?: string | null; u_od?: string | null; u_do?: string | null; u_bezterminowo?: unknown; u_typ?: string | null };
export type OsobaWf = { nip: string; osoba: string; klucz: string; aktywny: boolean; umowa: Umowa; od: string | null; do: string | null; umow: number };
/** One person of one firm in wFirma (several contracts in a row are one person): active when any contract has no end
 *  or ends today or later; the contract that counts is the active one that started last. */
export function osobyWf(f: FirmaWf, dzis: string): OsobaWf[] {
  const m = new Map<string, PracownikWf[]>();
  for (const p of f.pracownicy) { const k = klucz(p.nazwisko_imie); (m.get(k) ?? m.set(k, []).get(k)!).push(p); }
  return [...m.entries()].map(([k, l]) => {
    const akt = l.filter((p) => !p.do || p.do >= dzis);
    const pula = akt.length ? akt : l;
    const ost = [...pula].sort((a, b) => String(a.od ?? "").localeCompare(String(b.od ?? "")))[pula.length - 1];
    const doMax = akt.length ? (akt.some((p) => !p.do) ? null : akt.map((p) => p.do!).sort().pop()!) : l.map((p) => p.do!).sort().pop() ?? null;
    return { nip: f.nip, osoba: ost.nazwisko_imie, klucz: k, aktywny: akt.length > 0, umowa: ost.umowa, od: ost.od, do: doMax, umow: l.length };
  });
}
const kartaKlucz = (k: Karta) => klucz(k.worker_name || `${k.p_imiona ?? ""} ${k.p_nazwisko ?? ""}`);

export type Rodzaj = "brak_w_portalu" | "brak_w_wfirma" | "koniec_w_wfirma" | "inna_firma" | "inna_data" | "archiwum_aktywny" | "organ" | "umowa_nieznana" | "firma_pusta";
/** wFirma knows neither the contract nor any date: too little to make a card or a task (owner's decision) — reported. */
const bezDanych = (o: OsobaWf) => o.umowa === "?" && !o.od && !o.do;
export type Roznica = { rodzaj: Rodzaj; nip: string; osoba: string; klucz: string; worker_id: string | null; nip_portal?: string | null; wf?: { umowa: Umowa; od: string | null; do: string | null } | null; portal?: { status: string; u_od: string | null; u_do: string | null; bezterminowo: boolean } | null };
const zPortalu = (k: Karta) => ({ status: k.status, u_od: k.u_od ?? null, u_do: k.u_do ?? null, bezterminowo: k.u_bezterminowo === true || k.u_bezterminowo === "true" });

/** wFirma against the Rejestr, firm by firm (only the firms in the file). */
export function porownaj(dane: Dane, karty: Karta[], dzis: string): Roznica[] {
  const out: Roznica[] = [];
  const aktywne = karty.filter((k) => k.status !== "archiwum");
  const poKluczu = new Map<string, Karta[]>();
  for (const k of aktywne) { const x = kartaKlucz(k); (poKluczu.get(x) ?? poKluczu.set(x, []).get(x)!).push(k); }
  const innaFirma = new Set<string>(); // cards already reported under "another firm"
  // who is active in wFirma, and in which firms
  const wfFirm = new Map(dane.firmy.map((f) => [f.nip, osobyWf(f, dzis)]));
  const aktywniGdzie = new Map<string, Set<string>>();
  for (const [nip, l] of wfFirm) for (const o of l) if (o.aktywny && o.umowa !== "O" && !bezDanych(o)) (aktywniGdzie.get(o.klucz) ?? aktywniGdzie.set(o.klucz, new Set()).get(o.klucz)!).add(nip);
  for (const f of dane.firmy) {
    const nas = karty.filter((k) => digits(k.z_nip) === f.nip), nasze = nas.filter((k) => k.status !== "archiwum");
    const wf = wfFirm.get(f.nip)!, wfKlucze = new Set(wf.map((o) => o.klucz));
    for (const o of wf) {
      const jest = nasze.find((k) => kartaKlucz(k) === o.klucz);
      const wfd = { umowa: o.umowa, od: o.od, do: o.do };
      if (!o.aktywny) {
        if (jest) out.push({ rodzaj: "koniec_w_wfirma", nip: f.nip, osoba: jest.worker_name || o.osoba, klucz: o.klucz, worker_id: jest.id, wf: wfd, portal: zPortalu(jest) });
        continue;
      }
      if (jest) {
        const p = zPortalu(jest);
        // the end date: both written and different, or one side open-ended and the other not (a known contract only)
        const rozne = o.umowa !== "?" && ((o.do && p.u_do && o.do !== p.u_do) || (o.do && p.bezterminowo) || (!o.do && o.umowa === "P" && p.u_do && !p.bezterminowo));
        if (rozne) out.push({ rodzaj: "inna_data", nip: f.nip, osoba: jest.worker_name || o.osoba, klucz: o.klucz, worker_id: jest.id, wf: wfd, portal: p });
        continue;
      }
      // a board member is not an employee: never a card, never a task (an employee card elsewhere is no contradiction)
      if (o.umowa === "O") { out.push({ rodzaj: "organ", nip: f.nip, osoba: o.osoba, klucz: o.klucz, worker_id: null, wf: wfd, portal: null }); continue; }
      if (bezDanych(o)) { out.push({ rodzaj: "umowa_nieznana", nip: f.nip, osoba: o.osoba, klucz: o.klucz, worker_id: null, wf: wfd, portal: null }); continue; }
      const arch = nas.find((k) => k.status === "archiwum" && kartaKlucz(k) === o.klucz);
      if (arch) { out.push({ rodzaj: "archiwum_aktywny", nip: f.nip, osoba: o.osoba, klucz: o.klucz, worker_id: arch.id, wf: wfd, portal: zPortalu(arch) }); continue; }
      const gdzieIndziej = (poKluczu.get(o.klucz) ?? []).filter((k) => digits(k.z_nip) !== f.nip);
      if (gdzieIndziej.length) {
        for (const k of gdzieIndziej) if (!innaFirma.has(k.id)) { innaFirma.add(k.id); out.push({ rodzaj: "inna_firma", nip: f.nip, osoba: k.worker_name || o.osoba, klucz: o.klucz, worker_id: k.id, nip_portal: digits(k.z_nip) || null, wf: wfd, portal: zPortalu(k) }); }
        continue;
      }
      out.push({ rodzaj: "brak_w_portalu", nip: f.nip, osoba: o.osoba, klucz: o.klucz, worker_id: null, wf: wfd, portal: null });
    }
    // the same person active in wFirma under another firm is that firm's "another firm" task, not a second one here
    const brakujace = nasze.filter((k) => !wfKlucze.has(kartaKlucz(k)) && ![...(aktywniGdzie.get(kartaKlucz(k)) ?? [])].some((n) => n !== f.nip));
    // an empty list in wFirma while the Rejestr has people: more likely a failed read than everyone gone
    if (!wf.length && brakujace.length) { out.push({ rodzaj: "firma_pusta", nip: f.nip, osoba: "", klucz: "", worker_id: null, wf: null, portal: null }); continue; }
    for (const k of brakujace) {
      out.push({ rodzaj: "brak_w_wfirma", nip: f.nip, osoba: k.worker_name || "", klucz: kartaKlucz(k), worker_id: k.id, wf: null, portal: zPortalu(k) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- the decisions
const pl = (d: string | null | undefined) => d ? d.split("-").reverse().join(".") : "";
/** "Nazwisko Imię Drugie" -> the card's name fields (surname first in wFirma). */
export function rozdzielNazwe(nazwiskoImie: string): { p_nazwisko: string; p_imiona: string; worker_name: string } {
  const t = nazwiskoImie.replace(/\s+/g, " ").trim().split(" ");
  const p_nazwisko = t[0] ?? "", p_imiona = t.slice(1).join(" ");
  return { p_nazwisko, p_imiona, worker_name: `${p_imiona} ${p_nazwisko}`.trim() };
}
const UMOWA_PORTAL: Record<string, { u_typ?: string; u_umowa?: string }> = {
  P: { u_typ: "praca", u_umowa: "umowa o pracę" }, Z: { u_typ: "zlecenie", u_umowa: "umowa zlecenie" }, D: { u_typ: "zlecenie", u_umowa: "umowa o dzieło" }, "?": {},
};
/** The payload of a new card, in the shape the Rejestr's forms and the import write. */
export function nowaKarta(r: Roznica, firma: string | null, pobrano_at: string, teraz: string): { worker_name: string; payload: Any } {
  const n = rozdzielNazwe(r.osoba), u = UMOWA_PORTAL[r.wf?.umowa ?? "?"] ?? {};
  const payload: Any = { z_nip: r.nip, p_imiona: n.p_imiona, p_nazwisko: n.p_nazwisko, m_same: true, ...u, _import: { zrodlo: "wfirma", at: teraz, pobrano_at } };
  if (firma) payload.z_nazwa = firma;
  if (r.wf?.od) payload.u_od = r.wf.od;
  if (r.wf?.do) payload.u_do = r.wf.do;
  else if (r.wf?.umowa === "P") payload.u_bezterminowo = true;
  return { worker_name: n.worker_name, payload };
}
export type Zadanie = { klucz: string; nip: string; tytul: string; opis: string; link: string; nipy: string[] };
const UMOWA_PL: Record<string, string> = { P: "umowa o pracę", Z: "umowa zlecenie", D: "umowa o dzieło", O: "organ zarządzający", "?": "rodzaj umowy nieznany" };
// deno-lint-ignore no-control-regex
const czysty = (s: unknown, n = 120) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const NIC = "Nic nie zostało zmienione automatycznie. Zadanie zamknie się samo, gdy przy kolejnym porównaniu (co tydzień) różnicy już nie będzie — np. po zarchiwizowaniu karty albo poprawieniu wFirma.";
/** A task for one difference (titles name the firm, never the worker: they go out in Telegram reminders). */
export function zadanie(r: Roznica, firmy: Map<string, string>): Zadanie | null {
  if (!r.worker_id) return null;
  const nip = r.rodzaj === "inna_firma" ? r.nip_portal || r.nip : r.nip, firma = czysty(firmy.get(nip) || nip), kto = czysty(r.osoba);
  const link = `kontrola.html#w=${r.worker_id}`, wf = r.wf;
  if (r.rodzaj === "brak_w_wfirma")
    return { klucz: `wfirma:${nip}:brak:${r.worker_id}`, nip, nipy: [nip], link, tytul: `Sprawdź: osoby z Rejestru nie ma w wFirma — zarchiwizować? — ${firma}`, opis: `${kto} jest w Rejestrze (status: ${r.portal?.status}), a w wFirma tej firmy nie ma takiej osoby. Jeśli już nie pracuje — zarchiwizuj kartę w Rejestrze; jeśli pracuje — sprawdź wFirma (może inna pisownia nazwiska). ${NIC}` };
  if (r.rodzaj === "koniec_w_wfirma")
    return { klucz: `wfirma:${nip}:koniec:${r.worker_id}:${wf?.do}`, nip, nipy: [nip], link, tytul: `Sprawdź: umowa w wFirma skończona ${pl(wf?.do)} — zarchiwizować? — ${firma}`, opis: `${kto}: w wFirma umowa (${UMOWA_PL[wf?.umowa ?? "?"]}) skończyła się ${pl(wf?.do)}, a w Rejestrze karta ma status „${r.portal?.status}”${r.portal?.u_do ? ` i koniec umowy ${pl(r.portal.u_do)}` : ""}. Jeśli współpraca się skończyła — zarchiwizuj kartę; jeśli umowa jest przedłużona — wpisz ją w wFirma. ${NIC}` };
  if (r.rodzaj === "inna_firma") {
    const wfFirma = czysty(firmy.get(r.nip) || r.nip);
    return { klucz: `wfirma:${nip}:firma:${r.worker_id}:${r.nip}`, nip, nipy: [nip, r.nip], link, tytul: `Sprawdź: osoba w wFirma w innej firmie niż w Rejestrze — ${firma}`, opis: `${kto}: w Rejestrze w firmie ${firma}, a w wFirma aktywna w firmie ${wfFirma} (NIP ${r.nip}, ${UMOWA_PL[wf?.umowa ?? "?"]}${wf?.od ? ` od ${pl(wf.od)}` : ""}). Ustal, u kogo pracuje, i popraw kartę albo wFirma. Karty nie utworzono drugi raz. ${NIC}` };
  }
  if (r.rodzaj === "inna_data")
    return { klucz: `wfirma:${nip}:data:${r.worker_id}:${wf?.do ?? "bezterminowo"}`, nip, nipy: [nip], link, tytul: `Sprawdź: inna data końca umowy w wFirma i w Rejestrze — ${firma}`, opis: `${kto}: koniec umowy w wFirma ${wf?.do ? pl(wf.do) : "— bezterminowo"}, w Rejestrze ${r.portal?.bezterminowo ? "bezterminowo" : pl(r.portal?.u_do)}. Ustal, która data jest właściwa, i popraw drugą stronę. ${NIC}` };
  return null;
}
export const KLUCZ_ZADANIA = /^wfirma:(\d{10}):(brak|koniec|firma|data):([0-9a-f-]{36})(?::(.+))?$/;
/** The firms an open wfirma task belongs to — a task is closed only when the file covered them. */
export function nipyZadania(klucz: string): string[] {
  const m = KLUCZ_ZADANIA.exec(klucz);
  if (!m) return [];
  return m[2] === "firma" && /^\d{10}$/.test(m[4] ?? "") ? [m[1], m[4]] : [m[1]];
}
export type Plan = { karty: (Roznica & { firma: string | null })[]; zadania: Zadanie[]; raport: Roznica[]; klienci: string[]; zamknij: string[] };
/** What to do: cards to create, tasks to open, open tasks to close, firms to add to the clients base, the rest to report. */
export function planuj(roznice: Roznica[], dane: Dane, firmy: Map<string, string>, otwarte: { klucz: string }[]): Plan {
  const karty = roznice.filter((r) => r.rodzaj === "brak_w_portalu").map((r) => ({ ...r, firma: firmy.get(r.nip) ?? dane.firmy.find((f) => f.nip === r.nip)?.nazwa ?? null }));
  const zad = new Map<string, Zadanie>();
  for (const r of roznice) { const z = zadanie(r, firmy); if (z) zad.set(z.klucz, z); }
  const raport = roznice.filter((r) => ["archiwum_aktywny", "organ", "umowa_nieznana", "firma_pusta"].includes(r.rodzaj));
  const wPliku = new Set(dane.firmy.map((f) => f.nip));
  const zamknij = otwarte.filter((z) => z.klucz.startsWith("wfirma:") && !zad.has(z.klucz) && nipyZadania(z.klucz).some((n) => wPliku.has(n))).map((z) => z.klucz);
  const klienci = [...new Set(karty.map((k) => k.nip))].filter((n) => !firmy.has(n));
  return { karty, zadania: [...zad.values()], raport, klienci, zamknij };
}
export function podsumowanie(roznice: Roznica[], plan: Plan) {
  const ile: Record<string, number> = {};
  for (const r of roznice) ile[r.rodzaj] = (ile[r.rodzaj] ?? 0) + 1;
  return { roznic: ile, kart: plan.karty.length, zadan: plan.zadania.length, zamknij: plan.zamknij.length, klientow: plan.klienci.length, raport: plan.raport.length };
}
