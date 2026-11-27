// Internal entities: the office's own firm kept in the clients base (klienci_baza.wewnetrzny, set in the client's
// card). Owner's decision of 2026-11-27: HR and accounting cover it like any client; everything that is "client
// business" leaves it out. One table of the areas, so every function decides the same way:
//   tak (included): kadry (Rejestr, Kontrola, deadlines, Akta osobowe and scans, Komplet, Import),
//                   ksiegowosc (month closing, statutory dates, VAT tools)
//   nie (left out): klienci (lists and counts of clients: Pulpit, Baza klientów main list, contracts audit),
//                   rozsylki (Rozsyłki, SMS picker, Telegram broadcasts and invitations), umowy (contracts generator),
//                   telegram (client groups: creation and audit), konto_klienta (client portal accounts),
//                   poczta (matching mail to a client)
// Reading the flag never fails open for a mailing: when the table cannot be read, the office's own NIP is
// treated as internal anyway.

export const BIURO_NIP = "7831916366";
export type Obszar = "kadry" | "ksiegowosc" | "klienci" | "rozsylki" | "umowy" | "telegram" | "konto_klienta" | "poczta";
export const OBEJMUJE: Record<Obszar, boolean> = {
  kadry: true, ksiegowosc: true,
  klienci: false, rozsylki: false, umowy: false, telegram: false, konto_klienta: false, poczta: false,
};
export const KOMUNIKAT = "To podmiot wewnętrzny (biuro) — nie jest klientem w tym module.";

/** The set of ids and NIPs of internal entities, from rows {id, nip, wewnetrzny}. */
export function zbior(wiersze: { id?: unknown; nip?: unknown; wewnetrzny?: unknown }[]): Set<string> {
  const s = new Set<string>();
  for (const w of wiersze) {
    if (w?.wewnetrzny !== true) continue;
    if (w.id) s.add(String(w.id));
    if (w.nip) s.add(String(w.nip));
  }
  return s;
}
/** Is the client (by id or NIP) internal. */
export const jestWewnetrzny = (wewn: Set<string>, ...klucze: unknown[]) => klucze.some((k) => k != null && k !== "" && wewn.has(String(k)));
/** The rows a module shows: internal entities only where the area covers them. */
export function dlaObszaru<T>(obszar: Obszar, wiersze: T[], wewn: Set<string>, klucze: (w: T) => unknown[]): T[] {
  return OBEJMUJE[obszar] ? wiersze : wiersze.filter((w) => !jestWewnetrzny(wewn, ...klucze(w)));
}

/** Reads the internal entities with the service role. `db` is the caller's own fetch to /rest/v1. */
export async function wczytajWewnetrzne(db: (path: string) => Promise<Response>): Promise<Set<string>> {
  try {
    const r = await db("klienci_baza?wewnetrzny=is.true&select=id,nip,wewnetrzny");
    if (!r.ok) { await r.body?.cancel(); throw new Error("klienci_baza: " + r.status); }
    return zbior(await r.json());
  } catch (e) {
    console.error("wewnetrzne", String((e as Error)?.message ?? e).slice(0, 120));
    return new Set([BIURO_NIP]); // never fail open: a mailing must not reach the office as a client
  }
}
// a ready fetch for functions that have no helper of their own
export function dbSerwis(): (path: string) => Promise<Response> {
  const url = Deno.env.get("SUPABASE_URL") ?? "", key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  return (path: string) => fetch(`${url}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
}
