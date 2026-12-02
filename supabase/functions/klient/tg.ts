// Sign-in to the client profile from a Telegram Mini App.
// Telegram hands the page `initData` — a query string signed with the token of the bot the page was
// opened from (core.telegram.org/bots/webapps, "Validating data received via the Mini App"):
//   secret = HMAC-SHA256(key "WebAppData", bot token);  hash = hex(HMAC-SHA256(secret, check string))
// where the check string is every field except `hash`, sorted by name, as "name=value" lines.
// Nothing here trusts the browser: the user id is taken only from a string whose signature matches.

export type TgUser = { id: number; imie: string; username: string | null; jezyk: string | null };
export const TG_WAZNE_S = 24 * 3600; // how old the signed data may be

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function hmac(key: BufferSource, msg: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
}
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The Telegram user the data was signed for, or null when the signature, the age or the shape is wrong. */
export async function sprawdzInitData(initData: unknown, botToken: string, nowMs: number): Promise<TgUser | null> {
  if (typeof initData !== "string" || initData.length < 20 || initData.length > 4096 || !botToken) return null;
  let p: URLSearchParams;
  try { p = new URLSearchParams(initData); } catch { return null; }
  const hash = p.get("hash") ?? "";
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const pola: string[] = [];
  for (const [k, v] of p.entries()) if (k !== "hash") pola.push(`${k}=${v}`);
  pola.sort();
  const secret = await hmac(new TextEncoder().encode("WebAppData"), botToken);
  if (!sameText(hex(await hmac(secret, pola.join("\n"))), hash)) return null;
  const at = Number(p.get("auth_date") ?? "");
  const wiek = nowMs / 1000 - at;
  if (!Number.isFinite(at) || wiek > TG_WAZNE_S || wiek < -300) return null;
  let u: Record<string, unknown>;
  try { u = JSON.parse(p.get("user") ?? ""); } catch { return null; }
  const id = Number(u?.id);
  if (!Number.isSafeInteger(id) || id <= 0 || u.is_bot === true) return null;
  const imie = [u.first_name, u.last_name].filter((x) => typeof x === "string" && x.trim()).join(" ").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 80);
  const username = typeof u.username === "string" && /^[A-Za-z0-9_]{3,40}$/.test(u.username) ? u.username : null;
  return { id, imie: imie || `Telegram ${id}`, username, jezyk: typeof u.language_code === "string" ? u.language_code.slice(0, 8) : null };
}

// who may open the firm in the Mini App: the office confirmed the person, the subscription in the bot is
// alive, and the person is the owner or a director (the role is chosen by the subscriber, so it is never
// enough alone — see `potwierdzony`)
export const TG_ROLE = ["owner", "director"];
export type TgDostep = { nip: string; rola: string; potwierdzony: boolean; aktywny: boolean };
export function firmyTg(wiersze: TgDostep[]): { nip: string[]; czeka: boolean } {
  const zywe = wiersze.filter((w) => w.aktywny === true && /^\d{10}$/.test(String(w.nip)));
  const nip = [...new Set(zywe.filter((w) => w.potwierdzony === true && TG_ROLE.includes(w.rola)).map((w) => w.nip))].slice(0, 20);
  return { nip, czeka: !nip.length && zywe.length > 0 };
}
export const emailTg = (id: number) => `tg-${id}@telegram.invalid`;
export const jestTg = (email: unknown) => /@telegram\.invalid$/i.test(String(email ?? ""));
