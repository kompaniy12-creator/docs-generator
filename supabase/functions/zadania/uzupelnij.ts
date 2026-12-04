// The daily "Do uzupełnienia" task of the HR officer: while the Rejestr has gaps that make the HR billing of the
// current month imprecise (rules: uzupelnij-reguly.js, an identical copy of the portal file), one task per month
// ("uzupelnij:<RRRR-MM>") lists them by group with counts and firm names — never a worker's name. The daily run
// refreshes its text while it is open and closes it as a stale system task once nothing is left; a new month opens
// a new one. The page that fixes the gaps is uzupelnij.html.
import "./uzupelnij-reguly.js";

// deno-lint-ignore no-explicit-any
type Any = any;
const R = (globalThis as Any).UzupelnijReguly;
/** The first month the portal bills (the same setting as the function rozliczenia). */
const START = Deno.env.get("ROZLICZENIA_START") || "2026-11";

export type Karta = { id: string; worker_name: string | null; status: string; payload: Any };
export type ZadanieSpec = { klucz: string; tytul: string; opis: string; termin: string; pilne: boolean; link: string };

/** Pure: the task for the day `dzis` from the cards, the clients base and the billing settings (null = none). */
export function specUzupelnij(karty: Karta[], firmy: Any[] | null, ustawienia: Any[] | null, dzis: string, cudzoziemiec: (t: unknown) => boolean): ZadanieSpec | null {
  const wynik = R.policz({ karty, firmy, ustawienia, dzis, start: START, cudzoziemiec });
  const m = dzis.slice(0, 7), mPl = `${m.slice(5, 7)}.${m.slice(0, 4)}`;
  const t = R.opisZadania(wynik, mPl);
  if (!t) return null;
  const [r, mm] = m.split("-").map(Number);
  const ostatni = `${m}-${String(new Date(Date.UTC(r, mm, 0)).getUTCDate()).padStart(2, "0")}`;
  // due on the last day of the month: a reminder near the end, no escalation while the month runs
  return { klucz: `uzupelnij:${m}`, tytul: t.tytul.slice(0, 200), opis: t.opis.slice(0, 8000), termin: ostatni, pilne: false, link: "uzupelnij.html" };
}

/** Reads the clients base and the billing settings (service role) and builds the task. */
export async function zadanieUzupelnij(pageAll: <T>(path: string) => Promise<T[]>, karty: Karta[], dzis: string, cudzoziemiec: (t: unknown) => boolean): Promise<ZadanieSpec | null> {
  const [firmy, ustawienia] = await Promise.all([
    pageAll<Any>("klienci_obsluga?select=id,nip,nazwa,status,koniec_od,zakres_kadry"),
    pageAll<Any>("rozliczenia_klienci?select=klient,bez_faktury,zawieszony"),
  ]);
  return specUzupelnij(karty, firmy, ustawienia, dzis, cudzoziemiec);
}
