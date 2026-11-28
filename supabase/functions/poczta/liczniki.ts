// Poczta — the unread counters behind the badge of the menu (portal-shell.js asks on every page, every 3 minutes).
//
// The numbers live in the table poczta_liczniki (one row per mailbox: unread / all messages / UIDNEXT of INBOX).
//   cron   { action: "liczniki_odswiez" }   every minute in office hours: both mailboxes at once, a timeout each
//   portal { action: "nieprzeczytane" }      reads the table only. A row older than SWIEZY_MS is counted again:
//                                            up to ZAPAS_MS old it is shown at once and refreshed behind the
//                                            answer, older (or none) is refreshed live; one attempt per mailbox per
//                                            PONOW_MS; when the mailbox cannot be asked the last number (WAZNY_MS) stays
//   after a person marks / moves messages (akcja_imap) the row is refreshed on the same connection, so the badge
//   the page refreshes right after it shows the new number.
// Counting is not reading mail: STATUS INBOX gives three numbers, no sender, no subject — so a counter poll writes
// nothing into the access log poczta_dostep (openings, downloads and changes are still logged where they happen).

import type { Deps, ImapLike } from "./core.ts";
import { withTimeout } from "./imap.ts";
import { SKRZYNKI, type Skrzynka } from "./logic.ts";

export type Licznik = {
  skrzynka: Skrzynka; nieprzeczytane: number | null; wiadomosci: number | null; uidnext: number | null;
  updated_at: string | null;   // the last successful count
  proba_at: string | null;     // the last attempt (successful or not)
  blad: string | null;         // why the last attempt failed (short, no data from the mailbox)
};
export const SWIEZY_MS = 5 * 60000, ZAPAS_MS = 15 * 60000, PONOW_MS = 60000, WAZNY_MS = 60 * 60000, IMAP_MS = 15000;

const blad = (e: unknown) => String((e as Error)?.message ?? e).replace(/[^\x20-\x7e -ɏ]/g, " ").slice(0, 200);
const czas = (x: string | null | undefined) => (x ? Date.parse(x) : NaN);
// a moment in the past (a clock a little ahead is tolerated), not older than `ms`
const niedawno = (x: string | null | undefined, now: number, ms: number) => { const t = czas(x); return Number.isFinite(t) && now - t < ms && t <= now + 60000; };

/** What to do with the stored row: serve it, ask the mailbox, or wait (an attempt was made a moment ago). */
export function stan(row: Licznik | null | undefined, now: number): "swiezy" | "odswiez" | "czekaj" {
  if (row && typeof row.nieprzeczytane === "number" && niedawno(row.updated_at, now, SWIEZY_MS)) return "swiezy";
  if (row && niedawno(row.proba_at, now, PONOW_MS)) return "czekaj";
  return "odswiez";
}
/** May the last known number still be shown when the mailbox cannot be asked right now? */
export const wazny = (row: Licznik | null | undefined, now: number): row is Licznik =>
  !!row && typeof row.nieprzeczytane === "number" && niedawno(row.updated_at, now, WAZNY_MS);

// The same numbers kept by this running instance: the badge keeps working (as before, one login a minute)
// while the table does not exist yet or cannot be read / written.
const pamiec = new Map<Skrzynka, Licznik>();
const lecace = new Map<Skrzynka, Promise<Licznik | null>>();
export const zapomnijLiczniki = () => { pamiec.clear(); lecace.clear(); };
// the table's row and this instance's: the numbers of the later count, the later attempt
const polacz = (a: Licznik | undefined, b: Licznik | undefined) => {
  if (!a || !b) return a ?? b;
  const [v, o] = (czas(b.updated_at) || 0) > (czas(a.updated_at) || 0) ? [b, a] : [a, b];
  return (czas(o.proba_at) || 0) > (czas(v.proba_at) || 0) ? { ...v, proba_at: o.proba_at, blad: o.blad } : v;
};
async function zapisz(d: Deps, row: Partial<Licznik> & { skrzynka: Skrzynka }) {
  pamiec.set(row.skrzynka, { ...(pamiec.get(row.skrzynka) ?? { skrzynka: row.skrzynka, nieprzeczytane: null, wiadomosci: null, uidnext: null, updated_at: null, proba_at: null, blad: null }), ...row });
  await d.store.licznikZapisz(row).catch((e) => console.error("poczta liczniki zapis", blad(e)));
}

// one login, STATUS INBOX, logout — all of it within IMAP_MS; a connection that comes late is closed at once
async function policz(d: Deps, s: Skrzynka) {
  const ref: { im: ImapLike | null; koniec: boolean } = { im: null, koniec: false };
  const praca = (async () => {
    const im = await d.imap(s);
    if (ref.koniec) { im.logout().catch(() => {}); throw new Error("przekroczono czas"); }
    ref.im = im;
    return await im.status("INBOX");
  })();
  praca.catch(() => {}); // a late failure after the timeout is not an unhandled rejection
  try { return await withTimeout(praca, IMAP_MS, "przekroczono czas"); }
  finally { ref.koniec = true; if (ref.im) await withTimeout(ref.im.logout(), 3000, "logout").catch(() => {}); }
}

/** Ask the mailbox now and store the numbers; one attempt in flight per mailbox in this instance. null: failed. */
export function odswiez(d: Deps, s: Skrzynka): Promise<Licznik | null> {
  const jest = lecace.get(s);
  if (jest) return jest;
  const p = (async () => {
    const t = new Date(d.now()).toISOString();
    try {
      const st = await policz(d, s);
      const row: Licznik = { skrzynka: s, nieprzeczytane: st.unseen, wiadomosci: st.messages, uidnext: st.uidnext, updated_at: t, proba_at: t, blad: null };
      await zapisz(d, row);
      return row;
    } catch (e) {
      console.error("poczta liczniki", s, blad(e));
      await zapisz(d, { skrzynka: s, proba_at: t, blad: blad(e) });
      return null;
    }
  })().finally(() => lecace.delete(s));
  lecace.set(s, p);
  return p;
}

/** Cron: every configured mailbox at once. Only numbers and errors go back. */
export async function odswiezWszystkie(d: Deps): Promise<Record<string, unknown>> {
  const sk = (Object.keys(SKRZYNKI) as Skrzynka[]).filter((s) => d.konta[s]);
  const wyn = await Promise.all(sk.map((s) => odswiez(d, s)));
  return Object.fromEntries(sk.map((s, i) => [s, wyn[i] ? { nieprzeczytane: wyn[i]!.nieprzeczytane } : { blad: pamiec.get(s)?.blad ?? "błąd" }]));
}

/** The badge: the caller's mailboxes (already checked by the caller), from the table; a stale row is refreshed live. */
export async function nieprzeczytane(d: Deps, moje: Skrzynka[]) {
  const sk = moje.filter((s) => d.konta[s]);
  const now = d.now();
  let zTabeli: Licznik[] = [];
  if (sk.length) {
    try { zTabeli = await d.store.liczniki(sk); }
    catch (e) { console.error("poczta liczniki odczyt", blad(e)); }
  }
  const wyn = await Promise.all(sk.map(async (s) => {
    let row = polacz(zTabeli.find((x) => x.skrzynka === s), pamiec.get(s));
    if (stan(row, now) === "odswiez") {
      // a little stale (the scheduler does not run at night): shown at once, counted again behind the answer
      if (row && typeof row.nieprzeczytane === "number" && niedawno(row.updated_at, now, ZAPAS_MS)) d.bg(odswiez(d, s));
      else row = (await odswiez(d, s)) ?? polacz(row, pamiec.get(s));
    }
    return wazny(row, d.now()) ? row : null;
  }));
  const skrzynki: Record<string, unknown> = {};
  let razem = 0;
  sk.forEach((s, i) => {
    const r = wyn[i];
    if (!r) return;
    skrzynki[s] = { adres: SKRZYNKI[s].adres, nieprzeczytane: r.nieprzeczytane, wiadomosci: r.wiadomosci, uidnext: r.uidnext };
    razem += Number(r.nieprzeczytane) || 0;
  });
  return { skrzynki, razem };
}

/** Right after a person changed messages: count again on the connection that made the change (no new login). */
export async function poZmianie(d: Deps, s: Skrzynka, im: ImapLike): Promise<void> {
  const t = new Date(d.now()).toISOString();
  try {
    const st = await withTimeout(im.status("INBOX"), 5000, "przekroczono czas");
    await zapisz(d, { skrzynka: s, nieprzeczytane: st.unseen, wiadomosci: st.messages, uidnext: st.uidnext, updated_at: t, proba_at: t, blad: null });
  } catch (e) {
    // the number is no longer true: the next poll asks the mailbox
    console.error("poczta liczniki po zmianie", blad(e));
    await zapisz(d, { skrzynka: s, updated_at: null, proba_at: null });
  }
}
