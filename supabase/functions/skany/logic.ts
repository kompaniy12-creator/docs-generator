// Skany akt — the rules, free of any I/O (tests: logic_test.ts).
//   upload link: token, its hash, what a file must look like, limits
//   intake: which firm, which worker, file at once or leave to HR (and why)
//   completeness: what a personnel file should hold (table akta_wymagania) against what is filed
import { digits, isDate, norm, ranking, TYPY } from "../akta/odczyt.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

// ---------------------------------------------------------------- link and upload
export const MAX_PLIK = 24 * 1024 * 1024;
export const MIME: Record<string, string> = {
  pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  heic: "image/heic", heif: "image/heif", tif: "image/tiff", tiff: "image/tiff",
};
const DOZWOLONE = new Set(Object.values(MIME));
/** What the reader (and the akta-osobowe bucket) can take as it is; HEIC and TIFF wait for a conversion. */
export const CZYTELNE = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

export function nowyToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export const tokenOk = (t: unknown): t is string => typeof t === "string" && /^[A-Za-z0-9_-]{43}$/.test(t);
export async function sha256Hex(d: string | Uint8Array): Promise<string> {
  const bytes = typeof d === "string" ? new TextEncoder().encode(d) : d;
  const h = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
export type Link = { id: string; nazwa: string; expires_at: string; revoked_at: string | null };
export function linkStan(l: Link | null | undefined, teraz = Date.now()): "ok" | "brak" | "uniewazniony" | "wygasl" {
  if (!l) return "brak";
  if (l.revoked_at) return "uniewazniony";
  return Date.parse(l.expires_at) > teraz ? "ok" : "wygasl";
}
/** A file name safe for a storage path: ASCII, no folders, at most 80 characters, never empty. */
export function bezpiecznaNazwa(nazwa: unknown): string {
  const s = String(nazwa ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/Ł/g, "L").split(/[\\/]/).pop() ?? "";
  return s.replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/\.{2,}/g, ".").replace(/^[._]+/, "").slice(-80) || "skan";
}
export type Zgloszenie = { nazwa: string; rozmiar: number; mime: string; sha256: string };
/** The file as the browser announces it: name, size, kind (by declared type and by extension), hash. */
export function sprawdzPlik(b: Any): { ok: true; plik: Zgloszenie } | { ok: false; error: string; kod: string } {
  const nazwa = String(b?.nazwa ?? "").trim().slice(0, 200), rozmiar = Number(b?.rozmiar), sha = String(b?.sha256 ?? "").toLowerCase();
  if (!nazwa) return { ok: false, error: "Brak nazwy pliku.", kod: "nazwa" };
  if (!Number.isInteger(rozmiar) || rozmiar <= 0) return { ok: false, error: "Plik jest pusty.", kod: "pusty" };
  if (rozmiar > MAX_PLIK) return { ok: false, error: "Plik jest za duży — najwyżej 24 MB. Zeskanuj w niższej rozdzielczości albo podziel na części.", kod: "rozmiar" };
  if (!/^[0-9a-f]{64}$/.test(sha)) return { ok: false, error: "Brak sumy kontrolnej pliku.", kod: "sha256" };
  const ext = (/\.([A-Za-z0-9]{2,5})$/.exec(nazwa)?.[1] ?? "").toLowerCase();
  const zExt = MIME[ext], dekl = String(b?.mime ?? "").toLowerCase();
  // the extension decides; only a file without one (a photo straight from a phone) is taken by its declared type
  const mime = zExt ?? (!ext && DOZWOLONE.has(dekl) ? dekl : "");
  if (!mime) return { ok: false, error: "Tego rodzaju pliku nie przyjmujemy — tylko PDF oraz zdjęcia JPG, PNG, WEBP, HEIC i TIFF.", kod: "rodzaj" };
  return { ok: true, plik: { nazwa, rozmiar, mime, sha256: sha } };
}
/** Pages of a PDF counted from its page objects (null when they are hidden in compressed object streams). */
export function stronyPdf(b: Uint8Array): number | null {
  const t = new TextDecoder("latin1").decode(b);
  const n = (t.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
  return n > 0 ? n : null;
}
/** What the first bytes of the file say it is ("" = unknown). */
export function rodzajZBajtow(b: Uint8Array): string {
  const h = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (h(0, 0x25, 0x50, 0x44, 0x46)) return "application/pdf";
  if (h(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (h(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (h(0, 0x52, 0x49, 0x46, 0x46) && h(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (h(0, 0x49, 0x49, 0x2a, 0x00) || h(0, 0x4d, 0x4d, 0x00, 0x2a)) return "image/tiff";
  if (h(4, 0x66, 0x74, 0x79, 0x70)) { const m = String.fromCharCode(...b.subarray(8, 12)); if (/^(heic|heix|hevc|heim|heis|mif1|msf1|heif)$/.test(m)) return "image/heic"; }
  return "";
}
export const zgodnyRodzaj = (zBajtow: string, mime: string) => !!zBajtow && (zBajtow === mime || (zBajtow === "image/heic" && mime === "image/heif"));

export type Ustawienia = { odbior: "on" | "off"; auto: "on" | "off"; podzial_auto: "on" | "off"; podzial_dok: "on" | "off"; daty_auto: "on" | "off"; zadania: "on" | "off"; ai_dzien: number; na_przebieg: number; link_dzien: number; wszystkie_dzien: number; retencja_dni: number; budzet_usd_dzien: number; kurs_usd_pln: number; klienci_auto: "on" | "off"; klienci_dzien: number };
// budzet_usd_dzien: the day's money cap for readings by the scheduler (0 = none, only the count cap ai_dzien);
// kurs_usd_pln: the rate the report uses to show the cost in PLN (NBP table A of 2026-11-27, edited by the administrator);
// klienci_auto: an employer read from a scan that is not a client is added to the clients base (owner's decision: on),
// at most klienci_dzien a day; podzial_auto: a PDF of several people whose pages map cleanly is split by the scheduler;
// podzial_dok: a filed file of one person holding several documents becomes one file per document (no new reading);
// daty_auto: validity dates of a filed scan go into the worker's Rejestr record (never earlier than what is there)
export const DOMYSLNE: Ustawienia = { odbior: "on", auto: "on", podzial_auto: "on", podzial_dok: "on", daty_auto: "on", zadania: "off", ai_dzien: 300, na_przebieg: 5, link_dzien: 400, wszystkie_dzien: 1500, retencja_dni: 30, budzet_usd_dzien: 0, kurs_usd_pln: 4.0754, klienci_auto: "on", klienci_dzien: 20 };
const GRANICE: Record<string, [number, number]> = { ai_dzien: [0, 2000], na_przebieg: [1, 10], link_dzien: [1, 2000], wszystkie_dzien: [1, 5000], retencja_dni: [7, 365], klienci_dzien: [0, 200] };
const GRANICE_UL: Record<string, [number, number, number]> = { budzet_usd_dzien: [0, 1000, 2], kurs_usd_pln: [1, 20, 4] }; // min, max, decimals
/** Settings as stored -> settings that can be trusted (unknown keys dropped, numbers clamped, switches on/off only). */
export function ustawienia(v: Any): Ustawienia {
  const o: Any = { ...DOMYSLNE }, s = v && typeof v === "object" ? v : {};
  for (const k of ["odbior", "auto", "podzial_auto", "podzial_dok", "daty_auto", "zadania", "klienci_auto"]) if (s[k] === "on" || s[k] === "off") o[k] = s[k];
  for (const [k, [min, max]] of Object.entries(GRANICE)) { const n = Number(s[k]); if (Number.isFinite(n)) o[k] = Math.max(min, Math.min(max, Math.round(n))); }
  for (const [k, [min, max, m]] of Object.entries(GRANICE_UL)) { const n = Number(typeof s[k] === "string" ? s[k].replace(",", ".") : s[k]); if (s[k] !== "" && s[k] != null && Number.isFinite(n)) o[k] = Math.max(min, Math.min(max, Math.round(n * 10 ** m) / 10 ** m)); }
  return o;
}

/** HR filed a scan: as proposed, corrected (which fields), or without a proposed person. */
export function zgodnaZPropozycja(p: Any, wybor: { worker_id: string; czesc: string; rodzaj: string | null; data_dok: string | null }): { zgodnie: boolean; bez_propozycji: boolean; zmienione: string[] } {
  if (!p?.worker_id) return { zgodnie: false, bez_propozycji: true, zmienione: [] };
  const zmienione: string[] = [];
  if (p.worker_id !== wybor.worker_id) zmienione.push("pracownik");
  if ((p.czesc ?? null) !== wybor.czesc) zmienione.push("czesc");
  if (norm(p.rodzaj ?? "") !== norm(wybor.rodzaj ?? "")) zmienione.push("rodzaj");
  if ((p.data_dok ?? null) !== (wybor.data_dok ?? null)) zmienione.push("data");
  return { zgodnie: !zmienione.length, bez_propozycji: false, zmienione };
}

// ---------------------------------------------------------------- firm and worker
export type Klient = { nip: string; nazwa: string };
const FORMY = /\b(spolka|sp|z|o|oo|ograniczona|odpowiedzialnoscia|akcyjna|sa|komandytowa|sk|jawna|sj|cywilna|sc|psa|prosta|w|organizacji|likwidacji|przedsiebiorstwo|firma|phu|ppuh|fhu)\b/g;
export const rdzenNazwy = (s: unknown) => norm(s).replace(FORMY, " ").replace(/\s+/g, " ").trim();
export function nipOk(v: unknown): boolean {
  const d = digits(v);
  if (d.length !== 10 || /^(\d)\1{9}$/.test(d)) return false;
  const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  return w.reduce((s, x, i) => s + x * Number(d[i]), 0) % 11 === Number(d[9]);
}
export type Firma = { nip: string; nazwa: string; zrodlo: "nip" | "nazwa" | "podpowiedz" } | null;
/** The firm of a scan: the NIP on the paper, else the exact name on the paper, else what the uploader wrote.
 *  `konflikt`: the paper names one client and the uploader's hint another. */
export function znajdzFirme(pracodawca: { nazwa?: string; nip?: string } | null | undefined, hint: unknown, klienci: Klient[]): { firma: Firma; konflikt: boolean; nieznana: boolean } {
  const poNip = (n: string) => klienci.find((k) => digits(k.nip) === n);
  const poNazwie = (txt: unknown, zawiera: boolean): Klient | null => {
    const r = rdzenNazwy(txt);
    if (r.length < 3) return null;
    let m = klienci.filter((k) => rdzenNazwy(k.nazwa) === r);
    // the hint is typed by hand: a unique client whose name contains it (or is contained in it) is enough
    if (!m.length && zawiera && r.length >= 4) m = klienci.filter((k) => { const kn = rdzenNazwy(k.nazwa); return kn.length >= 4 && (kn.includes(r) || r.includes(kn)); });
    return m.length === 1 ? m[0] : null;
  };
  const nipDok = digits(pracodawca?.nip);
  const zDok: Firma = nipDok.length === 10 && poNip(nipDok) ? { nip: nipDok, nazwa: poNip(nipDok)!.nazwa, zrodlo: "nip" }
    : (() => { const k = poNazwie(pracodawca?.nazwa, false); return k ? { nip: digits(k.nip), nazwa: k.nazwa, zrodlo: "nazwa" as const } : null; })();
  const nipHint = (String(hint ?? "").match(/\d[\d -]{8,12}\d/g) ?? []).map(digits).find((d) => d.length === 10 && poNip(d));
  const kHint = nipHint ? poNip(nipHint)! : poNazwie(hint, true);
  const zHint: Firma = kHint ? { nip: digits(kHint.nip), nazwa: kHint.nazwa, zrodlo: "podpowiedz" } : null;
  const konflikt = !!zDok && !!zHint && zDok.nip !== zHint.nip;
  // an employer is written on the paper, but it is not one of the office's clients
  const nieznana = !zDok && (nipDok.length === 10 || rdzenNazwy(pracodawca?.nazwa).length >= 3);
  return { firma: zDok ?? (nieznana ? null : zHint), konflikt, nieznana };
}

export type Decyzja = {
  status: "przyjety" | "do_przypisania" | "do_podzialu" | "nieczytelne";
  powody: string[];
  propozycja: Any;
};
/** What to do with a scan that was read. Filed at once only when everything is beyond doubt:
 *  readable, one person, a strong and unique worker match, and the firm on the paper is the worker's firm. */
export function zdecyduj(a: Any, workers: Any[], klienci: Klient[], hint: unknown, auto = true): Decyzja {
  const dokumenty = Array.isArray(a?.dokumenty) ? a.dokumenty.slice(0, 80) : [];
  const { firma, konflikt, nieznana } = znajdzFirme(a?.pracodawca, hint, klienci);
  const osoba = [a?.pracownik?.imie, a?.pracownik?.nazwisko].filter(Boolean).join(" ").trim();
  const baza = {
    rodzaj: String(a?.rodzaj ?? "").slice(0, 200) || null, czesc: /^[A-EZ]$/.test(a?.czesc ?? "") ? a.czesc : null, data_dok: isDate(a?.data) ? a.data : null,
    strony: Number(a?.strony) || null, spis: dokumenty, uwagi: String(a?.uwagi ?? "").slice(0, 600) || null,
    nip: firma?.nip ?? null, firma: firma?.nazwa ?? null, firma_zrodlo: firma?.zrodlo ?? null, osoba: osoba || null,
  };
  if (a?.czytelny === "nie" || (!dokumenty.length && !osoba)) {
    return { status: "nieczytelne", powody: ["Skan jest pusty albo nieczytelny — nie udało się odczytać dokumentu."], propozycja: { ...baza, worker_id: null, worker_name: null, kandydaci: [] } };
  }
  const { best, second, sure, kandydaci } = ranking(a, workers, firma?.nip ?? "");
  const prop: Any = { ...baza, worker_id: best?.w.id ?? null, worker_name: best?.w.worker_name ?? null, kandydaci };
  const innaOsoba = dokumenty.some((d: Any) => String(d?.osoba ?? "").trim() && norm(d.osoba) !== norm(osoba));
  if (a?.wiele_osob === true || innaOsoba) {
    return { status: "do_podzialu", powody: ["W jednym pliku są dokumenty kilku osób — trzeba go podzielić."], propozycja: { ...prop, worker_id: null, worker_name: null } };
  }
  const powody: string[] = [];
  if (!auto) powody.push("Automatyczne przypisywanie jest wyłączone w ustawieniach.");
  if (konflikt) powody.push("Pracodawca na dokumencie jest inny niż firma wskazana przez osobę skanującą.");
  if (nieznana) powody.push("Pracodawcy z dokumentu nie ma w bazie klientów.");
  if (!best) {
    powody.push(firma ? "Nie znaleziono takiej osoby wśród pracowników tej firmy." : "Nie udało się ustalić osoby ani firmy.");
    // a known firm and a name on the paper: HR may want to add the person to the register
    if (firma && a?.pracownik?.nazwisko) prop.nowy_pracownik = { imie: String(a.pracownik.imie ?? ""), nazwisko: String(a.pracownik.nazwisko), pesel: digits(a.pracownik.pesel).length === 11 ? digits(a.pracownik.pesel) : "", data_urodzenia: isDate(a.pracownik.data_urodzenia) ? a.pracownik.data_urodzenia : "", nip: firma.nip, firma: firma.nazwa };
  } else if (!sure) {
    if (a?.pewnosc === "niska") powody.push("Odczyt jest niepewny (słaba jakość skanu albo brak danych osoby).");
    if (best.s < 80) powody.push("Dopasowanie osoby jest zbyt słabe — zgadza się tylko część danych.");
    if (second && best.s - second.s < 15) powody.push("Pasuje więcej niż jedna osoba.");
  }
  if (best && firma && digits(best.w.z_nip) !== firma.nip) powody.push("Firma z dokumentu nie zgadza się z firmą tej osoby w rejestrze.");
  if (!dokumenty.length) powody.push("Nie rozpoznano rodzaju dokumentu.");
  if (a?.czytelny === "czesciowo" && a?.pewnosc !== "wysoka") powody.push("Część skanu jest nieczytelna.");
  if (best && dokumenty.length === 1) {
    const cz = czescDokumentu(dokumenty[0]?.typ, baza.czesc, umowaTeczki(best.w.u_typ, dokumenty));
    if (cz) prop.czesc = cz;
  }
  if (!prop.czesc && !powody.includes("Nie ustalono części akt.")) powody.push("Nie ustalono części akt.");
  if (powody.length || !best) return { status: "do_przypisania", powody, propozycja: prop };
  return { status: "przyjety", powody: [], propozycja: { ...prop, nip: digits(best.w.z_nip) || prop.nip, firma: best.w.z_nazwa ?? prop.firma } };
}

/** "1-2, 3, 5-7" -> page ranges (1-based, inclusive), within 1..stron, in order, not overlapping. */
export function zakresyStron(txt: unknown, stron: number): { ok: true; zakresy: [number, number][] } | { ok: false; error: string } {
  const czesci = (Array.isArray(txt) ? txt : String(txt ?? "").split(/[,;]/)).map((x) => String(x).trim()).filter(Boolean);
  if (czesci.length < 2 || czesci.length > 40) return { ok: false, error: "Podaj co najmniej dwie części, np. 1-2, 3-5." };
  const out: [number, number][] = [];
  for (const c of czesci) {
    const m = /^(\d{1,4})(?:\s*[-–]\s*(\d{1,4}))?$/.exec(c);
    if (!m) return { ok: false, error: `Nie rozumiem zakresu „${c.slice(0, 20)}” — wpisz np. 1-2 albo 3.` };
    const od = Number(m[1]), d = Number(m[2] ?? m[1]);
    if (od < 1 || d < od || d > stron) return { ok: false, error: `Zakres „${c}” wychodzi poza plik (stron: ${stron}).` };
    if (out.length && od <= out[out.length - 1][1]) return { ok: false, error: "Zakresy stron muszą iść po kolei i nie mogą się nakładać." };
    out.push([od, d]);
  }
  return { ok: true, zakresy: out };
}

/** One file of several people -> the page ranges of each person, from the pages and the person of every document read.
 *  `ok` only when it is beyond doubt: a confident reading, every page of the file in exactly one document, every
 *  document of a known person, at least two parts. `sugestia` is what the Podziel dialog offers HR either way. */
export function podzialZOdczytu(a: Any, stron: number | null): { ok: true; zakresy: [number, number][]; osoby: string[]; sugestia: string; opis: string } | { ok: false; powod: string; sugestia: string; opis: string } {
  const dokumenty: Any[] = Array.isArray(a?.dokumenty) ? a.dokumenty.slice(0, 80) : [];
  const klucz = (s: unknown) => norm(s).split(" ").filter(Boolean).sort().join(" ");
  const glowna = [a?.pracownik?.imie, a?.pracownik?.nazwisko].filter(Boolean).join(" ").trim();
  const zDok = dokumenty.map((d) => String(d?.strony ?? "").trim()).filter(Boolean).join(", ");
  const nie = (powod: string, sugestia = zDok, opis = "") => ({ ok: false as const, powod, sugestia, opis });
  if (a?.czytelny === "nie" || !dokumenty.length) return nie("brak listy dokumentów ze stronami");
  // page of the file -> the person of its document (normalised name, and the name as read)
  const strona = new Map<number, { k: string; nazwa: string }>();
  let max = 0;
  for (const d of dokumenty) {
    const m = /^(\d{1,4})(?:\s*[-–]\s*(\d{1,4}))?$/.exec(String(d?.strony ?? "").trim());
    if (!m) return nie("strony dokumentu nie są podane jako jeden zakres");
    const od = Number(m[1]), doS = Number(m[2] ?? m[1]);
    if (od < 1 || doS < od) return nie("błędny zakres stron");
    const nazwa = String(d?.osoba ?? "").trim() || glowna, k = klucz(nazwa);
    if (!k) return nie("nie wiadomo, czyj jest któryś dokument");
    for (let p = od; p <= doS; p++) {
      if (strona.has(p)) return nie("zakresy stron dokumentów nakładają się");
      strona.set(p, { k, nazwa });
    }
    max = Math.max(max, doS);
  }
  const n = stron && stron > 0 ? stron : max;
  if (max > n) return nie("zakres stron wychodzi poza plik");
  // consecutive pages of one person make one part
  const zakresy: [number, number][] = [], osoby: string[] = [], klucze: string[] = [];
  let luka = false;
  for (let p = 1; p <= n; p++) {
    const o = strona.get(p);
    if (!o) { luka = true; continue; }
    const ost = zakresy[zakresy.length - 1];
    if (ost && ost[1] === p - 1 && klucze[klucze.length - 1] === o.k) ost[1] = p;
    else { zakresy.push([p, p]); osoby.push(o.nazwa); klucze.push(o.k); }
  }
  const sugestia = zakresy.map(([od, d]) => od === d ? String(od) : `${od}-${d}`).join(", ");
  const opis = zakresy.map(([od, d], i) => `s. ${od === d ? od : od + "-" + d}: ${osoby[i]}`).join(" · ");
  if (new Set(klucze).size < 2) return nie("według odczytu wszystkie dokumenty należą do jednej osoby");
  if (luka) return nie("nie każda strona pliku należy do któregoś dokumentu", sugestia, opis);
  if (zakresy.length > 40) return nie("zbyt wiele części", sugestia, opis);
  if (a?.pewnosc === "niska") return nie("odczyt jest niepewny", sugestia, opis);
  return { ok: true, zakresy, osoby, sugestia, opis };
}

// ---------------------------------------------------------------- completeness
// Citizenship typed as free text: the same list as obywatelstwo.js of the pages (and zadania/index.ts).
const BEZ = /^(pl$|pol|niem|franc|wlos|hiszp|portug|holend|niderl|belg|luksemb|austriac|irland|dun|szwed|fin|eston|lotew|lotw|litew|czes|slowac|slowen|wegier|rumun|bulgar|chorwac|grec|cypr|malt|island|norwe|liechtenst|lichtenszt|szwajcar)/;
export function cudzoziemiec(v: unknown): boolean {
  const o = String(v ?? "").trim().toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[̀-ͯ]/g, "");
  return !!o && !BEZ.test(o);
}
/** The kind of a document from its free-text description — for scans described by hand or before kinds existed. */
export function typZRodzaju(rodzaj: unknown): string {
  const r = norm(rodzaj);
  if (!r) return "inny";
  const R: [RegExp, string][] = [
    [/swiadectw\w* pracy/, "swiadectwo_pracy"],
    [/aneks|porozumienie zmieniajace|wypowiedzenie zmieniajace|wypowiedzenie warunkow/, "aneks"],
    [/wypowiedzenie|rozwiazani\w* umowy|porozumienie stron/, "rozwiazanie_umowy"],
    [/informacj\w* o warunkach/, "informacja_warunki"],
    [/umow\w* o prace/, "umowa_o_prace"],
    [/umow\w* (zleceni|o dzielo)/, "umowa_zlecenie"],
    [/rachunek/, "rachunek_zlecenie"],
    [/oswiadczenie zleceniobiorcy/, "oswiadczenie_zleceniobiorcy"],
    [/skierowanie/, "skierowanie_badania"],
    [/orzeczenie lekarskie|zaswiadczenie lekarskie|badani\w* (wstepn|okresow|kontroln)/, "orzeczenie_lekarskie"],
    [/szkoleni\w* .*bhp|karta szkolenia|szkolenie wstepne|szkolenie okresowe/, "szkolenie_bhp"],
    [/ryzyk\w* zawodow/, "ryzyko_zawodowe"],
    [/zapoznani\w* .*(bhp|bezpieczenstw)/, "zapoznanie_bhp"],
    [/regulamin\w* pracy|obwieszczeni/, "regulamin"],
    [/kwestionariusz|dane osobowe/, "kwestionariusz"],
    [/karta pobytu|wiza|zezwolenie na pobyt|ochron\w* czasow|dokument pobytowy/, "dokument_pobytowy"],
    [/zezwolenie na prace|oswiadczenie o powierzeniu|powiadomienie .*urzed/, "podstawa_pracy"],
    [/paszport|dowod osobisty/, "paszport"],
    [/pit 2/, "pit2"], [/ppk/, "ppk"], [/rodo|klauzula informacyjna|upowaznienie do przetwarzania/, "rodo"],
  ];
  return R.find(([re]) => re.test(r))?.[1] ?? "inny";
}
export type DokTyp = { typ: string; data: string | null; wazny_do: string | null; akta_id: string };
const znanyTyp = (t: unknown): t is string => typeof t === "string" && (TYPY as readonly string[]).includes(t);
/** The kinds of documents inside one filed scan. What a person wrote in "rodzaj" wins over what was read. */
export function typyDokumentu(row: Any): DokTyp[] {
  const spis = Array.isArray(row?.spis) ? row.spis : [];
  if (spis.length > 1) return spis.map((d: Any) => ({ typ: znanyTyp(d?.typ) && d.typ !== "inny" ? d.typ : typZRodzaju(d?.rodzaj), data: isDate(d?.data) ? d.data : null, wazny_do: isDate(d?.wazny_do) ? d.wazny_do : null, akta_id: row.id }));
  const d = spis[0] ?? {}, zOpisu = typZRodzaju(row?.rodzaj);
  // a person may have corrected the description: then it decides, and a validity date read for another kind is dropped
  const typ = row?.sprawdzil && zOpisu !== "inny" ? zOpisu : znanyTyp(d.typ) && d.typ !== "inny" ? d.typ : zOpisu;
  return [{ typ, data: isDate(row?.data_dok) ? row.data_dok : isDate(d.data) ? d.data : null, wazny_do: isDate(d.wazny_do) && (typ === d.typ || !znanyTyp(d.typ)) ? d.wazny_do : null, akta_id: row?.id }];
}
export type Wymaganie = { kod: string; nazwa: string; czesc: string | null; umowa: string[]; cudzoziemiec: boolean; po_ustaniu: boolean; poziom: "wymagany" | "zalecany" | "warunkowy"; typy: string[]; waznosc: boolean; termin_pole: string | null; wiedza_id: string | null; uwaga: string | null; kolejnosc: number };
export type Pozycja = { kod: string; nazwa: string; czesc: string | null; poziom: Wymaganie["poziom"]; stan: "jest" | "brak" | "niewazny" | "konczy_sie"; wazny_do: string | null; w_rejestrze: string | null; ze_skanu?: string | null; pole?: string | null; rozni_sie: boolean; dokumentow: number; wiedza_id: string | null; uwaga: string | null };
const dni = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
export const OSTRZEZ_DNI = 30;
/** One person's file against the requirements. `w` = a row of zatrudnienie_zgloszenia, `docs` = their filed scans. */
export function kompletnosc(w: Any, docs: Any[], wym: Wymaganie[], dzis: string): { umowa: "praca" | "zlecenie" | ""; cudzoziemiec: boolean; ustalo: boolean; pozycje: Pozycja[]; brakow: number; uwagi: string[] } {
  const p = w?.payload ?? {};
  const umowa = p.u_typ === "praca" || p.u_typ === "zlecenie" ? p.u_typ : "";
  const cudz = cudzoziemiec(p.p_obywatelstwo);
  const ustalo = w?.status === "archiwum" || (isDate(p.u_do) && p.u_bezterminowo !== true && p.u_do < dzis);
  const typy = docs.flatMap(typyDokumentu);
  const uwagi: string[] = [];
  if (!umowa) uwagi.push("W Rejestrze nie ma rodzaju umowy — sprawdzono tylko wymagania wspólne dla umowy o pracę i zlecenia.");
  if (!String(p.p_obywatelstwo ?? "").trim()) uwagi.push("W Rejestrze nie ma obywatelstwa — nie sprawdzono dokumentów cudzoziemca.");
  const pozycje: Pozycja[] = [];
  for (const r of [...wym].sort((a, b) => a.kolejnosc - b.kolejnosc)) {
    if (umowa ? !r.umowa.includes(umowa) : r.umowa.length < 2) continue;
    if (r.cudzoziemiec && !cudz) continue;
    if (r.po_ustaniu && !ustalo) continue;
    const moje = typy.filter((t) => r.typy.includes(t.typ));
    const zeSkanu = moje.map((t) => t.wazny_do).filter(isDate).sort().pop() ?? null;
    const wRej = r.termin_pole && isDate(p[r.termin_pole]) ? p[r.termin_pole] as string : null;
    let stan: Pozycja["stan"] = moje.length ? "jest" : "brak", wazny: string | null = null;
    if (r.waznosc && moje.length && !ustalo) {
      wazny = [zeSkanu, wRej].filter(isDate).sort().pop() ?? null;
      if (wazny) { const d = dni(wazny, dzis); stan = d < 0 ? "niewazny" : d <= OSTRZEZ_DNI ? "konczy_sie" : "jest"; }
    }
    pozycje.push({ kod: r.kod, nazwa: r.nazwa, czesc: r.czesc, poziom: r.poziom, stan, wazny_do: wazny, w_rejestrze: wRej, ze_skanu: zeSkanu, pole: r.termin_pole, rozni_sie: !!zeSkanu && !!r.termin_pole && zeSkanu !== wRej && (!wRej || zeSkanu > wRej), dokumentow: moje.length, wiedza_id: r.wiedza_id, uwaga: r.uwaga });
  }
  return { umowa, cudzoziemiec: cudz, ustalo, pozycje, brakow: pozycje.filter((x) => x.poziom === "wymagany" && x.stan !== "jest").length, uwagi };
}
/** Keys of the gaps worth a task: a required document missing, expired or about to expire. */
export function kluczeBrakow(workerId: string, pozycje: Pozycja[]): string[] {
  return pozycje.filter((x) => x.poziom === "wymagany" && x.stan !== "jest").map((x) => `${workerId}:${x.kod}:${x.stan}${x.wazny_do ? ":" + x.wazny_do : ""}`);
}
export const STAN_PL: Record<Pozycja["stan"], string> = { jest: "jest", brak: "brak", niewazny: "nieważny", konczy_sie: "kończy się" };
/** The digest task for one firm: the title names the firm only, the people are in the description. */
export function zadanieBrakow(firma: string, nip: string, nowe: { osoba: string; pozycje: Pozycja[] }[], dzis: string): { klucz: string; tytul: string; opis: string; link: string } {
  const n = nowe.reduce((s, o) => s + o.pozycje.length, 0);
  const linie = nowe.slice(0, 40).map((o) => `• ${o.osoba}: ` + o.pozycje.map((x) => `${x.nazwa} — ${STAN_PL[x.stan]}${x.wazny_do ? " (" + x.wazny_do.split("-").reverse().join(".") + ")" : ""}`).join("; "));
  const opis = (`Nowe braki w aktach osobowych (${n}):\n` + linie.join("\n") + (nowe.length > 40 ? `\n… i ${nowe.length - 40} kolejnych osób` : "") + "\nPełna lista: Akta osobowe → Kompletność → ta firma.").slice(0, 3900);
  return { klucz: `akta_braki:${nip}:${dzis}`, tytul: `Braki w aktach osobowych — ${String(firma).replace(/\s+/g, " ").trim().slice(0, 120) || "firma bez nazwy"} (${n})`, opis, link: "akta.html" };
}

// ---------------------------------------------------------------- validity dates into the Rejestr
/** The fields the "Wpisz … do Rejestru" button may write — the automatic writes keep to the same ones. */
export const POLE_TERMINU = /^p_[a-z_]+_do$/;
/** A real calendar day in a sane range (a reading may say 2027-02-30). */
export const dataWazna = (v: unknown): v is string => { const t = isDate(v) ? Date.parse(v + "T00:00:00Z") : NaN; return !isNaN(t) && (v as string) >= "2000-01-01" && (v as string) <= "2100-12-31" && new Date(t).toISOString().slice(0, 10) === v; };
export type ZmianaDaty = { pole: string; data: string; bylo: string | null; kod: string; akta_id: string };
/** Validity dates the worker's Rejestr record should take from filed documents (`docs`: rows of akta_dokumenty with
 *  `pewnosc` of their reading). Only fields of requirements that apply to this person (as in the completeness card),
 *  only a valid date from a reading that was not low-confidence, and only into an empty field or over an earlier
 *  date — a date in the Rejestr is never moved back. */
export function datyDoRejestru(w: Any, docs: Any[], wym: Wymaganie[], dzis: string): ZmianaDaty[] {
  if (!w || w.status === "archiwum") return [];
  const p = w.payload ?? {};
  const dotyczy = new Set(kompletnosc(w, [], wym, dzis).pozycje.map((x) => x.kod));
  const typy = docs.filter((d) => d?.pewnosc !== "niska").flatMap(typyDokumentu).filter((t) => dataWazna(t.wazny_do));
  const out = new Map<string, ZmianaDaty>();
  for (const r of wym) {
    if (!r.termin_pole || !POLE_TERMINU.test(r.termin_pole) || !dotyczy.has(r.kod)) continue;
    const best = typy.filter((t) => r.typy.includes(t.typ)).sort((a, b) => b.wazny_do!.localeCompare(a.wazny_do!))[0];
    if (!best) continue;
    const teraz = p[r.termin_pole], puste = teraz == null || String(teraz).trim() === "";
    if (!puste && !(isDate(teraz) && best.wazny_do! > teraz)) continue;
    const juz = out.get(r.termin_pole);
    if (!juz || best.wazny_do! > juz.data) out.set(r.termin_pole, { pole: r.termin_pole, data: best.wazny_do!, bylo: teraz == null ? null : String(teraz), kod: r.kod, akta_id: best.akta_id });
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- a whole personnel file -> one file per document
// Parts of the personnel file: § 3 of the regulation on employee documentation (t.j. Dz.U. 2026 poz. 474, read in ELI
// on 2026-11-27). Papers of a civil contract (zlecenie, dzieło) are not personnel files at all: they go to Z, kept
// apart. The reading's own letter is kept only where the regulation allows it for that kind of document (a medical
// certificate may be A, B or C; a certificate of employment from a former employer A, the copy of one issued here C).
const Z_TYPY = new Set(["umowa_zlecenie", "rachunek_zlecenie", "oswiadczenie_zleceniobiorcy"]);
const CZESCI_TYPU: Record<string, [string[], string]> = { // allowed parts, the part when the reading says something else
  umowa_o_prace: [["B"], "B"], aneks: [["B"], "B"], informacja_warunki: [["B"], "B"], szkolenie_bhp: [["B"], "B"],
  zapoznanie_bhp: [["B"], "B"], ryzyko_zawodowe: [["B"], "B"], regulamin: [["B"], "B"],
  kwestionariusz: [["A", "B"], "B"], orzeczenie_lekarskie: [["A", "B", "C"], "A"], skierowanie_badania: [["A", "B", "C"], "A"],
  swiadectwo_pracy: [["A", "C"], "C"], rozwiazanie_umowy: [["C"], "C"],
  // not named in § 3: kept with the course of employment (the office's practice), A when the reading says so
  dokument_pobytowy: [["A", "B"], "B"], podstawa_pracy: [["A", "B"], "B"], paszport: [["A", "B"], "B"], rodo: [["A", "B"], "B"],
  pit2: [["B"], "B"], ppk: [["B"], "B"],
  inny: [["A", "B", "C", "D", "E"], ""],
};
/** What kind of contract the file is about: the Rejestr says it; the documents decide when it is silent or when a
 *  contract of employment lies in the file of a person registered on a civil contract. */
export function umowaTeczki(uTyp: unknown, spis: Any[]): "praca" | "zlecenie" | "" {
  const typy = new Set((spis ?? []).map((d) => d?.typ));
  const praca = typy.has("umowa_o_prace"), zlec = [...Z_TYPY].some((t) => typy.has(t));
  if (uTyp === "praca" || praca) return "praca";
  if (uTyp === "zlecenie" || zlec) return "zlecenie";
  return "";
}
/** The part of the files for one document. null: an unknown kind with no usable part read. */
export function czescDokumentu(typ: unknown, czOdczyt: unknown, umowa: "praca" | "zlecenie" | ""): string | null {
  const t = znanyTyp(typ) ? typ : "inny", cz = /^[A-EZ]$/.test(String(czOdczyt ?? "")) ? String(czOdczyt) : "";
  if (Z_TYPY.has(t) || umowa === "zlecenie") return "Z";
  if (!umowa) return cz || (t === "inny" ? null : CZESCI_TYPU[t][1]);
  const [dozw, dom] = CZESCI_TYPU[t];
  return dozw.includes(cz) ? cz : dom || null;
}
/** A date of a document as written on it (older papers too: diplomas, certificates of former employers). */
const dataDokumentu = (v: unknown): v is string => { const t = isDate(v) ? Date.parse(v + "T00:00:00Z") : NaN; return !isNaN(t) && (v as string) >= "1950-01-01" && (v as string) <= "2100-12-31" && new Date(t).toISOString().slice(0, 10) === v; };
export type CzescTeczki = { od: number; do: number; zakres: string; dok: Any; czesc: string | null; nazwa: string; data: string | null; dolaczone: number[] };
/** One person's whole file read as a list of documents -> one part per document. Clean only when the reading is
 *  confident, every document has one page range, ranges do not overlap and stay within the file, nobody else's paper
 *  is inside, and there are at least two documents. A page no document claims (a blank back side, as a rule) goes
 *  with the document before it, so no page is ever lost. */
export function podzialNaDokumenty(row: Any, stron: number, umowa: "praca" | "zlecenie" | ""): { ok: true; czesci: CzescTeczki[] } | { ok: false; powod: string } {
  const spis: Any[] = Array.isArray(row?.spis) ? row.spis.slice(0, 80) : [];
  if (row?.ai?.pewnosc === "niska") return { ok: false, powod: "odczyt jest niepewny" };
  if (spis.length < 2) return { ok: false, powod: "w pliku jest jeden dokument" };
  if (!(stron > 0)) return { ok: false, powod: "nie wiadomo, ile stron ma plik" };
  if (spis.some((d) => String(d?.osoba ?? "").trim())) return { ok: false, powod: "w pliku są dokumenty innej osoby" };
  const zakresy: { od: number; do: number; i: number }[] = [];
  for (let i = 0; i < spis.length; i++) {
    const m = /^(\d{1,4})(?:\s*[-–]\s*(\d{1,4}))?$/.exec(String(spis[i]?.strony ?? "").trim());
    if (!m) return { ok: false, powod: "strony dokumentu nie są podane jako jeden zakres" };
    const od = Number(m[1]), d = Number(m[2] ?? m[1]);
    if (od < 1 || d < od) return { ok: false, powod: "błędny zakres stron" };
    if (d > stron) return { ok: false, powod: "zakres stron wychodzi poza plik" };
    zakresy.push({ od, do: d, i });
  }
  zakresy.sort((a, b) => a.od - b.od);
  for (let k = 1; k < zakresy.length; k++) if (zakresy[k].od <= zakresy[k - 1].do) return { ok: false, powod: "zakresy stron dokumentów nakładają się" };
  // unclaimed pages: before the first document -> the first one; any other -> the document before it
  const czesci = zakresy.map((z, k) => {
    const od = k === 0 ? 1 : z.od, doS = k === zakresy.length - 1 ? stron : zakresy[k + 1].od - 1;
    const dolaczone: number[] = [];
    for (let p = od; p <= doS; p++) if (p < z.od || p > z.do) dolaczone.push(p);
    const dok = spis[z.i], czesc = czescDokumentu(dok?.typ, dok?.czesc, umowa), data = dataDokumentu(dok?.data) ? dok.data : null;
    const rodzaj = znanyTyp(dok?.typ) && dok.typ !== "inny" ? dok.typ : norm(dok?.rodzaj).replace(/ /g, "_").slice(0, 40) || "dokument";
    return { od, do: doS, zakres: od === doS ? String(od) : `${od}-${doS}`, dok, czesc, data, dolaczone, nazwa: bezpiecznaNazwa(`${czesc ?? "X"}_${data ?? "bez_daty"}_${rodzaj}.pdf`) };
  });
  return { ok: true, czesci };
}
/** Documents of one part in the order of § 4 ust. 1: by date, undated ones after them, ties in the order of the file. */
export function porzadekCzesci<T extends { data_dok?: string | null; zakres?: string | null; created_at?: string }>(docs: T[]): T[] {
  const od = (d: T) => Number(String(d.zakres ?? "").split("-")[0]) || 0;
  return [...docs].sort((a, b) => (a.data_dok ? 0 : 1) - (b.data_dok ? 0 : 1) || String(a.data_dok ?? "").localeCompare(String(b.data_dok ?? "")) || String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")) || od(a) - od(b));
}

// ---------------------------------------------------------------- the file explorer: moving and opening documents
/** Parts a filed document may be in: A–E of the personnel file (§ 3 of the regulation), P — documents of a worker
 *  outside the personnel file (§ 6: working time, leave, pay; certificates, tax forms), Z — a civil contract. */
export const CZESC = /^[A-EPZ]$/;
export type Cel = { worker?: { id: string; worker_name: string | null; nip: string | null; firma: string | null } | null; czesc?: string | null; podczesc?: string | null };
type Miejsce = { worker_id: string | null; worker_name: string | null; czesc: string | null; podczesc?: string | null };
export type Przeniesienie = { id: string; z: Miejsce; na: Miejsce };
/** Which of the chosen documents really move. Only documents in a file (status przypisany) move; the originals of
 *  split files follow their documents (zrodlaZaDokumentami), never on their own. `podczesc`: a sub-part to put them in
 *  (its part and person are in `czesc` / `worker`), null — out of any sub-part; not given — a document that changes
 *  person or part leaves its sub-part, one that stays keeps it. */
export function planPrzeniesienia(docs: Any[], ids: string[], cel: Cel): { zmiany: Przeniesienie[]; pominiete: { id: string; powod: string }[] } {
  const po = new Map(docs.map((d) => [d.id, d])), zmiany: Przeniesienie[] = [], pominiete: { id: string; powod: string }[] = [];
  for (const id of [...new Set(ids)]) {
    const d = po.get(id);
    if (!d) { pominiete.push({ id, powod: "nie ma takiego dokumentu" }); continue; }
    if (d.status !== "przypisany") { pominiete.push({ id, powod: "dokument nie jest w teczce" }); continue; }
    const na: Miejsce = { worker_id: cel.worker ? cel.worker.id : d.worker_id ?? null, worker_name: cel.worker ? cel.worker.worker_name : d.worker_name ?? null, czesc: cel.czesc ?? d.czesc ?? null };
    const inne = na.worker_id !== (d.worker_id ?? null) || na.czesc !== (d.czesc ?? null);
    na.podczesc = cel.podczesc !== undefined ? cel.podczesc : inne ? null : d.podczesc ?? null;
    if (!inne && na.podczesc === (d.podczesc ?? null)) { pominiete.push({ id, powod: "bez zmian" }); continue; }
    zmiany.push({ id, z: { worker_id: d.worker_id ?? null, worker_name: d.worker_name ?? null, czesc: d.czesc ?? null, podczesc: d.podczesc ?? null }, na });
  }
  return { zmiany, pominiete };
}
/** An original (status zrodlo) whose every document now lies in another person's file goes with them: the whole scan
 *  holds that person's papers only, so it must not stay in the file of the person it was misfiled to. While its
 *  documents are split between people it stays where it is. */
export function zrodlaZaDokumentami(zrodla: Any[], dzieci: Any[]): { id: string; worker_id: string; z: string | null }[] {
  const out: { id: string; worker_id: string; z: string | null }[] = [];
  for (const s of zrodla) {
    if (s.status !== "zrodlo") continue;
    const moje = dzieci.filter((d) => d.rodzic === s.id && d.status === "przypisany");
    const osoby = new Set(moje.map((d) => d.worker_id));
    if (!moje.length || osoby.size !== 1) continue;
    const w = [...osoby][0];
    if (w && w !== s.worker_id) out.push({ id: s.id, worker_id: w, z: s.worker_id ?? null });
  }
  return out;
}
/** Why a list of document ids from the page cannot be taken (null when it can). */
export function zlaListaId(ids: unknown, max: number): string | null {
  if (!Array.isArray(ids) || !ids.length) return "Zaznacz co najmniej jeden dokument.";
  if (ids.length > max) return `Jednorazowo najwyżej ${max} dokumentów.`;
  return ids.every((x) => typeof x === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)) ? null : "Nieprawidłowe żądanie.";
}
/** What a person opens: one look in the viewer, a download, or a whole file (ZIP / PDF) — the trail says which. */
export const CELE_PLIKOW: Record<string, { ttl: number; log: string }> = {
  podglad: { ttl: 300, log: "otwarto" }, pobranie: { ttl: 600, log: "pobrano" }, teczka: { ttl: 900, log: "pobrano_teczke" },
};
/** The file name a download is saved under: the document's own name, nothing that could break a header. */
export const nazwaPobrania = (s: unknown) => String(s ?? "").replace(/[\p{Cc}"\\/]+/gu, "_").slice(0, 160) || "dokument";

// ---------------------------------------------------------------- sub-parts (§ 4 ust. 2–4) and their removal
export const PODCZESC = /^[A-E]$/;
const plusLat = (d: string, n: number, dni = 0) => {
  const [y, m, dd] = d.split("-").map(Number), ost = new Date(Date.UTC(y + n, m, 0)).getUTCDate();
  return new Date(Date.UTC(y + n, m - 1, Math.min(dd, ost)) + dni * 86400000).toISOString().slice(0, 10);
};
export type Podczesc = { id: string; worker_id: string; czesc: string; nr: number; nazwa?: string | null; data?: string | null; kara_id?: string | null; postepowanie?: boolean; usun_od?: string | null };
/** From when a sub-part must (E) or may (D) leave the file. A penalty (D, art. 113 KP) is deemed void after a year of
 *  impeccable work, counted from its notification: the year ends with the anniversary (art. 112 KC), so from the next
 *  day. Sobriety / drug-check information (E, art. 22¹c § 6–9 KP) is kept for no longer than a year from its collection,
 *  so it goes on the anniversary at the latest; when it was the ground for a penalty — together with that penalty; when it
 *  is evidence in a proceeding — after the proceeding ends (HR enters the day). A date HR entered wins. */
export function terminUsuniecia(pc: Podczesc, wszystkie: Podczesc[] = [], glebokosc = 0): { data: string | null; powod: string } {
  if (pc.czesc !== "D" && pc.czesc !== "E") return { data: null, powod: "" };
  if (isDate(pc.usun_od)) return { data: pc.usun_od, powod: "data ustalona przez kadry" };
  if (pc.czesc === "D") return isDate(pc.data) ? { data: plusLat(pc.data, 1, 1), powod: "rok od ukarania (art. 113 KP)" } : { data: null, powod: "wpisz datę ukarania" };
  if (pc.postepowanie) return { data: null, powod: "do prawomocnego zakończenia postępowania — wpisz datę, gdy się zakończy" };
  const kara = pc.kara_id ? wszystkie.find((x) => x.id === pc.kara_id && x.czesc === "D") : null;
  if (kara && glebokosc < 2) { const t = terminUsuniecia(kara, wszystkie, glebokosc + 1); return { data: t.data, powod: t.data ? "razem z karą (art. 22¹c § 7 KP)" : "razem z karą — " + t.powod }; }
  return isDate(pc.data) ? { data: plusLat(pc.data, 1), powod: "rok od kontroli (art. 22¹c § 6 KP)" } : { data: null, powod: "wpisz datę kontroli" };
}
/** Pages of an original scan (0-based) that belong to removed documents ("3-4" -> 2, 3), within the file. */
export function stronyDoUsuniecia(zakresy: (string | null | undefined)[], stron: number): number[] {
  const out = new Set<number>();
  for (const z of zakresy) {
    const m = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(String(z ?? ""));
    if (!m) continue;
    for (let p = Number(m[1]); p <= Number(m[2] ?? m[1]) && p <= stron; p++) if (p >= 1) out.add(p - 1);
  }
  return [...out].sort((a, b) => a - b);
}
/** The task HR gets on the day (one per sub-part; the portal never removes by itself). No content of the penalty or of
 *  the check — only the part and its number. */
export function zadanieUsuniecia(pc: Podczesc, osoba: string, firma: string, termin: string): { klucz: string; tytul: string; opis: string; link: string } {
  const oz = `${pc.czesc}${pc.nr}`, dzien = termin.split("-").reverse().join(".");
  const opis = (pc.czesc === "D"
    ? `Od ${dzien} kara z wydzielonej części ${oz} jest uważana za niebyłą (rok nienagannej pracy, art. 113 KP) — odpis zawiadomienia o ukaraniu i całą część ${oz} usuwa się z akt osobowych. Jeżeli w tym roku pracownik został ponownie ukarany, wpisz w podczęści późniejszą datę usunięcia.`
    : `Od ${dzien} informacje o kontroli z wydzielonej części ${oz} podlegają usunięciu z akt osobowych (art. 22¹c § 6–9 KP). Jeżeli są dowodem w toczącym się postępowaniu, zaznacz to w podczęści zamiast usuwać.`) +
    `\nW portalu: Akta osobowe → ${osoba} → część ${pc.czesc} → ${oz} → „Usuń podczęść” (pozostałe dostaną kolejne numery). Usuń też tę część z akt papierowych.`;
  return { klucz: `akta_usun:${pc.id}`, tytul: `Akta osobowe: do usunięcia część ${oz} — ${String(osoba).slice(0, 80)}${firma ? " (" + String(firma).replace(/\s+/g, " ").trim().slice(0, 80) + ")" : ""}`, opis: opis.slice(0, 3900), link: `akta.html#teczki&w=${pc.worker_id}` };
}

// ---------------------------------------------------------------- the access log (Dziennik dostępu)
/** Entries of the trail the access log shows; opening and downloading live DOSTEP_LAT years (migration akta_podczesci). */
export const DZIENNIK: Record<string, string> = {
  otwarto: "podgląd", pobrano: "pobranie", pobrano_teczke: "pobranie teczki", dodano: "dodanie", przyjeto: "przyjęcie ze skanu",
  przeniesiono: "przeniesienie", usunieto: "usunięcie", rozdzielono: "podział skanu na dokumenty",
  podczesc_utworzona: "nowa podczęść", podczesc_zmieniona: "zmiana podczęści", podczesc_usunieta: "usunięcie podczęści",
  okres_zmieniony: "okres przechowywania", teczka_zniszczona: "zniszczenie teczki", teczka_wydana: "wydanie teczki", teczka_niepelna: "niszczenie teczki — przerwane",
};
export const DOSTEP = ["otwarto", "pobrano", "pobrano_teczke"], DOSTEP_LAT = 3;
/** A destruction / handing over of a whole file holds its row (akta_przechowanie.niszczenie_at) this long. */
export const BLOKADA_MS = 15 * 60000;
export const zablokowana = (at: unknown, teraz = Date.now()) => typeof at === "string" && Date.parse(at) > teraz - BLOKADA_MS;
const OKRES_POLA: Record<string, string> = { koniec: "data ustania", okres: "okres", ria_rok: "rok RIA", wstrzymanie: "wstrzymanie", wstrzymanie_powod: "powód wstrzymania", wstrzymanie_od: "wstrzymano od", postepowanie_koniec: "koniec postępowania", zawiadomiono: "doręczenie zawiadomienia", wniosek_wydania: "wniosek o wydanie" };
export type WierszDziennika = { at: string; kto: string; akcja: string; opis: string; osoby: { id: string; nazwa: string }[]; dokumenty: { id: string; nazwa: string; usuniety: boolean }[]; szczegoly: string };
/** One entry of the trail as a row of the log: whose files, which documents (their present names; a removed document
 *  by the name the deletion noted, or as "dokument usunięty"). `docs`: id -> { nazwa, worker_id }, `osoby`: id -> name. */
export function wierszDziennika(w: Any, docs: Map<string, Any>, osoby: Map<string, string>): WierszDziennika | null {
  if (!DZIENNIK[w?.akcja]) return null;
  const i = w.info ?? {}, ids: string[] = Array.isArray(i.ids) ? i.ids : i.dokument_id ? [i.dokument_id] : w.skan_id && w.akcja === "przyjeto" ? [w.skan_id] : [];
  const osobyId = new Set<string>([...(Array.isArray(i.osoby) ? i.osoby : []), i.worker_id, i.z?.worker_id, i.na?.worker_id].filter((x) => typeof x === "string"));
  const dokumenty = ids.slice(0, 500).map((id) => {
    const d = docs.get(id);
    if (d?.worker_id) osobyId.add(d.worker_id);
    const zapisana = w.akcja === "usunieto" ? String(i.rodzaj ?? "") : "";
    return { id, nazwa: d ? String(d.rodzaj || d.nazwa || "dokument") : zapisana || "dokument usunięty", usuniety: !d };
  });
  const nazwa = (id: string): string => osoby.get(id) || (id === i.worker_id ? i.worker_name : "") || (id === i.z?.worker_id ? i.z?.worker_name : "") || (id === i.na?.worker_id ? i.na?.worker_name : "") || "—";
  const cz = (c: Any) => (c == null ? "" : String(c));
  let szczegoly = "";
  if (w.akcja === "przeniesiono") {
    const zO = i.z?.worker_id && i.na?.worker_id && i.z.worker_id !== i.na.worker_id ? `${nazwa(i.z.worker_id)} → ${nazwa(i.na.worker_id)}` : "";
    const zC = cz(i.z?.czesc) !== cz(i.na?.czesc) && i.na?.czesc ? `część ${cz(i.z?.czesc) || "—"} → ${cz(i.na?.czesc)}` : "";
    const zP = i.na && "podczesc" in i.na ? (i.na.podczesc ? `do podczęści ${i.na.podczesc}` : "poza podczęść") : "";
    szczegoly = [zO, zC, zP, i.droga === "zrodlo" ? "oryginał skanu za dokumentami" : ""].filter(Boolean).join(" · ");
  } else if (w.akcja.startsWith("podczesc_")) szczegoly = `część ${cz(i.czesc)}${i.nr ?? ""}` + (w.akcja === "podczesc_usunieta" ? ` · usunięto plików: ${i.dokumentow ?? 0}${i.przed_terminem ? " · przed terminem" : ""}` : "");
  else if (w.akcja === "teczka_zniszczona" || w.akcja === "teczka_wydana") szczegoly = `protokół ${i.protokol ?? "—"} · dokumentów: ${i.dokumentow ?? 0}`;
  else if (w.akcja === "teczka_niepelna") szczegoly = `usunięto: ${i.usunieto ?? 0} · zostało: ${i.nieusuniete ?? 0}`;
  else if (w.akcja === "okres_zmieniony") szczegoly = (Array.isArray(i.pola) ? i.pola.map((k: string) => OKRES_POLA[k] ?? k).join(", ") : "") + (i.wstrzymanie !== undefined ? ` · wstrzymanie: ${i.wstrzymanie === "strona" ? "strona postępowania" : i.wstrzymanie === "wiadomosc" ? "wiadomość o sprawie" : "zdjęte"}` : "");
  else if (w.akcja === "pobrano_teczke" || (w.akcja !== "usunieto" && ids.length > 1)) szczegoly = `dokumentów: ${i.dokumentow ?? ids.length}`;
  else if (i.czesc) szczegoly = `część ${cz(i.czesc)}`;
  return { at: w.at, kto: String(w.kto ?? ""), akcja: w.akcja, opis: DZIENNIK[w.akcja], osoby: [...osobyId].map((id) => ({ id, nazwa: nazwa(id) || "—" })), dokumenty, szczegoly };
}
const CZAS = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
/** A moment of the trail as Polish time "2026-11-28 09:05:00". */
export const czasPl = (at: string) => { const t = Date.parse(at); return isNaN(t) ? String(at ?? "") : CZAS.format(new Date(t)); };
/** The CSV of the log (Excel opens it: ; and a BOM). */
export function dziennikCsv(l: WierszDziennika[]): string {
  const q = (s: unknown) => { const t = String(s ?? ""); return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const naz = (s: string) => /^[=+\-@]/.test(s) ? "'" + s : s; // no formula from a document name
  return "﻿" + [["Data i godzina", "Kto", "Czynność", "Pracownik", "Dokumenty", "Szczegóły"].join(";"),
    ...l.map((r) => [czasPl(r.at), r.kto, r.opis, r.osoby.map((o) => o.nazwa).join(", "), r.dokumenty.map((d) => d.nazwa).join(", "), r.szczegoly].map((x) => q(naz(String(x)))).join(";"))].join("\r\n");
}
/** What a person may set on a sub-part (the rest is the portal's: person, part, number). Only fields that came in. */
export function polaPodczesci(b: Any, czesc: string): { ok: true; pola: Any } | { ok: false; error: string } {
  const pola: Any = {}, uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if ("nazwa" in b) { const n = String(b.nazwa ?? "").replace(/\s+/g, " ").trim(); if (n.length > 200) return { ok: false, error: "Nazwa podczęści: najwyżej 200 znaków." }; pola.nazwa = n || null; }
  for (const k of ["data", "usun_od"]) if (k in b) { if (b[k] != null && b[k] !== "" && !dataWazna(b[k])) return { ok: false, error: "Nieprawidłowa data." }; pola[k] = b[k] || null; }
  if ("kara_id" in b) { if (czesc !== "E" && b.kara_id) return { ok: false, error: "Powiązanie z karą ma tylko kontrola (część E)." }; if (b.kara_id && !uuid.test(b.kara_id)) return { ok: false, error: "Nieprawidłowe żądanie." }; pola.kara_id = b.kara_id || null; }
  if ("postepowanie" in b) { if (czesc !== "E" && b.postepowanie) return { ok: false, error: "Postępowanie dotyczy kontroli (część E)." }; pola.postepowanie = b.postepowanie === true; }
  if ((czesc === "D" || czesc === "E") && "data" in b && !pola.data) return { ok: false, error: czesc === "D" ? "Wpisz datę ukarania — od niej liczy się rok do usunięcia." : "Wpisz datę kontroli — od niej liczy się rok do usunięcia." };
  return { ok: true, pola };
}
/** The day after "2026-11-28" (an inclusive "do" of a filter). */
export const dzienPo = (d: string) => new Date(Date.parse(d + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
/** Midnight in Warsaw of a day, as an instant ("2026-07-01" -> "2026-06-30T22:00:00.000Z"). */
export function polnocPl(d: string): string {
  for (const off of ["+01:00", "+02:00"]) {
    const t = new Date(d + "T00:00:00" + off);
    if (new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", hour: "2-digit", hourCycle: "h23" }).format(t) === "00") return t.toISOString();
  }
  return new Date(d + "T00:00:00+01:00").toISOString();
}
