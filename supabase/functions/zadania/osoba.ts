// Who gets a Kadry task about a firm: the HR person named in Baza klientów (klienci_baza.kadrowy, an alias resolved
// to an e-mail), else the default HR person of the portal. One place for the `zadania` function and the others
// that open Kadry tasks (wfirma-zgodnosc). `db` is the caller's PostgREST fetch with the service key.
type Db = (path: string, init?: RequestInit) => Promise<Response>;
async function rpc(db: Db, fn: string, args: unknown): Promise<string> {
  const r = await db(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });
  const v = r.ok ? await r.json().catch(() => null) : (await r.body?.cancel(), null);
  return typeof v === "string" && v.includes("@") ? v.toLowerCase() : "";
}
/** The e-mail of the HR person for the firm with this NIP ("" when nobody is set at all). */
export async function osobaZKadr(db: Db, nip: string): Promise<string> {
  if (/^\d{10}$/.test(nip)) {
    const k = await db(`klienci_baza?nip=eq.${nip}&select=kadrowy&limit=1`);
    const alias = String((k.ok ? (await k.json().catch(() => []))[0]?.kadrowy : (await k.body?.cancel(), "")) ?? "").trim();
    if (alias) { const e = await rpc(db, "portal_pracownik_po_aliasie", { p_alias: alias }); if (e) return e; }
  }
  return await rpc(db, "portal_pracownik_domyslny", { p_dzial: "kadry" });
}
/** Task keys of other functions: the `zadania` run never closes them as its own stale system tasks. */
export const OBCE_KLUCZE = /^(zamow_praca|wfirma|rozliczenia|rozliczenia-kontrola):/;
