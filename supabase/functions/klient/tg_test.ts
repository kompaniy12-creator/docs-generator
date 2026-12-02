// deno test supabase/functions/klient/tg_test.ts
// The signature check of a Telegram Mini App sign-in. The bot token and the user are fictional.
import { assertEquals } from "jsr:@std/assert@1";
import { emailTg, firmyTg, jestTg, sprawdzInitData, TG_WAZNE_S } from "./tg.ts";

const TOKEN = "1234567890:AAExampleExampleExampleExampleExample";
const NOW = Date.parse("2026-12-02T10:00:00Z");
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function hmac(key: BufferSource, msg: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
}
async function podpisz(pola: Record<string, string>, token = TOKEN): Promise<string> {
  const check = Object.keys(pola).sort().map((k) => `${k}=${pola[k]}`).join("\n");
  const secret = await hmac(new TextEncoder().encode("WebAppData"), token);
  const p = new URLSearchParams(pola);
  p.set("hash", hex(await hmac(secret, check)));
  return p.toString();
}
const user = (o: Record<string, unknown> = {}) => JSON.stringify({ id: 700100200, first_name: "Jan", last_name: "Testowy", username: "jan_test", language_code: "ru", ...o });
const at = (ms: number) => String(Math.floor(ms / 1000));

Deno.test("poprawny podpis -> użytkownik", async () => {
  const d = await podpisz({ auth_date: at(NOW - 60000), query_id: "AAF", user: user() });
  assertEquals(await sprawdzInitData(d, TOKEN, NOW), { id: 700100200, imie: "Jan Testowy", username: "jan_test", jezyk: "ru" });
});

Deno.test("zły token, zmienione dane, brak podpisu -> null", async () => {
  const d = await podpisz({ auth_date: at(NOW), user: user() });
  assertEquals(await sprawdzInitData(d, TOKEN + "x", NOW), null);
  assertEquals(await sprawdzInitData(d.replace("700100200", "700100201"), TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(d.replace(/hash=[0-9a-f]+/, "hash=" + "0".repeat(64)), TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(d.replace(/&?hash=[0-9a-f]+/, ""), TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(d + "&is_premium=true", TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(d, "", NOW), null);
  for (const x of [null, undefined, 5, "", "hash=abc", "x".repeat(5000)]) assertEquals(await sprawdzInitData(x, TOKEN, NOW), null);
});

Deno.test("stare dane, data z przyszłości, bot, zły identyfikator -> null", async () => {
  assertEquals(await sprawdzInitData(await podpisz({ auth_date: at(NOW - (TG_WAZNE_S + 60) * 1000), user: user() }), TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(await podpisz({ auth_date: at(NOW + 3600000), user: user() }), TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(await podpisz({ auth_date: "abc", user: user() }), TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(await podpisz({ auth_date: at(NOW), user: user({ is_bot: true }) }), TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(await podpisz({ auth_date: at(NOW), user: user({ id: "1 or 1=1" }) }), TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(await podpisz({ auth_date: at(NOW), user: "{" }), TOKEN, NOW), null);
  assertEquals(await sprawdzInitData(await podpisz({ auth_date: at(NOW) }), TOKEN, NOW), null);
});

Deno.test("imię oczyszczone, zła nazwa użytkownika pominięta", async () => {
  const d = await podpisz({ auth_date: at(NOW), user: user({ first_name: "<b>Ala</b>", last_name: "", username: "a b" }) });
  assertEquals(await sprawdzInitData(d, TOKEN, NOW), { id: 700100200, imie: "bAla/b", username: null, jezyk: "ru" });
});

Deno.test("firmy: tylko potwierdzone, aktywne, właściciel lub dyrektor", () => {
  const w = (nip: string, rola: string, potwierdzony: boolean, aktywny = true) => ({ nip, rola, potwierdzony, aktywny });
  assertEquals(firmyTg([w("1111111111", "owner", true), w("2222222222", "director", true), w("1111111111", "owner", true)]), { nip: ["1111111111", "2222222222"], czeka: false });
  assertEquals(firmyTg([w("1111111111", "owner", false)]), { nip: [], czeka: true });
  assertEquals(firmyTg([w("1111111111", "employee", true)]), { nip: [], czeka: true });
  assertEquals(firmyTg([w("1111111111", "owner", true, false)]), { nip: [], czeka: false });
  assertEquals(firmyTg([w("abc", "owner", true)]), { nip: [], czeka: false });
  assertEquals(firmyTg([]), { nip: [], czeka: false });
  assertEquals([emailTg(42), jestTg("tg-42@telegram.invalid"), jestTg("jan@firma.pl")], ["tg-42@telegram.invalid", true, false]);
});
