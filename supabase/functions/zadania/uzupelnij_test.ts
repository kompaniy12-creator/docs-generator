import { assertEquals } from "jsr:@std/assert@1";
import { specUzupelnij, zadanieUzupelnij } from "./uzupelnij.ts";

// fictional firms and people only
const NIP = "1234563218";
const karta = (id: string, p: Record<string, unknown>, status = "zatrudniony") => ({ id, worker_name: "Jan Testowy", status, payload: { z_nazwa: "Firma Testowa Alfa", z_nip: NIP, u_od: "2025-01-01", p_obywatelstwo: "ukraińskie", ...p } });
// as index.ts cudzoziemiec (importing index.ts would start its server)
const cudzoziemiec = (t: unknown) => !!String(t ?? "").trim() && !/^(pl$|pol)/i.test(String(t).trim());
const baza = [{ id: NIP, nip: NIP, nazwa: "Firma Testowa Alfa", status: "obslugiwany", koniec_od: null, zakres_kadry: true }];

Deno.test("kopia uzupelnij-reguly.js jest identyczna z plikiem portalu", async () => {
  assertEquals(await Deno.readTextFile(new URL("./uzupelnij-reguly.js", import.meta.url)), await Deno.readTextFile(new URL("../../../uzupelnij-reguly.js", import.meta.url)));
});

Deno.test("zadanie Do uzupełnienia: klucz miesiąca, termin ostatniego dnia, link, bez nazwisk", () => {
  const s = specUzupelnij([karta("a", {}), karta("b", { u_do: "2026-12-31", p_obywatelstwo: "" })], baza, [], "2026-12-04", cudzoziemiec)!;
  assertEquals(s.klucz, "uzupelnij:2026-12");
  assertEquals(s.termin, "2026-12-31");
  assertEquals(s.link, "uzupelnij.html");
  assertEquals(s.pilne, false);
  assertEquals(s.tytul, "Do uzupełnienia w Rejestrze: 2 sprawy (12.2026)");
  assertEquals(s.opis.includes("Jan"), false);
  assertEquals(specUzupelnij([karta("c", { u_bezterminowo: true })], baza, [], "2026-02-10", cudzoziemiec), null);
  assertEquals(specUzupelnij([karta("d", {})], baza, [], "2027-02-10", cudzoziemiec)!.termin, "2027-02-28");
});

Deno.test("dane: baza klientów i ustawienia rozliczeń czytane przez pageAll", async () => {
  const czytane: string[] = [];
  const pageAll = <T>(p: string): Promise<T[]> => { czytane.push(p.split("?")[0]); return Promise.resolve([] as T[]); };
  const s = await zadanieUzupelnij(pageAll, [karta("e", { u_bezterminowo: true })], "2026-12-04", cudzoziemiec);
  assertEquals(czytane.sort(), ["klienci_obsluga", "rozliczenia_klienci"]);
  assertEquals(s!.opis.includes("Firmy do decyzji w rozliczeniach: 1 (Firma Testowa Alfa)"), true);
});
