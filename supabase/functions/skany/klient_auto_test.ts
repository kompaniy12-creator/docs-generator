// deno test -A supabase/functions/skany/klient_auto_test.ts
// Adding an employer from a scan: which NIP may be used, the form and address, one client per NIP even when two
// scans ask together, the day's cap, a register that does not know the firm or does not answer. Fictional firms only.
import { assert, assertEquals } from "jsr:@std/assert@1";
import * as K from "./klient_auto.ts";
import * as L from "./logic.ts";
import { wyciagJdg, wyciagKrs } from "../klienci-baza/logic.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const odczyt = (nip: string, o: Any = {}) => ({ pracodawca: { nazwa: "Firma Testowa", nip, krs: "" }, pewnosc: "wysoka", czytelny: "tak", ...o });

Deno.test("NIP z dokumentu: tylko poprawna suma kontrolna, pewny odczyt, nigdy NIP biura", () => {
  assertEquals(K.nipZDokumentu(odczyt("123-456-78-02")), "1234567802");
  assertEquals(K.nipZDokumentu(odczyt("1234567803")), null);           // checksum
  assertEquals(K.nipZDokumentu(odczyt("123456780")), null);            // too short
  assertEquals(K.nipZDokumentu(odczyt("1111111111")), null);           // all the same digit
  assertEquals(K.nipZDokumentu(odczyt(K.BIURO_NIP)), null);            // the office itself
  assertEquals(K.nipZDokumentu(odczyt("1234567802", { pewnosc: "niska" })), null);
  assertEquals(K.nipZDokumentu(odczyt("1234567802", { czytelny: "nie" })), null);
  assertEquals(K.nipZDokumentu({ pracodawca: null }), null);
});

Deno.test("NIP z nazwy: tylko gdy dokładnie jedna firma o tej nazwie", () => {
  const w = [{ nip: "1234567802", nazwa: "Przykładowa Firma Testowa Sp. z o.o." }, { nip: "1234567802", nazwa: "PRZYKŁADOWA FIRMA TESTOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ" },
    { nip: "4444444409", nazwa: "Druga Testowa" }, { nip: "6666666608", nazwa: "DRUGA TESTOWA" }, { nip: "1234567803", nazwa: "Zła Suma" }];
  assertEquals(K.nipZNazwy("Przykładowa Firma Testowa spółka z o.o.", w), "1234567802");
  assertEquals(K.nipZNazwy("Druga Testowa", w), null);   // two firms
  assertEquals(K.nipZNazwy("Zła Suma", w), null);        // invalid NIP
  assertEquals(K.nipZNazwy("Abc", w), null);             // too short to tell
});

Deno.test("forma i adres z rejestru tak, jak trzyma je Baza klientów", () => {
  assertEquals(K.formaNaListe("SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", "krs"), "spółka z o.o.");
  assertEquals(K.formaNaListe("Spółka komandytowo-akcyjna", "krs"), "spółka komandytowo-akcyjna");
  assertEquals(K.formaNaListe("osoba fizyczna prowadząca działalność", "ceidg"), "JDG");
  assertEquals(K.formaNaListe("Usługi Testowe Jan Fikcyjny", "mf"), "JDG");
  assertEquals(K.formaNaListe("Firma Testowa S.C.", "mf"), "spółka cywilna");
  assertEquals(K.formaNaListe("", "krs"), "");
  const krs = { found: true, nip: "1234567802", regon: "000000000", krs: "0000000001", nazwa: "PRZYKŁADOWA FIRMA TESTOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", forma: "Spółka Z Ograniczoną Odpowiedzialnością", adres: { ulica: "TESTOWA", nrDomu: "1", nrLokalu: "2", kodPocztowy: "00-001", miejscowosc: "WARSZAWA" } };
  assertEquals(K.daneKlienta(wyciagKrs(krs), "1234567802", "krs", krs), { nazwa: krs.nazwa, nip: "1234567802", forma: "spółka z o.o.", adres: "TESTOWA 1/2, 00-001 WARSZAWA", miasto: "Warszawa" });
  const j = wyciagJdg({ znaleziono: true, nazwa: "Usługi Testowe Jan Fikcyjny", adres: "ul. Próbna 2, 00-002 Kraków", forma: null });
  assertEquals(K.daneKlienta(j, "4444444409", "ceidg").miasto, "Kraków");
});

// ---------------------------------------------------------------- the I/O path against an in-memory base
function baza() {
  const T: Record<string, Any[]> = { klienci_baza: [], klienci_ze_skanow: [], klienci_rejestr: [], portal_klienci: [] };
  const L: Record<string, number> = {};
  let pytan = 0;
  const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
  const tick = () => new Promise((r) => setTimeout(r, 0)); // lets two calls interleave as two requests would
  const db = async (path: string, init: RequestInit = {}) => {
    await tick();
    const [tab, q] = path.split("?"), p = new URLSearchParams(q ?? ""), m = (init.method ?? "GET").toUpperCase();
    const nip = (p.get("nip") ?? p.get("id") ?? "").replace(/^eq\./, "");
    if (tab === "rpc/klienci_zapisz") {
      const b = JSON.parse(String(init.body));
      if (T.klienci_baza.some((x) => x.id === b.p_nowe_id)) return J({ message: "klient_istnieje" }, 400);
      T.klienci_baza.push({ id: b.p_nowe_id, nazwa: b.p_dane.nazwa }); T.portal_klienci.push({ id: b.p_nowe_id, kto: b.p_kto });
      return J(b.p_nowe_id);
    }
    const t = T[tab];
    if (m === "GET") return J(t.filter((x) => (x.nip ?? x.id) === nip));
    if (m === "POST") {
      const b = JSON.parse(String(init.body));
      if (tab === "klienci_ze_skanow" && t.some((x) => x.nip === b.nip)) return J([], 201); // ignore-duplicates: the claim is somebody else's
      t.push({ ...b }); return J([b], 201);
    }
    if (m === "PATCH") { for (const x of t.filter((x) => x.nip === nip)) Object.assign(x, JSON.parse(String(init.body))); return J([]); }
    if (m === "DELETE") { const st = (p.get("stan") ?? "").replace(/^(eq|in)\./, "").replace(/[()]/g, "").split(","); T[tab] = t.filter((x) => !(x.nip === nip && st.includes(x.stan))); return J([]); }
    throw new Error(m + " " + tab);
  };
  const rejestr = async (nip: string): Promise<K.ZRejestru> => {
    pytan++; await tick();
    if (nip === "9876543204") return { stan: "brak", powod: "brak w wykazie VAT" };
    if (nip === "3333333304") return { stan: "blad", blad: "MF: HTTP 503" };
    const j = { znaleziono: true, nazwa: "Firma " + nip, adres: "ul. Testowa 1, 00-001 Warszawa", forma: null };
    return { stan: "ok", rejestr: "mf", wyciag: wyciagJdg(j), dane: j };
  };
  const z: K.Zaleznosci = { db, rejestr, limit: (k, max) => { L[k] = (L[k] ?? 0) + 1; return Promise.resolve(L[k] <= max); } };
  return { T, z, pytan: () => pytan };
}
const ctx = { zrodlo_nip: "dokument" as const, maxDzien: 2 };

Deno.test("dwa skany naraz z tym samym nowym NIP: jeden klient, jedno zapytanie do rejestru", async () => {
  const b = baza();
  const [a, c] = await Promise.all([K.zalozKlienta("1234567802", ctx, b.z), K.zalozKlienta("1234567802", ctx, b.z)]);
  assertEquals([a.stan, c.stan].sort(), ["utworzony", "w_toku"]);
  assertEquals([b.T.klienci_baza.length, b.pytan()], [1, 1]);
  assert(b.T.portal_klienci[0].kto.startsWith("system: skany (dodany automatycznie ze skanów "));
  // afterwards the client simply exists
  assertEquals((await K.zalozKlienta("1234567802", ctx, b.z)).stan, "istnieje");
  assertEquals(b.pytan(), 1);
});

Deno.test("brak w rejestrze -> zapamiętane, rejestr nie odpowiada -> spróbuje ponownie; limit dzienny; zły NIP; podgląd nic nie zapisuje", async () => {
  const b = baza();
  const n = await K.zalozKlienta("9876543204", ctx, b.z);
  assertEquals([n.stan, (n as Any).powod], ["nie_znaleziono", "Pracodawca spoza bazy — nie znaleziono w rejestrze (NIP 9876543204)."]);
  assertEquals((await K.zalozKlienta("9876543204", ctx, b.z)).stan, "nie_znaleziono");
  assertEquals(b.pytan(), 1); // not asked again
  const e = await K.zalozKlienta("3333333304", ctx, b.z);
  assertEquals([e.stan, b.T.klienci_ze_skanow.some((x) => x.nip === "3333333304")], ["blad", false]); // the claim is released
  const l = await K.zalozKlienta("4444444409", ctx, b.z); // the third lookup of the day (cap 2)
  assertEquals(l.stan, "limit");
  assertEquals(b.T.klienci_baza.length, 0);
  assertEquals((await K.zalozKlienta("1234567803", ctx, b.z)).stan, "blad");
  const d = await K.zalozKlienta("6666666608", { ...ctx, dry: true }, b.z);
  assertEquals([d.stan, d.dane?.nazwa, b.T.klienci_baza.length, b.T.klienci_ze_skanow.some((x) => x.nip === "6666666608")], ["utworzony", "Firma 6666666608", 0, false]);
  // the office's NIP: only in a dry run
  assertEquals((await K.zalozKlienta(K.BIURO_NIP, ctx, b.z)).stan, "blad");
  assertEquals((await K.zalozKlienta(K.BIURO_NIP, { ...ctx, dry: true }, b.z)).stan, "utworzony");
  assertEquals(b.T.klienci_baza.length, 0);
});

Deno.test("biuro jako podmiot wewnętrzny: skan pracownika biura trafia do istniejącego wpisu biura, nic nie jest zakładane", async () => {
  const b = baza();
  b.T.klienci_baza.push({ id: K.BIURO_NIP, nip: K.BIURO_NIP, nazwa: "Biuro Testowe Sp. z o.o.", wewnetrzny: true });
  const w = await K.zalozKlienta(K.BIURO_NIP, ctx, b.z);
  assertEquals([w.stan, (w as Any).nazwa, b.pytan(), b.T.klienci_baza.length], ["istnieje", "Biuro Testowe Sp. z o.o.", 0, 1]);
  // the firm of the scan is found among the base's firms by the NIP on the paper — the auto-create path is never reached
  const kl = [{ nip: "1234567802", nazwa: "Firma Testowa" }, { nip: K.BIURO_NIP, nazwa: "Biuro Testowe Sp. z o.o." }];
  const z = L.znajdzFirme({ nazwa: "Biuro Testowe Sp. z o.o.", nip: K.BIURO_NIP }, null, kl);
  assertEquals([z.firma?.nip, z.firma?.zrodlo, z.nieznana], [K.BIURO_NIP, "nip", false]);
});

// ---------------------------------------------------------------- a client already kept without a NIP
Deno.test("klient bez NIP o tej samej nazwie: rozpoznanie po nazwie i kodzie pocztowym", () => {
  const w = [{ id: "nazwa:przykładowa budowa sp. o.o.", dane: { nazwa: "Przykładowa Budowa sp. o.o.", adres: "ul. Testowa 1/2, 00-001 Warszawa" } }, { id: "nazwa:usługi testowe fikcyjny jan", dane: { nazwa: "Usługi Testowe Fikcyjny Jan", adres: "Próbna 2, 00-002 Kraków" } }];
  const f = (nazwa: string, adres: string, l: Any[] = w) => K.bezNipPasujacy({ nazwa, adres }, l).stan;
  assertEquals(f("PRZYKŁADOWA BUDOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", "TESTOWA 1/2, 00-001 WARSZAWA"), "jest");
  assertEquals(f("USŁUGI TESTOWE JAN FIKCYJNY", "ul. Próbna 2, 00-002 Kraków"), "jest");          // the order of words
  assertEquals(f("PRZYKŁADOWA BUDOWA SP. Z O.O.", "INNA 5, 00-009 WARSZAWA"), "niepewny");        // another address
  assertEquals(f("PRZYKŁADOWA BUDOWA SP. Z O.O.", ""), "niepewny");
  assertEquals(f("PRZYKŁADOWA BUDOWA SP. Z O.O.", "TESTOWA 1/2, 00-001 WARSZAWA", [w[0], { ...w[0], id: "nazwa:drugi" }]), "niepewny"); // two such entries
  assertEquals(f("INNA FIRMA TESTOWA SP. Z O.O.", "TESTOWA 1/2, 00-001 WARSZAWA"), "brak");       // the same address only
  assertEquals(f("PRZYKŁADOWA BUDOWA SP. Z O.O.", "TESTOWA 1/2, 00-001 WARSZAWA", [{ ...w[0], id: "1234567802" }]), "brak"); // has a NIP
});
function zBezNip(wiersze: Any[], http = 200) {
  const b = baza(), zapisy: Any[] = [];
  const db: K.Zaleznosci["db"] = (path, init) => {
    if (path.startsWith("portal_klienci?id=like.")) return Promise.resolve(new Response(JSON.stringify(wiersze), { status: http }));
    if (path === "rpc/klienci_zapisz") zapisy.push(JSON.parse(String(init!.body)));
    return b.z.db(path, init);
  };
  return { ...b, zapisy, z: { ...b.z, db } };
}
Deno.test("klient bez NIP: dostaje NIP, jego grupa i opiekun zostają, drugi wpis nie powstaje", async () => {
  const b = zBezNip([{ id: "nazwa:firma 1234567802", dane: { nazwa: "Firma 1234567802", nip: "", adres: "ul. Testowa 1, 00-001 Warszawa", telegram: "-1001234567890", opiekun: "Testowa A.", email: "", forma: "", poz: 7 } }]);
  assertEquals((await K.zalozKlienta("1234567802", { ...ctx, dry: true }, b.z)).stan, "istnieje");
  assertEquals(b.zapisy.length, 0);
  assertEquals((await K.zalozKlienta("1234567802", ctx, b.z)).stan, "istnieje");
  const [s] = b.zapisy;
  assertEquals([b.zapisy.length, s.p_id, s.p_nowe_id, s.p_dane.nip, s.p_dane.telegram, s.p_dane.opiekun, s.p_dane.forma], [1, "nazwa:firma 1234567802", "1234567802", "1234567802", "-1001234567890", "Testowa A.", "JDG"]);
  const c = b.T.klienci_ze_skanow[0];
  assert(c.stan === "utworzony" && c.uzupelniono_at); // not "do ustalenia"
});
Deno.test("klient bez NIP: niepewne dopasowanie albo niedostępna baza — nic nie powstaje", async () => {
  const n = zBezNip([{ id: "nazwa:firma 1234567802", dane: { nazwa: "Firma 1234567802", adres: "ul. Inna 9, 00-009 Warszawa" } }]);
  const w = await K.zalozKlienta("1234567802", ctx, n.z);
  assert(w.stan === "blad" && w.powod.includes("bez NIP"));
  assertEquals([n.zapisy.length, n.T.klienci_ze_skanow[0].stan], [0, "odmowa"]);
  const e = zBezNip([], 500);
  assertEquals([(await K.zalozKlienta("1234567802", ctx, e.z)).stan, e.zapisy.length, e.T.klienci_ze_skanow.length], ["blad", 0, 0]);
});
