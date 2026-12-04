// The debt block of a client (module windykacja), for the other functions of the portal that serve clients:
//   import { blokadaKlienta, komunikatBlokady, zablokowani } from "../windykacja/blokada.ts";
//   const b = await blokadaKlienta(nip, "komplet");  if (b) return json({ error: komunikatBlokady(b), kod: "blokada" }, 423, origin);
//
// The rule is logic.ts blokuje(): the case is "zablokowany" and no live exception of an administrator covers the
// action. When the tables cannot be read the answer is "not blocked" (the action goes on, the error is logged): the
// block is the office's business decision, not a security boundary, and a database hiccup must not stop all work.
// The public form has its own stop in the database (trigger windykacja_formularz).

import { type AkcjaBlokady, blokuje, dataPl, grosze, type Wyjatek, zl } from "./logic.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const db = (path: string) => fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });

export type Blokada = { klient: string; kwota: number; od: string };
type Row = { klient: string; status: string; blokada_kwota: number | string | null; zablokowano_at: string };

async function czytaj<T>(path: string): Promise<T[]> {
  const r = await db(path);
  if (!r.ok) { await r.body?.cancel(); throw new Error(path.split("?")[0] + " " + r.status); }
  const v = await r.json();
  return Array.isArray(v) ? v : [];
}

/** The block of one client for one kind of action, or null (not blocked, an exception covers it, or unreadable). */
export async function blokadaKlienta(klient: string, akcja: AkcjaBlokady): Promise<Blokada | null> {
  if (!/^\d{10}$/.test(klient)) return null;
  try {
    const [s] = await czytaj<Row>(`windykacja_sprawy?select=klient,status,blokada_kwota,zablokowano_at&klient=eq.${klient}&status=eq.zablokowany`);
    if (!s) return null;
    const w = await czytaj<Wyjatek>(`windykacja_wyjatki?select=akcja,od,do_kiedy,cofnieto_at&klient=eq.${klient}&cofnieto_at=is.null`);
    return blokuje(s as never, w, akcja, Date.now()) ? { klient, kwota: grosze(s.blokada_kwota) ?? 0, od: s.zablokowano_at } : null;
  } catch (e) {
    console.error("windykacja: blokada nieczytelna", String((e as Error)?.message ?? e).slice(0, 120));
    return null;
  }
}
/** Every client blocked for this kind of action (a set of NIPs); empty when unreadable. */
export async function zablokowani(akcja: AkcjaBlokady): Promise<Set<string>> {
  try {
    const s = await czytaj<Row>("windykacja_sprawy?select=klient,status&status=eq.zablokowany");
    if (!s.length) return new Set();
    const w = await czytaj<Wyjatek & { klient: string }>("windykacja_wyjatki?select=klient,akcja,od,do_kiedy,cofnieto_at&cofnieto_at=is.null");
    const teraz = Date.now();
    return new Set(s.filter((x) => blokuje(x as never, w.filter((y) => y.klient === x.klient), akcja, teraz)).map((x) => x.klient));
  } catch (e) {
    console.error("windykacja: lista blokad nieczytelna", String((e as Error)?.message ?? e).slice(0, 120));
    return new Set();
  }
}
/** The staff-facing refusal (never shown to a client or on the public form). */
export const komunikatBlokady = (b: Blokada) =>
  `Obsługa tego klienta jest wstrzymana do spłaty zadłużenia (${zl(b.kwota)}, od ${dataPl(String(b.od).slice(0, 10))}). Ta czynność jest zablokowana — wyjątek może zrobić administrator na stronie Windykacja.`;
/** The reason a broadcast row is skipped. */
export const POWOD_ROZSYLKI = "obsługa klienta wstrzymana do spłaty zadłużenia";
