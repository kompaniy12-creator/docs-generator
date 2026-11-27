// deno test -A supabase/functions/klienci-baza/wewnetrzne_test.ts
// Internal entities (the office's own firm): which areas include it, which leave it out, and that a mailing never
// fails open. Fictional firms only (the office's own NIP is its public company number).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { BIURO_NIP, dlaObszaru, jestWewnetrzny, type Obszar, OBEJMUJE, wczytajWewnetrzne, zbior } from "./wewnetrzne.ts";
import { zakres } from "./logic.ts";

const KLIENT = { id: "1234567802", nip: "1234567802", nazwa: "Przykładowa Firma Testowa Sp. z o.o.", wewnetrzny: false };
const BEZ_NIP = { id: "nazwa:jan testowy", nip: "", nazwa: "Jan Testowy", wewnetrzny: false };
const BIURO = { id: BIURO_NIP, nip: BIURO_NIP, nazwa: "Biuro Testowe Sp. z o.o.", wewnetrzny: true };
const wiersze = [KLIENT, BEZ_NIP, BIURO];

Deno.test("obszary: kadry i księgowość obejmują biuro, sprawy klienckie nie", () => {
  const tak: Obszar[] = ["kadry", "ksiegowosc"], nie: Obszar[] = ["klienci", "rozsylki", "umowy", "telegram", "konto_klienta", "poczta"];
  for (const o of tak) assertEquals(OBEJMUJE[o], true, o);
  for (const o of nie) assertEquals(OBEJMUJE[o], false, o);
  assertEquals(Object.keys(OBEJMUJE).sort(), [...tak, ...nie].sort());
});

Deno.test("zbiór podmiotów wewnętrznych: po id i NIP, tylko z flagą true", () => {
  const s = zbior([...wiersze, { id: "9876543204", nip: "9876543204", wewnetrzny: "true" }, { id: "nazwa:x", wewnetrzny: true }]);
  assertEquals([...s].sort(), [BIURO_NIP, "nazwa:x"].sort());
  assert(jestWewnetrzny(s, null, BIURO_NIP));
  assert(jestWewnetrzny(s, "nazwa:x"));
  assert(!jestWewnetrzny(s, KLIENT.id, KLIENT.nip));
  assert(!jestWewnetrzny(s, "", null, undefined));
});

Deno.test("dlaObszaru: biuro w kadrach i księgowości, poza listą klientów, rozsyłkami, umowami, Telegramem i kontami", () => {
  const s = zbior(wiersze), klucz = (w: typeof KLIENT) => [w.id, w.nip];
  for (const o of ["kadry", "ksiegowosc"] as Obszar[]) assertEquals(dlaObszaru(o, wiersze, s, klucz).map((w) => w.id), [KLIENT.id, BEZ_NIP.id, BIURO_NIP]);
  for (const o of ["klienci", "rozsylki", "umowy", "telegram", "konto_klienta", "poczta"] as Obszar[]) assertEquals(dlaObszaru(o, wiersze, s, klucz).map((w) => w.id), [KLIENT.id, BEZ_NIP.id]);
  // the flag switched off in the card: the office is a client like any other again
  assertEquals(dlaObszaru("rozsylki", [KLIENT, { ...BIURO, wewnetrzny: false }], zbior([KLIENT, { ...BIURO, wewnetrzny: false }]), klucz).length, 2);
});

Deno.test("odczyt flagi: z bazy; błąd odczytu nie otwiera rozsyłki na biuro", async () => {
  const ok = await wczytajWewnetrzne((p) => {
    assert(p.startsWith("klienci_baza?wewnetrzny=is.true"));
    return Promise.resolve(new Response(JSON.stringify([BIURO]), { status: 200 }));
  });
  assertEquals([...ok], [BIURO_NIP]);
  const pusto = await wczytajWewnetrzne(() => Promise.resolve(new Response("[]", { status: 200 })));
  assertEquals(pusto.size, 0); // nothing marked: nobody is left out
  const blad = await wczytajWewnetrzne(() => Promise.resolve(new Response("x", { status: 503 })));
  assertEquals([...blad], [BIURO_NIP]);
  const siec = await wczytajWewnetrzne(() => Promise.reject(new Error("offline")));
  assertEquals([...siec], [BIURO_NIP]);
});

Deno.test("zakres obsługi: podmiot wewnętrzny jest obsługiwany w obu zakresach nawet bez opiekunów", () => {
  assertEquals(zakres({ ...BIURO, opiekun: "", kadrowy: "" }), { ksiegowosc: true, kadry: true });
  assertEquals(zakres({ ...KLIENT, opiekun: "", kadrowy: "" }), { ksiegowosc: false, kadry: false });
  assertEquals(zakres({ ...KLIENT, opiekun: "A. Testowa", kadrowy: "" }), { ksiegowosc: true, kadry: false });
});
