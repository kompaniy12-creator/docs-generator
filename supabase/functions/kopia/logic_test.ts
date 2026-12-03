// deno test supabase/functions/kopia/logic_test.ts      (pure logic only — no network, fictional data)
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  BUCKET_MAILE, BUCKETY, bezpiecznaSciezka, DNI_MAILE, dniRetencji, doCzyszczenia, kopiaSciezka, MAX_PROB, PONOW_PO_MS, poprawnySha, problemy, type Rekord, wersjaZ, wLimicie, zaplanuj, type Zrodlo,
} from "./logic.ts";

const T = Date.parse("2026-11-27T10:00:00Z");
const z = (sciezka: string, etag: string | null = "aaaaaaaa1111", extra: Partial<Zrodlo> = {}): Zrodlo =>
  ({ bucket: "zatrudnienie-dokumenty", sciezka, updated_at: "2026-11-27T09:00:00.123Z", rozmiar: 100, etag, ...extra });
const r = (id: number, sciezka: string, extra: Partial<Rekord> = {}): Rekord => ({
  id, bucket: "zatrudnienie-dokumenty", sciezka, wersja: "20261127T090000Z-aaaaaaaa", etag: "aaaaaaaa1111", zrodlo_updated_at: "2026-11-27T09:00:00.123Z",
  skopiowano_at: "2026-11-27T09:03:00Z", proba_at: "2026-11-27T09:03:00Z", proby: 1, zrodlo_usuniete_at: null, ...extra,
});

Deno.test("bezpiecznaSciezka: only plain relative paths", () => {
  assertEquals(bezpiecznaSciezka("abc/Jan Testowy — paszport.pdf"), "abc/Jan Testowy — paszport.pdf");
  assertEquals(bezpiecznaSciezka("a/b.c/d..e/.ukryty"), "a/b.c/d..e/.ukryty");
  for (const zla of ["", "/etc/passwd", "a/../b", "..", "../x", "a/./b", "a//b", "a/", "a\\b", "a/\u0000b", "a\nb", "x".repeat(901), "a/" + "ż".repeat(200), 5, null, undefined]) {
    assertEquals(bezpiecznaSciezka(zla), null, String(zla).slice(0, 20));
  }
});

Deno.test("wersjaZ / kopiaSciezka", () => {
  assertEquals(wersjaZ("2026-11-27T09:00:00.123+00:00", '"AbCdEf0123456789-2"'), "20261127T090000Z-abcdef01");
  assertEquals(wersjaZ("2026-11-27T10:00:00+01:00", null), "20261127T090000Z-x");
  assertEquals(wersjaZ(null, "../.."), "bezdaty-x");
  assert(/^[A-Za-z0-9-]+$/.test(wersjaZ("2026-01-01T00:00:00Z", "a/b\\c..")));
  assertEquals(kopiaSciezka("podpisy", "20261127T090000Z-x", "a/b.pdf"), "podpisy/20261127T090000Z-x/a/b.pdf");
});

Deno.test("zaplanuj: new, unchanged, changed, deleted, back again", () => {
  const p = zaplanuj(
    [z("nowy.pdf"), z("bez-zmian.pdf"), z("zmieniony.pdf", "bbbbbbbb2222", { updated_at: "2026-11-27T09:30:00Z" }), z("wrocil.pdf")],
    [r(1, "bez-zmian.pdf"), r(2, "zmieniony.pdf"), r(3, "usuniety.pdf"), r(4, "wrocil.pdf", { zrodlo_usuniete_at: "2026-11-26T09:00:00Z" }),
      r(5, "dawno-usuniety.pdf", { zrodlo_usuniete_at: "2026-11-01T09:00:00Z" })],
    T,
  );
  assertEquals(p.nowe.map((n) => [n.sciezka, n.wersja, n.zastepuje]), [
    ["nowy.pdf", "20261127T090000Z-aaaaaaaa", []],
    ["zmieniony.pdf", "20261127T093000Z-bbbbbbbb", [2]],
  ]);
  assertEquals(p.nowe[1].kopia_sciezka, "zatrudnienie-dokumenty/20261127T093000Z-bbbbbbbb/zmieniony.pdf");
  assertEquals(p.usuniete, [3]);          // 5 is already marked — not marked twice
  assertEquals(p.wrocily, [4]);
  assertEquals(p.ponow, []);
  assertEquals(p.pominiete, 0);
});

Deno.test("zaplanuj: idempotent — a second run right after the first has nothing to do", () => {
  const zr = [z("a.pdf"), z("b.pdf")];
  const p1 = zaplanuj(zr, [], T);
  const rek = p1.nowe.map((n, i) => r(i + 1, n.sciezka, { wersja: n.wersja, etag: n.etag, zrodlo_updated_at: n.zrodlo_updated_at }));
  const p2 = zaplanuj(zr, rek, T + 1000);
  assertEquals([p2.nowe.length, p2.ponow.length, p2.usuniete.length, p2.wrocily.length], [0, 0, 0, 0]);
});

Deno.test("zaplanuj: unfinished copies — retried only when the claim is stale and tries are left", () => {
  const swiezy = r(1, "a.pdf", { skopiowano_at: null, proba_at: new Date(T - 60_000).toISOString() });
  const stary = r(2, "b.pdf", { skopiowano_at: null, proba_at: new Date(T - PONOW_PO_MS).toISOString() });
  const wyczerpany = r(3, "c.pdf", { skopiowano_at: null, proba_at: "2026-11-20T00:00:00Z", proby: MAX_PROB });
  const p = zaplanuj([z("a.pdf"), z("b.pdf"), z("c.pdf")], [swiezy, stary, wyczerpany], T);
  assertEquals(p.ponow.map((x) => x.id), [2]);
  assertEquals(p.nowe, []);
  // an unfinished copy whose source is gone is marked like any other
  assertEquals(zaplanuj([], [stary], T).usuniete, [2]);
});

Deno.test("zaplanuj: same version without etags is recognised by the time of the last write", () => {
  const p = zaplanuj([z("a.pdf", null)], [r(1, "a.pdf", { etag: null, wersja: "20261127T090000Z-x" })], T);
  assertEquals([p.nowe.length, p.usuniete.length], [0, 0]);
  const p2 = zaplanuj([z("a.pdf", null, { updated_at: "2026-11-27T09:59:00Z" })], [r(1, "a.pdf", { etag: null, wersja: "20261127T090000Z-x" })], T);
  assertEquals(p2.nowe.map((n) => n.zastepuje), [[1]]);
});

Deno.test("zaplanuj: foreign buckets and unsafe paths are never copied, duplicates count once", () => {
  const p = zaplanuj([z("ok.pdf"), z("ok.pdf"), z("a/../b.pdf"), z("/abs.pdf"), z("x.pdf", "e", { bucket: "kopie" }), z("y.pdf", "e", { bucket: "umowy-wzory" })], [], T);
  assertEquals(p.nowe.map((n) => n.sciezka), ["ok.pdf"]);
  assertEquals(p.pominiete, 4);
});

Deno.test("zaplanuj: an empty listing marks sources as gone but never asks to delete a copy", () => {
  const p = zaplanuj([], [r(1, "a.pdf"), r(2, "b.pdf")], T);
  assertEquals(p.usuniete, [1, 2]);
  assertEquals(Object.keys(p).sort(), ["nowe", "pominiete", "ponow", "usuniete", "wrocily"]);
});

Deno.test("wLimicie: files and bytes", () => {
  const p = (n: number) => ({ rozmiar: n });
  assertEquals(wLimicie([p(10), p(10), p(10)], 2, 1000).length, 2);
  assertEquals(wLimicie([p(600), p(300), p(200)], 40, 1000).length, 2);
  assertEquals(wLimicie([p(5000), p(1)], 40, 1000).length, 1);     // one oversized file still goes
  assertEquals(wLimicie([{ rozmiar: null }, p(1)], 40, 1000).length, 2);
  assertEquals(wLimicie([], 40, 1000), []);
});

Deno.test("retention", () => {
  assertEquals(dniRetencji({ dni_po_usunieciu: 90 }), 90);
  assertEquals(dniRetencji({ dni_po_usunieciu: 30.9 }), 30);
  for (const zle of [null, {}, { dni_po_usunieciu: 0 }, { dni_po_usunieciu: -5 }, { dni_po_usunieciu: "x" }, { dni_po_usunieciu: 99999 }]) assertEquals(dniRetencji(zle), 90);
  const dni = (n: number) => new Date(T - n * 86400000).toISOString(), bucket = "akta-osobowe";
  assertEquals(doCzyszczenia({ bucket, zrodlo_usuniete_at: null, zastapiona_at: null }, T, 90), false);      // a live file's copy never leaves
  assertEquals(doCzyszczenia({ bucket, zrodlo_usuniete_at: dni(89.9), zastapiona_at: null }, T, 90), false);
  assertEquals(doCzyszczenia({ bucket, zrodlo_usuniete_at: dni(90), zastapiona_at: null }, T, 90), true);
  assertEquals(doCzyszczenia({ bucket, zrodlo_usuniete_at: null, zastapiona_at: dni(91) }, T, 90), true);
  assertEquals(doCzyszczenia({ bucket, zrodlo_usuniete_at: dni(1), zastapiona_at: dni(200) }, T, 90), true);
  assertEquals(doCzyszczenia({ bucket, zrodlo_usuniete_at: "bzdura", zastapiona_at: null }, T, 90), false);
});

Deno.test("attachments of e-mails: copied like the rest, but their copies are never judged by the dates", () => {
  assertEquals([BUCKETY.includes(BUCKET_MAILE), DNI_MAILE], [true, 30]);
  assert(BUCKETY.includes("klient-wzory")); // clients' own templates (owner, 2026-12-03): the ordinary 90 days after deletion
  const sciezka = "a".repeat(64) + "/0a1b2c3d";
  const p = zaplanuj([z(sciezka, "e1", { bucket: BUCKET_MAILE })], [], T);
  assertEquals(p.nowe.map((n) => n.kopia_sciezka), [`maile-wyslane/20261127T090000Z-e1/${sciezka}`]);
  const stare = "2020-01-01T00:00:00Z";
  assertEquals(doCzyszczenia({ bucket: BUCKET_MAILE, zrodlo_usuniete_at: stare, zastapiona_at: stare }, T, 90), false);
  // gone and back: the mark is cleared as for any other file
  const stary = r(1, sciezka, { bucket: BUCKET_MAILE, etag: "e1" });
  assertEquals(zaplanuj([], [stary], T).usuniete, [1]);
  assertEquals(zaplanuj([z(sciezka, "e1", { bucket: BUCKET_MAILE })], [{ ...stary, zrodlo_usuniete_at: stare }], T).wrocily, [1]);
});

Deno.test("poprawnySha", () => {
  assert(poprawnySha("a".repeat(64)));
  for (const zle of ["A".repeat(64), "a".repeat(63), "g".repeat(64), "", null, 5]) assert(!poprawnySha(zle));
});

Deno.test("problemy: silence when all is well, plain words when not", () => {
  const ok = { zbierz_ok_at: new Date(T - 20 * 60000).toISOString(), czeka_zewn: 3, najstarszy_czekajacy_at: new Date(T - 3600000).toISOString(), bledy: 0 };
  assertEquals(problemy(ok, T), []);
  assertEquals(problemy({ ...ok, zbierz_ok_at: null }, T).length, 1);
  assert(problemy({ ...ok, zbierz_ok_at: new Date(T - 3 * 3600000).toISOString() }, T)[0].includes("3 godz."));
  assert(problemy({ ...ok, najstarszy_czekajacy_at: new Date(T - 49 * 3600000).toISOString() }, T)[0].includes("JDM"));
  assertEquals(problemy({ ...ok, czeka_zewn: 0, najstarszy_czekajacy_at: null }, T), []);
  assertEquals(problemy({ ...ok, bledy: 2 }, T).length, 1);
});
