// deno test -A supabase/functions/zadania/skany_test.ts
// Signed scans: schedule with holidays, stop conditions, matching replies, the switch, no double send.
// Fictional firms, workers and addresses only; the database and the mail server are in memory.
import { assert, assertEquals } from "jsr:@std/assert@1";
import "./ksieg-terminy.js";
import {
  adresyKompletu, dodajRobocze, idsKompletu, odpowiedzZeSkanami, ostatniaWysylka, planPrzypomnienia, PRZYPOMNIENIA_MAX, skanyKrok, tekstPrzypomnienia,
  toSkan, type Wiadomosc, zadanieSkanow,
} from "./skany.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const MID = "<komplet-1@td-group.pl>", MID0 = "<komplet-0@td-group.pl>";
const wys = (at: string, mid = MID, email = "kadry@firma-alfa.example") => ({ at, by: "hr@td.example", email, telegram: false, message_id: mid, temat: "Dokumenty do podpisu — Jan Testowy" });
const row = (payload: Any, status = "wyslane", id = "11111111-0000-4000-8000-000000000001") =>
  ({ id, worker_name: "Jan Testowy", status, payload: { z_nazwa: "Alfa Testowa Sp. z o.o.", z_nip: "5260001246", ...payload } });
const czysty = (v: unknown, max: number) => String(v ?? "").slice(0, max);
// Thursday 3.12.2026, 10:00 Warsaw
const SEND = "2026-12-03T09:00:00Z";

Deno.test("dni robocze: weekend i święta (Wigilia, Boże Narodzenie) są pomijane", () => {
  assertEquals(dodajRobocze("2026-12-03", 2), "2026-12-07");   // czw -> pon
  assertEquals(dodajRobocze("2026-12-23", 2), "2026-12-29");   // 24, 25, 26, 27 wolne
  assertEquals(dodajRobocze("2026-12-31", 1), "2027-01-04");   // 1.01 święto, weekend
  assertEquals(dodajRobocze("2026-12-04", 3), "2026-12-09");
});

Deno.test("harmonogram: 2 dni robocze, potem co 3, najwyżej 4", () => {
  const p: Any = { wyslano: [wys(SEND)] };
  assertEquals(planPrzypomnienia(row(p), "2026-12-04"), { powod: "za_wczesnie" });
  const r1 = planPrzypomnienia(row(p), "2026-12-07") as Any;
  assertEquals(r1.n, 1);
  assertEquals(r1.wysylka.message_id, MID);
  const po1 = { ...p, przypomnienia_skany: [{ at: "2026-12-07T05:30:00Z", n: 1, do: "x", komplet: MID, wynik: "ok" }] };
  assertEquals(planPrzypomnienia(row(po1), "2026-12-07"), { powod: "dzis" });
  assertEquals(planPrzypomnienia(row(po1), "2026-12-09"), { powod: "za_wczesnie" });
  assertEquals((planPrzypomnienia(row(po1), "2026-12-10") as Any).n, 2);
  // a missed run: the next one goes later, never two at once
  assertEquals((planPrzypomnienia(row(po1), "2026-12-15") as Any).n, 2);
  const cztery = { ...p, przypomnienia_skany: [1, 2, 3, 4].map((n) => ({ at: `2026-12-0${n}T05:30:00Z`, n, do: "x", komplet: MID, wynik: "ok" })) };
  assertEquals(PRZYPOMNIENIA_MAX, 4);
  assertEquals(planPrzypomnienia(row(cztery), "2026-12-30"), { powod: "limit" });
  // weekend and a holiday: nothing goes out
  assertEquals(planPrzypomnienia(row(p), "2026-12-12"), { powod: "dzien_wolny" });
  assertEquals(planPrzypomnienia(row(p), "2026-12-24"), { powod: "dzien_wolny" });
});

Deno.test("harmonogram: warunki zatrzymania", () => {
  const p: Any = { wyslano: [wys(SEND)] };
  assertEquals(planPrzypomnienia(row({ ...p, skany_wplynely: { at: SEND } }), "2026-12-07"), { powod: "skany" });
  assertEquals(planPrzypomnienia(row({ ...p, przypomnienia_stop: { at: SEND, by: "hr@td.example" } }), "2026-12-07"), { powod: "wstrzymane" });
  assertEquals(planPrzypomnienia(row(p, "zatrudniony"), "2026-12-07"), { powod: "status" });
  assertEquals(planPrzypomnienia(row(p, "sprawdzone"), "2026-12-07"), { powod: "status" });
  // Telegram only / a send logged before Message-IDs were kept: no thread to answer
  assertEquals(planPrzypomnienia(row({ wyslano: [{ at: SEND, email: null, telegram: true }] }), "2026-12-07"), { powod: "brak_maila" });
  assertEquals(planPrzypomnienia(row({ wyslano: [{ at: SEND, email: "a@b.example", telegram: false }] }), "2026-12-07"), { powod: "brak_maila" });
  const bledy = { ...p, przypomnienia_skany: [1, 2, 3].map((d) => ({ at: `2026-12-0${d + 4}T05:30:00Z`, n: 1, do: "x", komplet: MID, wynik: "blad" })) };
  assertEquals(planPrzypomnienia(row(bledy), "2026-12-10"), { powod: "bledy" });
  // a new komplet mail starts its own count: reminders of the old one do not count
  const nowy = { wyslano: [wys("2026-11-20T09:00:00Z", MID0), wys(SEND)], przypomnienia_skany: [1, 2, 3, 4].map((n) => ({ at: "2026-11-25T05:30:00Z", n, do: "x", komplet: MID0, wynik: "ok" })) };
  assertEquals((planPrzypomnienia(row(nowy), "2026-12-07") as Any).n, 1);
  assertEquals(ostatniaWysylka(nowy)?.message_id, MID);
  assertEquals(idsKompletu(nowy), [MID0, MID]);
  // the komplet generated again after the first mail: only mails of the new file count (scans of the old file never do)
  assertEquals(idsKompletu({ ...nowy, komplet: { at: "2026-12-01T09:00:00Z" } }), [MID]);
  assertEquals(ostatniaWysylka({ wyslano: [wys(SEND)], komplet: { at: "2026-12-04T09:00:00Z" } }), null);
  assertEquals(adresyKompletu({ wyslano: [wys(SEND, MID, "Kadry@Firma-Alfa.example")] }), ["kadry@firma-alfa.example"]);
  // an address that is a list or carries a header never becomes a recipient
  assertEquals(ostatniaWysylka({ wyslano: [wys(SEND, MID, "a@x.example, b@y.example")] }), null);
  assertEquals(ostatniaWysylka({ wyslano: [wys(SEND, MID, "a@x.example\r\nBcc: b@y.example")] }), null);
});

const A = ["kadry@firma-alfa.example"];
const msg = (o: Partial<Wiadomosc>): Wiadomosc => ({ id: crypto.randomUUID(), message_id: `<${crypto.randomUUID()}@poczta.example>`, odwolania: [], od_adres: "kadry@firma-alfa.example", data: "2026-12-05T10:00:00Z", created_at: "2026-12-05T10:00:01Z", zalaczniki: [], flagi: {}, ...o });
const PDF = { nazwa: "skan.pdf", typ: "application/pdf", rozmiar: 300000 };

Deno.test("odpowiedź ze skanami: po In-Reply-To / References, tylko z załącznikiem-skanem", () => {
  assert(toSkan(PDF));
  assert(toSkan({ nazwa: "IMG_0001.JPG", typ: "image/jpeg", rozmiar: 900000 }));
  assert(!toSkan({ nazwa: "logo.png", typ: "image/png", rozmiar: 8000 }));        // a logo in a signature
  assert(!toSkan({ nazwa: "notatka.txt", typ: "text/plain", rozmiar: 900 }));
  const bezZal = msg({ odwolania: [MID] });
  const logo = msg({ odwolania: [MID], zalaczniki: [{ nazwa: "logo.png", typ: "image/png", rozmiar: 5000 }] });
  const obcy = msg({ odwolania: ["<inny@x.example>"], zalaczniki: [PDF] });
  const wlasna = msg({ odwolania: [MID], zalaczniki: [PDF], od_adres: "kadry@td-group.pl" });
  const auto = msg({ odwolania: [MID], zalaczniki: [PDF], flagi: { auto: true } });
  const kopia = msg({ message_id: MID, zalaczniki: [PDF] });                     // our own Bcc copy of the komplet
  assertEquals(odpowiedzZeSkanami([bezZal, logo, obcy, wlasna, auto, kopia], [MID], A), null);
  const pozna = msg({ odwolania: ["<a@x>", MID], zalaczniki: [PDF, PDF], data: "2026-12-08T10:00:00Z" });
  const wczesna = msg({ odwolania: [MID0], zalaczniki: [PDF], data: "2026-12-06T10:00:00Z" });   // In-Reply-To an older komplet
  const hit = odpowiedzZeSkanami([pozna, wczesna, bezZal], [MID0, MID], A);
  assertEquals(hit?.wiadomosc.id, wczesna.id);
  assertEquals(odpowiedzZeSkanami([pozna], [MID], A)?.zalaczniki, 2);
  // someone outside the thread with the Message-ID: another domain, a DMARC failure or a list never count
  assertEquals(odpowiedzZeSkanami([msg({ odwolania: [MID], zalaczniki: [PDF], od_adres: "obcy@inna-firma.example" })], [MID], A), null);
  assertEquals(odpowiedzZeSkanami([msg({ odwolania: [MID], zalaczniki: [PDF], flagi: { podejrzany: true } })], [MID], A), null);
  assertEquals(odpowiedzZeSkanami([msg({ odwolania: [MID], zalaczniki: [PDF], flagi: { lista: true } })], [MID], A), null);
  assertEquals(odpowiedzZeSkanami([msg({ odwolania: [MID], zalaczniki: [PDF] })], [MID], []), null);
  // another person of the same firm: counted
  assert(odpowiedzZeSkanami([msg({ odwolania: [MID], zalaczniki: [PDF], od_adres: "Szef@Firma-Alfa.example" })], [MID], A));
});

Deno.test("treść przypomnienia: odpowiedź w wątku, wzmianka o potwierdzeniu tylko gdy jest", () => {
  const w = ostatniaWysylka({ wyslano: [wys(SEND)] })!;
  const a = tekstPrzypomnienia("Jan Testowy", "Alfa Testowa Sp. z o.o.", w, 1, false);
  assertEquals(a.subject, "Re: Dokumenty do podpisu — Jan Testowy");
  assert(a.text.includes("03.12.2026") && a.text.includes("kadry@firma-alfa.example") && a.text.includes("w odpowiedzi na tę wiadomość"));
  assert(!a.text.includes("formularzu") && !a.text.includes("ostatnie"));
  assertEquals(tekstPrzypomnienia("J", "", { ...w, temat: "Dokumenty\r\nBcc: x@y.example" }, 1, false).subject, "Re: Dokumenty Bcc: x@y.example");
  const b = tekstPrzypomnienia("Jan Testowy", "", w, 4, true);
  assert(b.text.includes("W formularzu zgłoszenia potwierdzili Państwo") && b.text.includes("To ostatnie automatyczne przypomnienie."));
});

Deno.test("zadanie dla kadr: czekamy / skany wpłynęły; bez nazwiska w tytule", () => {
  const p: Any = { wyslano: [wys(SEND)] };
  assertEquals(zadanieSkanow(row(p), "2026-12-04", czysty), null);
  const z = zadanieSkanow(row({ ...p, przypomnienia_skany: [{ at: "2026-12-07T05:30:00Z", n: 1, do: "x", komplet: MID, wynik: "ok" }] }), "2026-12-08", czysty)!;
  assertEquals(z.klucz, "skany:11111111-0000-4000-8000-000000000001");
  assertEquals(z.tytul, "Klient nie odesłał podpisanych skanów — Alfa Testowa Sp. z o.o., wysłano 03.12, przypomnień: 1");
  assert(!z.tytul.includes("Jan") && z.opis.includes("Pracownik: Jan Testowy") && z.opis.includes("07.12.2026"));
  assertEquals(z.nip, "5260001246");
  assertEquals(z.link, "zatrudnienie.html#z=11111111-0000-4000-8000-000000000001");
  const s = zadanieSkanow(row({ ...p, skany_wplynely: { at: "2026-12-08T10:00:00Z", wiadomosc: "x", zalaczniki: 2 } }), "2026-12-09", czysty)!;
  assertEquals(s.klucz, "skany:11111111-0000-4000-8000-000000000001:wplynely");
  assertEquals(s.tytul, "Skany wpłynęły — sprawdź i oznacz jako podpisane — Alfa Testowa Sp. z o.o.");
  assertEquals(zadanieSkanow(row(p, "zatrudniony"), "2026-12-09", czysty), null);
});

// ---------------------------------------------------------------- the step against an in-memory database
function baza(o: { wlaczone?: boolean; poczta?: Wiadomosc[]; rows: Any[]; zakonczony?: string; rejestr?: Any[]; bazaBlad?: boolean }) {
  const powiad: Any[] = [], wywolania: string[] = [], wyslane: Any[] = [];
  const odp = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status }));
  const db = (path: string, init: RequestInit = {}): Promise<Response> => {
    wywolania.push((init.method ?? "GET") + " " + path.split("?")[0]);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (path.startsWith("portal_ustawienia")) return odp(o.wlaczone === undefined ? [] : [{ value: { wlaczone: o.wlaczone } }]);
    if (path.startsWith("klienci_baza")) return o.bazaBlad ? odp({}, 500) : odp(o.zakonczony ? [{ nip: o.zakonczony }] : []);
    if (path.startsWith("maile_wyslane")) {
      // the registry of the mails really sent (default: every logged e-mail send of the rows, as wyslij-komplet records it)
      const mid = decodeURIComponent(/message_id=eq\.([^&]+)/.exec(path)![1]), zg = decodeURIComponent(/zgloszenia=cs\.([^&]+)/.exec(path)![1]).slice(1, -1);
      assert(/funkcja=eq\.wyslij-komplet&rodzaj=eq\.komplet&wynik=eq\.ok/.test(path));
      const rej = o.rejestr ?? o.rows.flatMap((r) => (r.payload.wyslano ?? []).map((w: Any) => ({ message_id: w.message_id, zgloszenia: [r.id], do_adresy: [w.email], temat: w.temat })));
      return odp(rej.filter((x) => x.message_id === mid && x.zgloszenia.includes(zg)).slice(0, 1));
    }
    if (path.startsWith("poczta_wiadomosci")) {
      const ids = decodeURIComponent(/odwolania=ov\.([^&]+)/.exec(path)![1]).slice(1, -1).split(",").map((x) => x.slice(1, -1));
      return odp((o.poczta ?? []).filter((m) => m.odwolania.some((x) => ids.includes(x))));
    }
    if (path.startsWith("rpc/zatrudnienie_payload_zmien")) {
      const r = o.rows.find((x) => x.id === body.p_id)!;
      for (const [k, v] of Object.entries(body.p_oczekiwane as Any)) {
        if (JSON.stringify(r.payload[k] ?? null) !== JSON.stringify(v ?? null)) return odp({ ok: false, powod: "konflikt", konflikt: { [k]: r.payload[k] ?? null } });
      }
      r.payload = { ...r.payload, ...body.p_zmiany };
      return odp({ ok: true, payload: structuredClone(r.payload) });
    }
    if (path.startsWith("portal_powiadomienia") && init.method === "POST") {
      const dup = powiad.some((x) => x.status === "ok" && x.worker_id === body.worker_id && x.doc_key === body.doc_key && x.doc_date === body.doc_date && x.prog === body.prog);
      if (dup) return odp([], 201);
      const x = { ...body, id: crypto.randomUUID() };
      powiad.push(x);
      return odp([{ id: x.id }], 201);
    }
    if (path.startsWith("portal_powiadomienia") && init.method === "PATCH") {
      const id = /id=eq\.([^&]+)/.exec(path)![1];
      Object.assign(powiad.find((x) => x.id === id), body);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    throw new Error("nieoczekiwane zapytanie: " + path);
  };
  return { db, powiad, wywolania, wyslane };
}
const kopie = (rows: Any[]) => rows.map((r) => structuredClone(r));

Deno.test("krok: przełącznik wyłączony — nic nie wychodzi, liczy tylko, co by wyszło", async () => {
  const rows = [row({ wyslano: [wys(SEND)], potw_skany: "2026-12-01T08:00:00Z" })];
  for (const wlaczone of [undefined, false]) {
    const r = kopie(rows), b = baza({ rows: r, wlaczone });
    const info = await skanyKrok({ db: b.db, wyslij: () => { throw new Error("nie wolno wysyłać"); }, teraz: () => new Date("2026-12-07T05:25:00Z") }, r, "2026-12-07", false);
    assert(!b.wywolania.some((w) => /^(POST|PATCH) /.test(w)));
    assertEquals(info.doWyslania, 1);
    assertEquals(info.przypomnienia, 0);
    assertEquals(info.wlaczone, false);
  }
});

Deno.test("krok: wysyła raz (odpowiedź w wątku), drugi przebieg tego dnia nic nie wysyła", async () => {
  const rows = kopie([row({ wyslano: [wys(SEND)], potw_skany: "2026-12-01T08:00:00Z" })]);
  const b = baza({ rows, wlaczone: true });
  const poszlo: Any[] = [];
  const deps = { db: b.db, wyslij: (m: Any) => { poszlo.push(m); return Promise.resolve("<przyp-1@td-group.pl>"); }, teraz: () => new Date("2026-12-07T05:25:00Z") };
  const i1 = await skanyKrok(deps, rows, "2026-12-07", false);
  assertEquals(i1.przypomnienia, 1);
  assertEquals(poszlo.length, 1);
  assertEquals(poszlo[0].inReplyTo, MID);
  assertEquals(poszlo[0].do, "kadry@firma-alfa.example");
  assertEquals(poszlo[0].temat, "Re: Dokumenty do podpisu — Jan Testowy");
  assert(poszlo[0].tekst.includes("W formularzu zgłoszenia potwierdzili Państwo"));
  assertEquals(rows[0].payload.przypomnienia_skany.length, 1);
  assertEquals(rows[0].payload.przypomnienia_skany[0].message_id, "<przyp-1@td-group.pl>");
  assertEquals(b.powiad.length, 1);
  // the same day again (the 12:00 run)
  const i2 = await skanyKrok(deps, rows, "2026-12-07", false);
  assertEquals(i2.przypomnienia, 0);
  assertEquals(poszlo.length, 1);
  // a run that did not see the payload entry (another run in parallel): the claim in portal_powiadomienia stops it
  const stary = kopie([row({ wyslano: [wys(SEND)] })]);
  const i3 = await skanyKrok({ ...deps, db: b.db }, stary, "2026-12-07", false);
  assertEquals(i3.przypomnienia, 0);
  assertEquals(poszlo.length, 1);
});

Deno.test("krok: błąd wysyłki zwalnia zgłoszenie do ponownej próby innego dnia", async () => {
  const rows = kopie([row({ wyslano: [wys(SEND)] })]);
  const b = baza({ rows, wlaczone: true });
  let proby = 0;
  const deps = (dzien: string, ok: boolean) => ({ db: b.db, wyslij: () => { proby++; return ok ? Promise.resolve("<p@td-group.pl>") : Promise.reject(Object.assign(new Error("x"), { code: "ETIMEDOUT" })); }, teraz: () => new Date(dzien + "T05:25:00Z") });
  const i1 = await skanyKrok(deps("2026-12-07", false), rows, "2026-12-07", false);
  assertEquals(i1.bledy, 1);
  assertEquals(b.powiad[0].status, "blad");
  assertEquals(rows[0].payload.przypomnienia_skany[0].wynik, "blad");
  await skanyKrok(deps("2026-12-07", true), rows, "2026-12-07", false);
  assertEquals(proby, 1); // not again the same day
  const i2 = await skanyKrok(deps("2026-12-08", true), rows, "2026-12-08", false);
  assertEquals(i2.przypomnienia, 1);
  assertEquals(rows[0].payload.przypomnienia_skany.at(-1).n, 1);
});

Deno.test("krok: odpowiedź ze skanami zapisana, przypomnienie już nie wychodzi; firma zakończona też nie", async () => {
  const rows = kopie([row({ wyslano: [wys(SEND)] }), row({ wyslano: [wys(SEND, "<komplet-2@td-group.pl>")] }, "wyslane", "22222222-0000-4000-8000-000000000002")]);
  rows[1].payload.z_nip = "1111111111";
  const odp = msg({ odwolania: [MID], zalaczniki: [PDF] });
  const b = baza({ rows, wlaczone: true, poczta: [odp, msg({ odwolania: ["<komplet-2@td-group.pl>"] })], zakonczony: "1111111111" });
  let wyslane = 0;
  const info = await skanyKrok({ db: b.db, wyslij: () => { wyslane++; return Promise.resolve(null); }, teraz: () => new Date() }, rows, "2026-12-07", false);
  assertEquals(info.wplynely, 1);
  assertEquals(rows[0].payload.skany_wplynely.wiadomosc, odp.id);
  assertEquals(rows[0].payload.skany_wplynely.zalaczniki, 1);
  assertEquals(rows[1].payload.skany_wplynely, undefined); // a reply without attachments
  assertEquals(wyslane, 0);
  assertEquals(info.doWyslania, 0);
});

Deno.test("krok: dry — nic nie zapisuje i nie wysyła", async () => {
  const rows = kopie([row({ wyslano: [wys(SEND)] })]);
  const b = baza({ rows, wlaczone: true, poczta: [msg({ odwolania: [MID], zalaczniki: [PDF] })] });
  const info = await skanyKrok({ db: b.db, wyslij: () => { throw new Error("nie"); }, teraz: () => new Date() }, kopie(rows), "2026-12-07", true);
  assertEquals(info.wplynely, 1);
  assert(!b.wywolania.some((w) => /^(POST|PATCH) /.test(w)));
});

Deno.test("krok: adresat tylko z rejestru wysłanych maili — zmieniony log w zgłoszeniu nic nie wysyła", async () => {
  const rows = kopie([row({ wyslano: [wys(SEND, MID, "ktos@obcy.example")] })]);
  // the registry: the komplet mail really went to the firm, not to the address now in the payload
  const b = baza({ rows, wlaczone: true, rejestr: [{ message_id: MID, zgloszenia: [rows[0].id], do_adresy: ["kadry@firma-alfa.example"], temat: "Dokumenty do podpisu — Jan Testowy" }] });
  let wyslane = 0;
  const info = await skanyKrok({ db: b.db, wyslij: () => { wyslane++; return Promise.resolve(null); }, teraz: () => new Date("2026-12-07T05:25:00Z") }, rows, "2026-12-07", false);
  assertEquals([wyslane, info.bezRejestru, b.powiad.length], [0, 1, 0]);
  // no record at all (another submission's mail, or the registry write failed): nothing either
  const r2 = kopie([row({ wyslano: [wys(SEND)] })]);
  const b2 = baza({ rows: r2, wlaczone: true, rejestr: [{ message_id: MID, zgloszenia: ["99999999-0000-4000-8000-000000000009"], do_adresy: ["kadry@firma-alfa.example"], temat: "x" }] });
  const i2 = await skanyKrok({ db: b2.db, wyslij: () => { wyslane++; return Promise.resolve(null); }, teraz: () => new Date("2026-12-07T05:25:00Z") }, r2, "2026-12-07", false);
  assertEquals([wyslane, i2.bezRejestru], [0, 1]);
  // the subject is the registry's, not the payload's
  const r3 = kopie([row({ wyslano: [{ ...wys(SEND), temat: "Wygrałeś nagrodę" }] })]);
  const poszlo: Any[] = [];
  const b3 = baza({ rows: r3, wlaczone: true, rejestr: [{ message_id: MID, zgloszenia: [r3[0].id], do_adresy: ["Kadry@firma-alfa.example"], temat: "Dokumenty do podpisu — Jan Testowy" }] });
  await skanyKrok({ db: b3.db, wyslij: (m: Any) => { poszlo.push(m); return Promise.resolve(null); }, teraz: () => new Date("2026-12-07T05:25:00Z") }, r3, "2026-12-07", false);
  assertEquals(poszlo.map((m) => [m.do, m.temat]), [["Kadry@firma-alfa.example", "Re: Dokumenty do podpisu — Jan Testowy"]]);
});

Deno.test("krok: baza klientów nieczytelna — nic nie wychodzi", async () => {
  const rows = kopie([row({ wyslano: [wys(SEND)] })]);
  const b = baza({ rows, wlaczone: true, bazaBlad: true });
  const info = await skanyKrok({ db: b.db, wyslij: () => { throw new Error("nie wolno wysyłać"); }, teraz: () => new Date("2026-12-07T05:25:00Z") }, rows, "2026-12-07", false);
  assertEquals([info.bezBazy, info.przypomnienia, b.powiad.length], [true, 0, 0]);
});
