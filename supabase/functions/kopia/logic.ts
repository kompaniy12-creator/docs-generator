// Pure rules of the storage backup (no network, no clock of its own) — unit-tested in logic_test.ts.

export const BUCKETY = [
  "zatrudnienie-dokumenty", "akta-osobowe", "podpisy", "portal-documents",
  "klienci-umowy", "klient-zgloszenia", "umowy-wygenerowane", "maile-wyslane", "klient-wzory",
];
// Attachments of sent e-mails have a retention of their own, so their copies have their own rules too: the database
// decides (kopie_maile_do_usuniecia, kopie_maile_przywroc — migrations/maile_przechowywanie.sql). A copy leaves this
// many days after nothing uses the file any more; as long as a mail uses it, never.
export const BUCKET_MAILE = "maile-wyslane", DNI_MAILE = 30;
export const BUCKET_KOPII = "kopie";
export const PONOW_PO_MS = 5 * 60 * 1000;     // an attempt younger than this belongs to a run still at work
export const MAX_PROB = 12;                   // afterwards the record waits for a person (shown as an error)

export type Zrodlo = { bucket: string; sciezka: string; updated_at: string | null; rozmiar: number | null; etag: string | null };
export type Rekord = {
  id: number; bucket: string; sciezka: string; wersja: string; etag: string | null; zrodlo_updated_at: string | null;
  skopiowano_at: string | null; proba_at: string | null; proby: number; zrodlo_usuniete_at: string | null;
};
export type Nowy = { bucket: string; sciezka: string; wersja: string; etag: string | null; zrodlo_updated_at: string | null; rozmiar: number | null; kopia_sciezka: string; zastepuje: number[] };
export type Plan = {
  nowe: Nowy[];            // a new object or a new version of one: copy it
  ponow: Rekord[];         // claimed earlier but never finished: try again
  usuniete: number[];      // the source is gone: mark the record (the copy stays)
  wrocily: number[];       // marked as gone, but the same version is there again: clear the mark
  pominiete: number;       // sources with a path we refuse to copy
};

// A storage path we are willing to use as part of another path (in `kopie` and on the external disk):
// relative, no empty / "." / ".." segments, no backslashes or control characters.
export function bezpiecznaSciezka(p: unknown): string | null {
  if (typeof p !== "string" || !p || p.length > 900) return null;
  // deno-lint-ignore no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(p)) return null;
  if (p.startsWith("/") || p.endsWith("/")) return null;
  for (const s of p.split("/")) {
    if (!s || s === "." || s === ".." || new TextEncoder().encode(s).length > 255) return null;
  }
  return p;
}

// the version label: when the source was last written + the start of its etag
export function wersjaZ(updatedAt: string | null, etag: string | null): string {
  const t = updatedAt ? Date.parse(updatedAt) : NaN;
  const d = Number.isFinite(t) ? new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z") : "bezdaty";
  const e = String(etag ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "x";
  return `${d}-${e}`;
}
export const kopiaSciezka = (bucket: string, wersja: string, sciezka: string) => `${bucket}/${wersja}/${sciezka}`;

const klucz = (bucket: string, sciezka: string) => bucket + "\n" + sciezka;
// the same version: by etag when both sides have one, otherwise by the time of the last write
function taSama(z: Zrodlo, r: Rekord): boolean {
  if (z.etag && r.etag) return z.etag === r.etag;
  const a = z.updated_at ? Date.parse(z.updated_at) : NaN, b = r.zrodlo_updated_at ? Date.parse(r.zrodlo_updated_at) : NaN;
  return Number.isFinite(a) && a === b;
}

// `rekordy`: the records that are neither replaced by a newer version nor purged.
export function zaplanuj(zrodla: Zrodlo[], rekordy: Rekord[], teraz: number): Plan {
  const plan: Plan = { nowe: [], ponow: [], usuniete: [], wrocily: [], pominiete: 0 };
  const wg = new Map<string, Rekord[]>();
  for (const r of rekordy) { const k = klucz(r.bucket, r.sciezka); (wg.get(k) ?? wg.set(k, []).get(k)!).push(r); }
  const widziane = new Set<string>();
  for (const z of zrodla) {
    if (!BUCKETY.includes(z.bucket) || bezpiecznaSciezka(z.sciezka) === null) { plan.pominiete++; continue; }
    const k = klucz(z.bucket, z.sciezka);
    if (widziane.has(k)) continue;
    widziane.add(k);
    const moje = (wg.get(k) ?? []).slice().sort((a, b) => b.id - a.id);
    const ten = moje.find((r) => taSama(z, r));
    if (ten) {
      if (ten.zrodlo_usuniete_at) plan.wrocily.push(ten.id);
      if (!ten.skopiowano_at && ten.proby < MAX_PROB && (!ten.proba_at || teraz - Date.parse(ten.proba_at) >= PONOW_PO_MS)) plan.ponow.push(ten);
      continue;
    }
    const wersja = wersjaZ(z.updated_at, z.etag);
    // the same label can only come from a version already recorded (e.g. a missing etag earlier) — nothing new to copy
    if (moje.some((r) => r.wersja === wersja)) continue;
    plan.nowe.push({
      bucket: z.bucket, sciezka: z.sciezka, wersja, etag: z.etag, zrodlo_updated_at: z.updated_at, rozmiar: z.rozmiar,
      kopia_sciezka: kopiaSciezka(z.bucket, wersja, z.sciezka), zastepuje: moje.map((r) => r.id),
    });
  }
  for (const r of rekordy) {
    if (!widziane.has(klucz(r.bucket, r.sciezka)) && !r.zrodlo_usuniete_at) plan.usuniete.push(r.id);
  }
  return plan;
}

// how much one run may take on: files, bytes, and whatever the clock allows (checked by the caller)
export function wLimicie<T extends { rozmiar: number | null }>(pozycje: T[], maxPlikow: number, maxBajtow: number): T[] {
  const out: T[] = [];
  let bajty = 0;
  for (const p of pozycje) {
    if (out.length >= maxPlikow) break;
    const b = Math.max(0, Number(p.rozmiar) || 0);
    if (out.length && bajty + b > maxBajtow) break;   // the first one always goes, however large
    out.push(p); bajty += b;
  }
  return out;
}

// retention in days from the setting {dni_po_usunieciu}; never less than a week, never more than ten years
export function dniRetencji(ust: unknown): number {
  const n = Number((ust as { dni_po_usunieciu?: unknown } | null)?.dni_po_usunieciu);
  return Number.isFinite(n) && n >= 7 && n <= 3650 ? Math.floor(n) : 90;
}
// a copy leaves when its source was deleted, or it was replaced by a newer version, more than `dni` days ago
// (never judged here for the attachments of e-mails)
export function doCzyszczenia(r: { bucket: string; zrodlo_usuniete_at: string | null; zastapiona_at: string | null }, teraz: number, dni: number): boolean {
  if (r.bucket === BUCKET_MAILE) return false;
  const granica = teraz - dni * 86400000;
  const stare = (v: string | null) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) && t <= granica; };
  return stare(r.zrodlo_usuniete_at) || stare(r.zastapiona_at);
}

export const poprawnySha = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

// what the administrator (and the daily watchdog) should hear about
export type Stan = { zbierz_ok_at: string | null; czeka_zewn: number; najstarszy_czekajacy_at: string | null; bledy: number };
export function problemy(s: Stan, teraz: number): string[] {
  const out: string[] = [];
  const t = s.zbierz_ok_at ? Date.parse(s.zbierz_ok_at) : NaN;
  if (!Number.isFinite(t)) out.push("Kopia plików: kopiowanie jeszcze ani razu nie zakończyło się poprawnie.");
  else if (teraz - t > 2 * 3600000) out.push(`Kopia plików: ostatnie poprawne kopiowanie ${Math.floor((teraz - t) / 3600000)} godz. temu (powinno być co 15 minut).`);
  const c = s.najstarszy_czekajacy_at ? Date.parse(s.najstarszy_czekajacy_at) : NaN;
  if (s.czeka_zewn > 0 && Number.isFinite(c) && teraz - c > 48 * 3600000) {
    out.push(`Kopia plików: ${s.czeka_zewn} plik(ów) czeka ponad 48 godz. na kopię zewnętrzną (hosting JDM) — sprawdź zadanie cron w panelu JDM.`);
  }
  if (s.bledy > 0) out.push(`Kopia plików: ${s.bledy} plik(ów) nie udało się skopiować.`);
  return out;
}
