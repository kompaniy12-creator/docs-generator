// Raport skanowania — numbers only, free of any I/O (tests: raport_test.ts).
// Who scanned what and how much, what it cost (readings by the model), what HR did with it and how fast, per firm.
// The input rows come from akta_skany, akta_skany_log, akta_skany_koszty, akta_dokumenty and the completeness
// count; the output carries no worker data at all: no names, no PESEL, no file names (a file name often is a
// worker's name), no free text typed by HR (a rejection reason is reduced to its kind).
// Days and hours are Warsaw time.

// deno-lint-ignore no-explicit-any
type Any = any;

export const PRZERWA_SESJI_MIN = 20; // uploads closer than this belong to one sitting
export const KOLEJKA = ["do_przypisania", "do_podzialu", "nieczytelne", "do_konwersji", "blad"];
const DOBA = 86400000;

// ---------------------------------------------------------------- Warsaw time
const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
function czesci(ms: number) {
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  return p;
}
export const dzienW = (iso: string | number) => { const p = czesci(typeof iso === "number" ? iso : Date.parse(iso)); return `${p.year}-${p.month}-${p.day}`; };
export const godzinaW = (iso: string | number) => Number(czesci(typeof iso === "number" ? iso : Date.parse(iso)).hour);
/** The instant Warsaw midnight starts the given day (YYYY-MM-DD). */
export function polnocW(dzien: string): number {
  const [y, m, d] = dzien.split("-").map(Number);
  let t = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 2; i++) {
    const p = czesci(t), lokal = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour));
    t -= lokal - Date.UTC(y, m - 1, d);
  }
  return t;
}
export const dataOk = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + "T00:00:00Z"));
/** The period asked for -> what is allowed: at most 366 days, never reversed; defaults: the last 30 days. */
export function okres(od: unknown, do_: unknown, teraz = Date.now()): { od: string; do: string; start: number; koniec: number } {
  const dzis = dzienW(teraz);
  let d = dataOk(do_) && do_ <= dzis ? do_ : dzis;
  let o = dataOk(od) ? od : dzienW(polnocW(d) - 29 * DOBA);
  if (o > d) [o, d] = [d, o];
  if ((Date.parse(d) - Date.parse(o)) / DOBA > 365) o = dzienW(Date.parse(d + "T12:00:00Z") - 365 * DOBA);
  return { od: o, do: d, start: polnocW(o), koniec: polnocW(dzienW(Date.parse(d + "T12:00:00Z") + DOBA)) };
}

// ---------------------------------------------------------------- small helpers
const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
export function mediana(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const dodaj = (o: Record<string, number>, k: string, n = 1) => { o[k] = (o[k] ?? 0) + n; };
function grupa<T>(m: Map<string, T>, k: string, nowy: () => T): T { let v = m.get(k); if (!v) { v = nowy(); m.set(k, v); } return v; }

/** A rejection reason typed by HR -> its kind (the text itself never leaves the server). */
export function rodzajPowodu(powod: unknown): string {
  const t = String(powod ?? "").toLowerCase();
  if (!t.trim()) return "bez powodu";
  if (/duplik|podw[óo]jn|drugi raz|ju[żz] (jest|by[łl])|powt[óo]rz/.test(t)) return "duplikat";
  if (/pust/.test(t)) return "pusta strona";
  if (/nieczyt|niewyra[źz]n|rozmaz|nieostr|ciemn|prze[śs]wiet|uci[ęe]t|obci[ęe]t|krzyw|s[łl]ab/.test(t)) return "nieczytelny / zła jakość";
  if (/format|heic|tiff/.test(t)) return "zły format";
  if (/nie (ten|ta|to|nasz)|obc|inn[aey] (firm|osob)|nie dotyczy|z[łl]y dokument|b[łl][ęe]dn|pomy[łl]k|nie nale[żz]/.test(t)) return "zły dokument / nie ta firma";
  return "inny powód";
}

/** A firm's completeness from its card (kartaFirmy): required items present / required items, people without any scan. */
export function kompletnoscFirmy(osoby: Any[]): { osob: number; osob_bez_skanow: number; wymaganych: number; jest: number } {
  let wymaganych = 0, jest = 0, bez = 0;
  for (const o of osoby) {
    if (!o.dokumentow) { if (o.status !== "archiwum") bez++; continue; }
    for (const x of o.pozycje ?? []) if (x.poziom === "wymagany") { wymaganych++; if (x.stan === "jest" || x.stan === "konczy_sie") jest++; }
  }
  return { osob: osoby.length, osob_bez_skanow: bez, wymaganych, jest };
}

// ---------------------------------------------------------------- input
export type Skan = {
  id: string; created_at: string; link_id: string | null; link_nazwa: string | null; firma_hint: string | null; rozmiar: number; mime: string;
  status: string; decyzja: string | null; decyzja_przez: string | null; decyzja_at: string | null; powod: string | null; rodzic: string | null;
  stron: number | null; nip: string | null; firma: string | null;
};
export type Wpis = { at: string; skan_id: string | null; link_id: string | null; akcja: string; kto: string; info: Any };
export type Koszt = { at: string; zrodlo: string; skan_id: string | null; dokument_id: string | null; link_id: string | null; kto: string; powod: string; model: string; wejscie: number; wyjscie: number; usd: number | null; ok: boolean; odtworzone?: boolean };
export type Dane = {
  okres: { od: string; do: string; start: number; koniec: number };
  filtr: { link?: string | null; nip?: string | null };
  teraz: number;
  linki: { id: string; nazwa: string; created_at: string; expires_at: string; revoked_at: string | null }[];
  skany: Skan[];            // every scan created in the period, and every scan the period's log or costs refer to
  log: Wpis[];              // the period
  koszty: Koszt[];          // the period
  dokNip: Record<string, string | null>;   // akta_dokumenty id -> NIP, for the readings on the Akta page
  akta: { created_at: string; uploaded_by: string; sprawdzil: string | null; sprawdzono_at: string | null; nip: string | null; odczytany: boolean; ma_koszt: boolean }[]; // added on the Akta page in the period
  kolejka: { id: string; created_at: string; status: string; nip: string | null; link_id: string | null }[]; // open now, whatever the period
  klienci: { nip: string; nazwa: string; kadrowy: string | null }[];
  kompletnosc: { nip: string; firma: string; osob: number; osob_bez_skanow: number; wymaganych: number; jest: number }[]; // now
  historia: { dzien: string; nip: string; wymaganych: number; jest: number }[];
  ust: { ai_dzien: number; budzet_usd_dzien: number; kurs_usd_pln: number };
  dzis: { odczytow: number; usd: number };
};

// ---------------------------------------------------------------- the report
export function raport(d: Dane) {
  const { start, koniec } = d.okres, kurs = d.ust.kurs_usd_pln;
  const wOkresie = (iso: string) => { const t = Date.parse(iso); return t >= start && t < koniec; };
  const skan = new Map(d.skany.map((s) => [s.id, s]));
  const fl = d.filtr.link || null, fn = d.filtr.nip || null;
  const skanPasuje = (s: Skan | undefined) => !!s && (!fl || s.link_id === fl) && (!fn || s.nip === fn);
  const nazwaFirmy = new Map(d.klienci.map((k) => [k.nip, k.nazwa]));
  const firmaNazwa = (nip: string | null, zapas?: string | null) => nip ? (nazwaFirmy.get(nip) ?? zapas ?? nip) : "firma nieustalona";
  const nazwaLinku = new Map(d.linki.map((l) => [l.id, l.nazwa]));
  const linkNazwa = (id: string | null, zapas?: string | null) => id ? (nazwaLinku.get(id) ?? zapas ?? "link") : "strona Akta";

  // scans of the period: what was sent (the parts cut out by HR are not new uploads, but they have outcomes)
  const okresu = d.skany.filter((s) => wOkresie(s.created_at) && skanPasuje(s));
  const wyslane = okresu.filter((s) => !s.rodzic);

  // ---- per scanning person (link)
  type Os = Any;
  const osoby = new Map<string, Os>();
  const os = (id: string | null, zapas: string | null) => grupa(osoby, id ?? "-", () => ({
    link_id: id, nazwa: linkNazwa(id, zapas), plikow: 0, stron: 0, bez_liczby_stron: 0, bajtow: 0, duplikatow_przy_wysylce: 0, duplikatow_po_odczycie: 0,
    odmowy: {} as Record<string, number>, pierwszy: null as string | null, ostatni: null as string | null, dni: new Set<string>(), godziny: Array(24).fill(0),
    wyniki: { w_aktach_auto: 0, w_aktach_kadry: 0, czeka_na_odczyt: 0, do_przypisania: 0, do_podzialu: 0, nieczytelne: 0, zly_format: 0, blad_odczytu: 0, odrzucone_przez_kadry: 0, duplikat: 0, podzielone: 0 } as Record<string, number>,
    powody: {} as Record<string, number>, wskazane_firmy: {} as Record<string, number>, sesje: [] as Any[], usd: 0, odczytow: 0, czasy: [] as number[],
  }));
  if (fl) os(fl, null);
  const dzienne = new Map<string, Any>();
  for (const s of wyslane) {
    const o = os(s.link_id, s.link_nazwa);
    o.plikow++; o.bajtow += s.rozmiar || 0;
    if (s.stron) o.stron += s.stron; else o.bez_liczby_stron++;
    if (!o.pierwszy || s.created_at < o.pierwszy) o.pierwszy = s.created_at;
    if (!o.ostatni || s.created_at > o.ostatni) o.ostatni = s.created_at;
    const dz = dzienW(s.created_at);
    o.dni.add(dz); o.godziny[godzinaW(s.created_at)]++;
    o.czasy.push(Date.parse(s.created_at));
    if (s.firma_hint) dodaj(o.wskazane_firmy, s.firma_hint.replace(/\s+/g, " ").trim().slice(0, 80));
    const w = grupa(dzienne, dz + "|" + (s.link_id ?? "-"), () => ({ dzien: dz, osoba: o.nazwa, plikow: 0, stron: 0, mb: 0 }));
    w.plikow++; w.stron += s.stron ?? 0; w.mb += (s.rozmiar || 0) / 1048576;
  }
  // outcomes: every scan of the period, the parts included (a split original counts as "podzielone")
  const WYNIK: Record<string, string> = { nowy: "czeka_na_odczyt", analiza: "czeka_na_odczyt", wysylanie: "", do_przypisania: "do_przypisania", do_podzialu: "do_podzialu", nieczytelne: "nieczytelne", do_konwersji: "zly_format", blad: "blad_odczytu", duplikat: "duplikat", podzielony: "podzielone" };
  for (const s of okresu) {
    const o = os(s.link_id, s.link_nazwa);
    let k = WYNIK[s.status] ?? "";
    if (s.status === "przyjety") k = s.decyzja === "auto" ? "w_aktach_auto" : "w_aktach_kadry";
    if (s.status === "odrzucony") { k = "odrzucone_przez_kadry"; dodaj(o.powody, rodzajPowodu(s.powod)); }
    if (s.status === "duplikat") o.duplikatow_po_odczycie++;
    if (k) o.wyniki[k]++;
  }
  // refusals and duplicates the link was told about at once (no scan row exists for them)
  for (const w of d.log) {
    if (!w.link_id || (fl && w.link_id !== fl) || fn) continue;
    if (w.akcja === "odmowa") dodaj(os(w.link_id, null).odmowy, String(w.info?.kod ?? "inne"));
    if (w.akcja === "duplikat_przy_wysylce") os(w.link_id, null).duplikatow_przy_wysylce++;
  }
  // sittings: uploads of one link with gaps shorter than PRZERWA_SESJI_MIN
  const sesje: Any[] = [];
  for (const o of osoby.values()) {
    const t = (o.czasy as number[]).sort((a, b) => a - b);
    let cur: Any = null;
    for (const x of t) {
      if (!cur || x - cur.k > PRZERWA_SESJI_MIN * 60000) { cur = { p: x, k: x, n: 0 }; o.sesje.push(cur); }
      cur.k = x; cur.n++;
    }
    for (const s of o.sesje) {
      const min = (s.k - s.p) / 60000;
      sesje.push({ osoba: o.nazwa, dzien: dzienW(s.p), poczatek: new Date(s.p).toISOString(), koniec: new Date(s.k).toISOString(), minut: Math.round(min), plikow: s.n, plikow_na_godz: min >= 1 ? Math.round(s.n / (min / 60)) : null });
    }
  }

  // ---- AI cost
  const kosztPasuje = (k: Koszt) => {
    if (k.skan_id) return skanPasuje(skan.get(k.skan_id)) || (!fl && !fn);
    if (fl) return false; // a reading on the Akta page belongs to no link
    return !fn || d.dokNip[k.dokument_id ?? ""] === fn;
  };
  const koszty = d.koszty.filter((k) => wOkresie(k.at) && (!(fl || fn) || (k.skan_id ? skanPasuje(skan.get(k.skan_id)) : kosztPasuje(k))));
  const usdK = (k: Koszt) => k.usd ?? 0;
  const kDzien = new Map<string, Any>(), kOsoba = new Map<string, Any>(), kFirma = new Map<string, Any>(), kKto = new Map<string, Any>(), kSkan = new Map<string, Any>(), kModel = new Map<string, Any>();
  let bezCeny = 0, odtworzonych = 0;
  const pusty = () => ({ odczytow: 0, nieudanych: 0, wejscie: 0, wyjscie: 0, usd: 0 });
  const nalicz = (g: Any, k: Koszt) => { g.odczytow++; if (!k.ok) g.nieudanych++; g.wejscie += k.wejscie; g.wyjscie += k.wyjscie; g.usd += usdK(k); };
  for (const k of koszty) {
    if (k.usd == null) bezCeny++;
    if (k.odtworzone) odtworzonych++;
    const s = k.skan_id ? skan.get(k.skan_id) : undefined;
    nalicz(grupa(kDzien, dzienW(k.at), () => ({ dzien: dzienW(k.at), ...pusty() })), k);
    const ln = k.skan_id ? linkNazwa(s?.link_id ?? k.link_id, s?.link_nazwa) : "strona Akta (dodane przez kadry)";
    nalicz(grupa(kOsoba, ln, () => ({ osoba: ln, ...pusty() })), k);
    const nip = s ? s.nip : (d.dokNip[k.dokument_id ?? ""] ?? null);
    nalicz(grupa(kFirma, nip ?? "-", () => ({ nip, firma: firmaNazwa(nip, s?.firma), ...pusty() })), k);
    const kto = k.kto === "auto" ? "automatycznie (harmonogram)" : k.kto;
    const g = grupa(kKto, kto + "|" + k.powod, () => ({ kto, powod: k.powod, ...pusty() }));
    nalicz(g, k);
    nalicz(grupa(kModel, k.model, () => ({ model: k.model, ...pusty() })), k);
    if (k.skan_id || k.dokument_id) {
      const id = (k.skan_id ?? k.dokument_id)!;
      const x = grupa(kSkan, id, () => ({ dokument: id.slice(0, 8), zrodlo: k.skan_id ? "link" : "strona Akta", osoba: ln, firma: firmaNazwa(nip, s?.firma), wgrano: s?.created_at ?? null, stron: s?.stron ?? null, ...pusty() }));
      nalicz(x, k);
    }
    if (s) { const o = os(s.link_id, s.link_nazwa); o.usd += usdK(k); o.odczytow++; }
  }
  const zKurs = (g: Any) => ({ ...g, usd: r6(g.usd), pln: r4(g.usd * kurs) });
  const sumaUsd = koszty.reduce((a, k) => a + usdK(k), 0);
  const czytane = [...kSkan.values()];
  const naStrone = czytane.filter((x) => x.stron > 0);
  const stronCzytanych = naStrone.reduce((a, x) => a + x.stron, 0);
  const sredniOdczyt = koszty.length ? sumaUsd / koszty.length : 0;

  // ---- HR staff: decisions from the trail, the Akta page from akta_dokumenty
  type Kd = Any;
  const kadry = new Map<string, Kd>();
  const kd = (kto: string) => grupa(kadry, kto, () => ({
    kto, przyjete_propozycja: 0, poprawione: 0, przypisane_bez_propozycji: 0, przyjete_inne: 0, podzielone: 0, odrzucone: 0, przywrocone: 0, ponowne_odczyty: 0,
    karty_pracownika: 0, daty_do_rejestru: 0, akta_dodane: 0, akta_zatwierdzone: 0, decyzji: 0, czasy: [] as number[], pierwsza: null as string | null, ostatnia: null as string | null, usd_ponownych: 0,
  }));
  const kDni = new Map<string, Any>();
  for (const w of d.log) {
    if (!w.kto.includes("@") || !wOkresie(w.at)) continue;
    const s = w.skan_id ? skan.get(w.skan_id) : undefined;
    if ((fl || fn) && !skanPasuje(s)) continue;
    const o = kd(w.kto);
    let decyzja = false;
    if (w.akcja === "przyjeto" && w.info?.decyzja === "osoba") {
      decyzja = true;
      if (w.info?.bez_propozycji === true) o.przypisane_bez_propozycji++;
      else if (w.info?.zgodnie === true) o.przyjete_propozycja++;
      else if (w.info?.zgodnie === false) o.poprawione++;
      else o.przyjete_inne++;
    } else if (w.akcja === "odrzucono") { decyzja = true; o.odrzucone++; }
    else if (w.akcja === "podzielono") { decyzja = true; o.podzielone++; }
    else if (w.akcja === "przywrocono") o.przywrocone++;
    else if (w.akcja === "ponowny_odczyt") o.ponowne_odczyty++;
    else if (w.akcja === "karta_pracownika") o.karty_pracownika++;
    else if (w.akcja === "data_do_rejestru") o.daty_do_rejestru++;
    else continue;
    if (decyzja) {
      o.decyzji++;
      if (s) o.czasy.push((Date.parse(w.at) - Date.parse(s.created_at)) / 3600000);
      const dz = dzienW(w.at);
      grupa(kDni, dz + "|" + w.kto, () => ({ dzien: dz, kto: w.kto, decyzji: 0 })).decyzji++;
    }
    if (!o.pierwsza || w.at < o.pierwsza) o.pierwsza = w.at;
    if (!o.ostatnia || w.at > o.ostatnia) o.ostatnia = w.at;
  }
  if (!fl) {
    for (const a of d.akta) {
      if (fn && a.nip !== fn) continue;
      if (a.uploaded_by && a.uploaded_by.includes("@") && wOkresie(a.created_at)) kd(a.uploaded_by).akta_dodane++;
      if (a.sprawdzil && a.sprawdzono_at && wOkresie(a.sprawdzono_at)) kd(a.sprawdzil).akta_zatwierdzone++;
    }
  }
  for (const k of koszty) if (k.kto.includes("@")) kd(k.kto).usd_ponownych += usdK(k);

  // ---- what the automations did, beside the same work done by hand (splits; dates written into the Rejestr:
  // when a scan was filed, by the one-off catch-up, and by the button on the completeness card)
  const automaty = { podzialy_auto: 0, podzialy_recznie: 0, daty_do_rejestru_auto: 0, daty_do_rejestru_zalegle: 0, daty_do_rejestru_recznie: 0 };
  for (const w of d.log) {
    if (!wOkresie(w.at)) continue;
    if ((fl || fn) && !skanPasuje(w.skan_id ? skan.get(w.skan_id) : undefined)) continue;
    if (w.akcja === "podzielono") automaty[w.info?.auto === true ? "podzialy_auto" : "podzialy_recznie"]++;
    else if (w.akcja === "data_do_rejestru_auto") automaty[w.info?.przyczyna === "zaleglosci" ? "daty_do_rejestru_zalegle" : "daty_do_rejestru_auto"]++;
    else if (w.akcja === "data_do_rejestru") automaty.daty_do_rejestru_recznie++;
  }

  // ---- who is behind: what waits now, by the HR officer of the firm (klienci_baza.kadrowy)
  const kadrowy = new Map(d.klienci.map((k) => [k.nip, String(k.kadrowy ?? "").trim()]));
  const zal = new Map<string, Any>();
  const wiek = { do_24h: 0, od_1_do_3_dni: 0, ponad_3_dni: 0 };
  let czekaNaOdczyt = 0;
  for (const q of d.kolejka) {
    if ((fl && q.link_id !== fl) || (fn && q.nip !== fn)) continue;
    if (q.status === "nowy" || q.status === "analiza") { czekaNaOdczyt++; continue; }
    if (!KOLEJKA.includes(q.status)) continue;
    const h = (d.teraz - Date.parse(q.created_at)) / 3600000;
    if (h < 24) wiek.do_24h++; else if (h < 72) wiek.od_1_do_3_dni++; else wiek.ponad_3_dni++;
    const kto = (q.nip && kadrowy.get(q.nip)) || (q.nip ? "firma bez osoby z kadr" : "firma nieustalona");
    const g = grupa(zal, kto, () => ({ kadrowy: kto, firm: new Set<string>(), czeka: 0, wieki: [] as number[] }));
    g.czeka++; g.wieki.push(h); if (q.nip) g.firm.add(q.nip);
  }

  // ---- clients added automatically from scans (the trail, actor "system")
  const kaDni = new Map<string, Any>(), kaOs = new Map<string, Any>();
  for (const w of d.log) {
    if (w.kto !== "system" || !wOkresie(w.at) || (w.akcja !== "klient_utworzony" && w.akcja !== "klient_nie_dodany")) continue;
    if (fl && w.link_id !== fl) continue;
    if (fn && w.info?.nip !== fn) continue;
    const dz = dzienW(w.at), ut = w.akcja === "klient_utworzony";
    const g = grupa(kaDni, dz, () => ({ dzien: dz, dodane: 0, nie_dodane: 0 }));
    if (ut) g.dodane++; else g.nie_dodane++;
    const n = linkNazwa(w.link_id), o = grupa(kaOs, n, () => ({ osoba: n, dodane: 0, nie_dodane: 0 }));
    if (ut) o.dodane++; else o.nie_dodane++;
  }

  // ---- per firm
  const firmy = new Map<string, Any>();
  const fm = (nip: string | null, nazwa?: string | null) => grupa(firmy, nip ?? "-", () => ({ nip, firma: firmaNazwa(nip, nazwa), otrzymane: 0, stron: 0, w_aktach: 0, czeka: 0, odrzucone_duplikaty: 0, usd: 0, kompletnosc_proc: null as number | null, osob: null as number | null, osob_bez_skanow: null as number | null, trend: [] as Any[] }));
  for (const s of okresu) {
    const f = fm(s.nip, s.firma);
    if (!s.rodzic) { f.otrzymane++; f.stron += s.stron ?? 0; }
    if (s.status === "przyjety") f.w_aktach++;
    else if (KOLEJKA.includes(s.status) || s.status === "nowy" || s.status === "analiza") f.czeka++;
    else if (s.status === "odrzucony" || s.status === "duplikat") f.odrzucone_duplikaty++;
  }
  for (const g of kFirma.values()) fm(g.nip, g.firma).usd += g.usd;
  for (const k of d.kompletnosc) {
    if (fn && k.nip !== fn) continue;
    if (fl && !firmy.has(k.nip)) continue;
    const f = fm(k.nip, k.firma);
    Object.assign(f, { kompletnosc_proc: k.wymaganych ? Math.round(k.jest / k.wymaganych * 1000) / 10 : null, osob: k.osob, osob_bez_skanow: k.osob_bez_skanow });
  }
  for (const h of d.historia) {
    const f = firmy.get(h.nip);
    if (f && h.dzien >= d.okres.od && h.dzien <= d.okres.do) f.trend.push({ dzien: h.dzien, proc: h.wymaganych ? Math.round(h.jest / h.wymaganych * 1000) / 10 : null });
  }

  // ---- out
  const lista = [...osoby.values()].filter((o) => o.plikow || o.odczytow || Object.keys(o.odmowy).length || o.duplikatow_przy_wysylce || o.link_id === fl).map((o) => {
    const ses = o.sesje as Any[], min = ses.reduce((a: number, s: Any) => a + (s.k - s.p) / 60000, 0), dlugie = ses.filter((s: Any) => s.k - s.p >= 60000);
    const zamk = o.wyniki.w_aktach_auto + o.wyniki.w_aktach_kadry + o.wyniki.odrzucone_przez_kadry + o.wyniki.nieczytelne + o.wyniki.zly_format + o.wyniki.do_przypisania + o.wyniki.do_podzialu + o.wyniki.blad_odczytu;
    const l = d.linki.find((x) => x.id === o.link_id);
    return {
      link_id: o.link_id, osoba: o.nazwa, link: l ? (l.revoked_at ? "wyłączony" : Date.parse(l.expires_at) < d.teraz ? "wygasł" : "aktywny") : null,
      plikow: o.plikow, stron: o.stron, plikow_bez_liczby_stron: o.bez_liczby_stron, mb: r2(o.bajtow / 1048576),
      duplikatow: o.duplikatow_przy_wysylce + o.duplikatow_po_odczycie, duplikatow_przy_wysylce: o.duplikatow_przy_wysylce, duplikatow_po_odczycie: o.duplikatow_po_odczycie,
      odmowy: o.odmowy, odmow: Object.values(o.odmowy as Record<string, number>).reduce((a, b) => a + b, 0),
      pierwszy: o.pierwszy, ostatni: o.ostatni, dni_aktywnych: o.dni.size, godziny: o.godziny,
      sesji: ses.length, minut_w_sesjach: Math.round(min),
      plikow_na_godz: dlugie.length ? Math.round(dlugie.reduce((a: number, s: Any) => a + s.n, 0) / (dlugie.reduce((a: number, s: Any) => a + (s.k - s.p), 0) / 3600000)) : null,
      wyniki: o.wyniki, odrzucone_powody: o.powody,
      // quality: of the files that got an outcome, how many went to the files untouched and how many were unusable
      jakosc: zamk ? { auto_proc: Math.round(o.wyniki.w_aktach_auto / zamk * 1000) / 10, nieuzyteczne_proc: Math.round((o.wyniki.nieczytelne + o.wyniki.zly_format + o.wyniki.odrzucone_przez_kadry) / zamk * 1000) / 10 } : null,
      wskazane_firmy: Object.entries(o.wskazane_firmy as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([nazwa, n]) => ({ nazwa, plikow: n })),
      odczytow: o.odczytow, usd: r6(o.usd), pln: r4(o.usd * kurs),
    };
  }).sort((a, b) => b.plikow - a.plikow || a.osoba.localeCompare(b.osoba, "pl"));

  const uwagi: string[] = [];
  if (odtworzonych) uwagi.push(`${odtworzonych} odczyt(ów) sprzed uruchomienia licznika kosztów odtworzono z tokenów zapisanych przy skanie (tylko ostatni udany odczyt skanu; wcześniejsze nieudane próby nie są znane).`);
  if (bezCeny) uwagi.push(`${bezCeny} odczyt(ów) modelem bez ceny w cenniku portalu — liczone tokeny, koszt 0.`);
  const bezKosztu = d.akta.filter((a) => a.odczytany && !a.ma_koszt && wOkresie(a.created_at)).length;
  if (bezKosztu && !fl) uwagi.push(`${bezKosztu} dokument(ów) ze strony Akta odczytano przed uruchomieniem licznika kosztów — brak danych o ich koszcie.`);
  const bezStron = lista.reduce((a, o) => a + o.plikow_bez_liczby_stron, 0);
  if (bezStron) uwagi.push(`${bezStron} plik(ów) bez liczby stron (jeszcze nieodczytane albo PDF, w którym stron nie da się policzyć bez odczytu).`);

  return {
    okres: { od: d.okres.od, do: d.okres.do }, filtr: { link: fl, nip: fn }, kurs_usd_pln: kurs, wygenerowano: new Date(d.teraz).toISOString(),
    podsumowanie: {
      plikow: wyslane.length, stron: wyslane.reduce((a, s) => a + (s.stron ?? 0), 0), mb: r2(wyslane.reduce((a, s) => a + (s.rozmiar || 0), 0) / 1048576),
      w_aktach_auto: okresu.filter((s) => s.status === "przyjety" && s.decyzja === "auto").length, w_aktach_kadry: okresu.filter((s) => s.status === "przyjety" && s.decyzja !== "auto").length,
      czeka_na_kadry: okresu.filter((s) => KOLEJKA.includes(s.status)).length, odczytow: koszty.length, usd: r6(sumaUsd), pln: r4(sumaUsd * kurs),
    },
    osoby: lista,
    dzienne: [...dzienne.values()].map((x) => ({ ...x, mb: r2(x.mb) })).sort((a, b) => a.dzien.localeCompare(b.dzien) || a.osoba.localeCompare(b.osoba, "pl")),
    sesje: sesje.sort((a, b) => a.poczatek.localeCompare(b.poczatek)),
    koszty: {
      dzienne: [...kDzien.values()].map(zKurs).sort((a, b) => a.dzien.localeCompare(b.dzien)),
      wg_osob: [...kOsoba.values()].map(zKurs).sort((a, b) => b.usd - a.usd),
      wg_firm: [...kFirma.values()].map(zKurs).sort((a, b) => b.usd - a.usd),
      wg_zlecajacych: [...kKto.values()].map(zKurs).sort((a, b) => b.usd - a.usd),
      wg_modeli: [...kModel.values()].map(zKurs),
      dokumenty: czytane.map(zKurs).sort((a, b) => b.usd - a.usd).slice(0, 100),
      srednio_na_odczyt_usd: r6(sredniOdczyt),
      srednio_na_skan_usd: czytane.length ? r6(sumaUsd / czytane.length) : null,
      srednio_na_strone_usd: stronCzytanych ? r6(naStrone.reduce((a, x) => a + x.usd, 0) / stronCzytanych) : null,
      limity: {
        odczytow_dzis: d.dzis.odczytow, limit_odczytow: d.ust.ai_dzien, usd_dzis: r6(d.dzis.usd), pln_dzis: r4(d.dzis.usd * kurs), budzet_usd_dzien: d.ust.budzet_usd_dzien || null,
        // what a full day at the count cap would cost at the period's average reading
        pelny_dzien_usd: sredniOdczyt ? r2(sredniOdczyt * d.ust.ai_dzien) : null, pelny_dzien_pln: sredniOdczyt ? r2(sredniOdczyt * d.ust.ai_dzien * kurs) : null,
      },
    },
    kadry: [...kadry.values()].map((o) => {
      const { czasy, ...rest } = o;
      return { ...rest, usd_ponownych: r6(o.usd_ponownych), mediana_czekania_h: czasy.length ? Math.round(mediana(czasy)! * 10) / 10 : null };
    }).sort((a, b) => b.decyzji - a.decyzji || a.kto.localeCompare(b.kto)),
    kadry_dzienne: [...kDni.values()].sort((a, b) => a.dzien.localeCompare(b.dzien) || a.kto.localeCompare(b.kto)),
    zaleglosci: {
      wiek, czeka_na_odczyt: czekaNaOdczyt,
      wg_kadrowych: [...zal.values()].map((g) => ({ kadrowy: g.kadrowy, firm: g.firm.size, czeka: g.czeka, najstarszy_h: Math.round(Math.max(...g.wieki)), mediana_h: Math.round(mediana(g.wieki)!) })).sort((a, b) => b.najstarszy_h - a.najstarszy_h),
    },
    firmy: [...firmy.values()].map((f) => ({ ...f, usd: r6(f.usd), pln: r4(f.usd * kurs), trend: f.trend.sort((a: Any, b: Any) => a.dzien.localeCompare(b.dzien)) }))
      .sort((a, b) => b.otrzymane - a.otrzymane || String(a.firma).localeCompare(String(b.firma), "pl")),
    automaty,
    klienci_auto: { dzienne: [...kaDni.values()].sort((a, b) => a.dzien.localeCompare(b.dzien)), wg_osob: [...kaOs.values()].sort((a, b) => b.dodane - a.dodane), dodane: [...kaDni.values()].reduce((a, g) => a + g.dodane, 0) },
    uwagi,
  };
}
