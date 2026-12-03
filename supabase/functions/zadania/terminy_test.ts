import { assertEquals } from "jsr:@std/assert@1";
import "./ksieg-terminy.js";
import "./zus-termin.js";

Deno.test("kopie ksieg-terminy.js i zus-termin.js są identyczne z plikami portalu", async () => {
  for (const f of ["ksieg-terminy.js", "zus-termin.js"]) {
    assertEquals(await Deno.readTextFile(new URL("./" + f, import.meta.url)), await Deno.readTextFile(new URL("../../../" + f, import.meta.url)),
      `skopiuj ponownie: cp ${f} supabase/functions/zadania/`);
  }
});

Deno.test("termin zgłoszenia do ZUS: 7 dni, sobota i święto przechodzą na dzień roboczy", () => {
  // deno-lint-ignore no-explicit-any
  const Z = (globalThis as any).ZusTermin;
  assertEquals(Z.termin("2026-11-20"), "2026-11-27"); // piątek -> piątek
  assertEquals(Z.termin("2026-11-21"), "2026-11-30"); // sobota 28.11 -> poniedziałek
  assertEquals(Z.termin("2026-12-19"), "2026-12-28"); // 26.12 sobota i święto -> poniedziałek 28.12
  assertEquals(Z.termin("brak"), "");
});
