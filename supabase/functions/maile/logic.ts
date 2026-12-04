// Wysłane e-maile — the rules of the registry (pure; tested in logic_test.ts and handlers_test.ts).

import { dostepny } from "../_shared/uprawnienia.ts";
import { bezpiecznaNazwa } from "../_shared/maile.ts";
import { adres, b64, bezCtl, nazwaAdres, slowo } from "../poczta/mime.ts";

// ---------------------------------------------------------------- who sees which row
// `dzial` of a row is a key of the catalogue: the person needs that key (with its section) — the key of the page or
// the mailbox the mail came from. One thing is wider than at the source: the send log of Poczta (poczta_wyslane) is
// for administrators there, here its rows are open to whoever has that mailbox (and so its "Wysłane" folder).
// Anything that is not on this list — null included — is for administrators only.
export const DZIALY: Record<string, string> = {
  "kadry.zgloszenia": "Kadry — komplety dokumentów",
  "kadry.kontrola": "Kadry — przypomnienia o terminach",
  "kadry.rozliczenia": "Kadry — raporty rozliczeń dla klientów",
  "ksiegowosc.windykacja": "Księgowość — wezwania do zapłaty",
  "klienci.rozsylki.dziennik": "Rozsyłki do klientów",
  "poczta.kadry": "Poczta — skrzynka Kadry",
  "poczta.ksiegowosc": "Poczta — skrzynka Księgowość",
};
// The send log of Poczta has always been the administrator's alone (RLS of poczta_wyslane): the registry does not open it wider.
export const TYLKO_ADMIN = new Set(["poczta.kadry", "poczta.ksiegowosc"]);
export const KLUCZ_KONTAKTY = "klienci.baza.kontakty";
export const DZIAL_ROZSYLKI = "klienci.rozsylki.dziennik";
export type Ja = { email: string; admin: boolean; meta: unknown };

export function wolno(ja: Ja, dzial: unknown): boolean {
  if (ja.admin) return true;
  return typeof dzial === "string" && Object.hasOwn(DZIALY, dzial) && !TYLKO_ADMIN.has(dzial) && dostepny(ja.meta, dzial);
}
export const dzialyOsoby = (ja: Ja): string[] => Object.keys(DZIALY).filter((d) => wolno(ja, d));
// The log of a broadcast shows clients' addresses masked; so does the registry, unless the person may see contacts.
export const pelneAdresy = (ja: Ja, dzial: unknown): boolean => ja.admin || dzial !== DZIAL_ROZSYLKI || dostepny(ja.meta, KLUCZ_KONTAKTY);
export const maskaAdresu = (a: string): string => a.replace(/^(.)[^]*?(@[^@]*)?$/, (_c, p, d) => p + "***" + (d ?? ""));

// ---------------------------------------------------------------- retention (the office's decision, in months)
// tresc = the text, zalaczniki = the copies of the files, zapis = the record itself (and a row of Poczta's send log).
export type Okresy = { tresc: number; zapis: number; zalaczniki: number };
export const DOMYSLNE: Okresy = { tresc: 84, zapis: 84, zalaczniki: 36 }, MAX_MIESIECY = 120;
// Nothing set = the defaults. Something set that makes no sense = null: nothing is deleted on a guess. The same when
// only a part is set: the older setting (36/36, no zalaczniki_miesiecy) must not delete at 36 what is now kept for 84.
export function okresy(v: unknown): Okresy | null {
  if (v === null || v === undefined) return { ...DOMYSLNE };
  if (typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>, x = [o.tresc_miesiecy, o.zapis_miesiecy, o.zalaczniki_miesiecy];
  if (!x.every((n): n is number => Number.isInteger(n))) return null;
  const [tresc, zapis, zalaczniki] = x;
  return tresc >= 1 && zalaczniki >= 1 && tresc <= zapis && zalaczniki <= zapis && zapis <= MAX_MIESIECY ? { tresc, zapis, zalaczniki } : null;
}
/** The start of a period of so many months, as the database counts it (31 May less 3 months = the end of February). */
export function odKiedy(miesiecy: number): string {
  const d = new Date(), dzien = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - miesiecy);
  d.setUTCDate(Math.min(dzien, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d.toISOString();
}
/** Is a mail of that time past a period? */
export const poOkresie = (czas: string, miesiecy: number): boolean => Date.parse(czas) < Date.parse(odKiedy(miesiecy));

// ---------------------------------------------------------------- the hold "nie usuwać — spór"
export const POWOD_MIN = 3, POWOD_MAX = 300;
/** The reason on one line; null when it is missing, too short or too long (never cut silently). */
export function powodWstrzymania(v: unknown): string | null {
  const s = typeof v === "string" ? bezCtl(v, POWOD_MAX + 1) : "";
  return [...s].length >= POWOD_MIN && s.length <= POWOD_MAX ? s.toWellFormed() : null;
}
/** What the next cleaning removes once the hold is lifted: "zapis" (everything), or "tresc" and "zalaczniki" (never for Poczta: it has no copies here). */
export function poZwolnieniu(w: { czas: string; zrodlo?: string; ma_tresc?: boolean; zalacznikow?: number }, o: Okresy | null): string[] {
  if (!o) return [];
  if (poOkresie(w.czas, o.zapis)) return ["zapis"];
  return [w.ma_tresc && poOkresie(w.czas, o.tresc) ? "tresc" : "", w.zalacznikow && w.zrodlo !== "poczta" && poOkresie(w.czas, o.zalaczniki) ? "zalaczniki" : ""].filter(Boolean);
}

// ---------------------------------------------------------------- filters from the page
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ID_POCZTY = /^p[1-9]\d{0,15}$/;
export const SCIEZKA = /^[0-9a-f]{64}\/[0-9a-f]{8}$/;
export const NA_STRONE = 50;
function dzien(v: unknown): string | null {
  if (typeof v !== "string" || !/^20\d\d-\d\d-\d\d$/.test(v)) return null;
  const d = new Date(v + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}
/** Midnight in Warsaw at the start of a day, `plus` days later, as a UTC instant. */
export function poczatekDnia(dzienIso: string, plus = 0): string {
  const utc = Date.parse(dzienIso + "T00:00:00Z") + plus * 86400000;
  const czas = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw", dateStyle: "short", timeStyle: "medium" });
  // the offset at that midnight: 1 or 2 hours (never changes at midnight itself)
  for (const h of [1, 2]) if (czas.format(new Date(utc - h * 3600000)).endsWith("00:00:00")) return new Date(utc - h * 3600000).toISOString();
  return new Date(utc).toISOString();
}
// deno-lint-ignore no-explicit-any
export function filtry(b: any): { ok: true; f: Record<string, unknown>; strona: number } | { ok: false; error: string } {
  const pusty = (v: unknown) => v === undefined || v === null || v === "";
  const od = pusty(b.od) ? null : dzien(b.od), do_ = pusty(b.do) ? null : dzien(b.do);
  if ((!pusty(b.od) && !od) || (!pusty(b.do) && !do_) || (od && do_ && od > do_)) return { ok: false, error: "Nieprawidłowy zakres dat." };
  if (!pusty(b.dzial) && b.dzial !== "inne" && !(typeof b.dzial === "string" && Object.hasOwn(DZIALY, b.dzial))) return { ok: false, error: "Nieznany dział." };
  if (!pusty(b.wynik) && !["ok", "blad", "niepewny"].includes(b.wynik)) return { ok: false, error: "Nieznany wynik." };
  if (!pusty(b.nip) && !/^\d{10}$/.test(String(b.nip))) return { ok: false, error: "Nieprawidłowy NIP." };
  if (!pusty(b.zgloszenie) && !UUID.test(String(b.zgloszenie))) return { ok: false, error: "Nieprawidłowe zgłoszenie." };
  const strona = Math.max(0, Math.min(400, Math.floor(Number(b.strona) || 0)));
  return {
    ok: true, strona,
    f: {
      p_szukaj: bezCtl(b.szukaj, 100).toLowerCase().split(" ").filter(Boolean).slice(0, 6),
      p_od: od ? poczatekDnia(od) : null, p_do: do_ ? poczatekDnia(do_, 1) : null,
      p_dzial: pusty(b.dzial) ? null : b.dzial, p_wynik: pusty(b.wynik) ? null : b.wynik,
      p_nip: pusty(b.nip) ? null : String(b.nip), p_zgloszenie: pusty(b.zgloszenie) ? null : String(b.zgloszenie),
      p_limit: NA_STRONE + 1, p_offset: strona * NA_STRONE, ...(b.wstrzymane === true ? { p_wstrzymane: true } : {}),
    },
  };
}

// ---------------------------------------------------------------- the copy as a file (.eml)
export type Czesc = { nazwa: string; typ: string; bytes: Uint8Array | null; rozmiar: number };
export type Kopia = { id: string; czas: string; od: string | null; do_adresy: string[]; dw: string[]; temat: string | null; tresc: string; message_id: string | null; wynik: string };
/** A message put together again from the stored parts — and saying so, in a header and at the top of the text.
 *  Without the blind copies: the file may be passed on (the page shows them to those who may see the row). */
export function budujEml(m: Kopia, pliki: Czesc[]): Uint8Array {
  const te = new TextEncoder(), linie = (b: Uint8Array) => b64(b).replace(/(.{76})(?=.)/g, "$1\r\n");
  // the value after "; name=": an ASCII stand-in and the exact name (RFC 2231)
  const plik = (par: string, nazwa: string) => {
    const n = bezpiecznaNazwa(nazwa), ascii = n.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/[^\x20-\x7e]|["\\]/g, "_");
    return `${par}="${ascii}"` + (ascii === n ? "" : `;\r\n ${par}*=UTF-8''${encodeURIComponent(n).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())}`);
  };
  const lista = (a: string[]) => a.map((x) => adres(x)).filter(Boolean).join(",\r\n ");
  const od = /^(.*?)\s*<([^<>]+)>$/.exec(m.od ?? ""), odAdres = adres(od ? od[2] : m.od);
  const h: string[] = ["X-Portal-Kopia: rejestr wyslanych e-maili; kopia odtworzona, nie oryginal", "X-Portal-Rejestr-Id: " + bezCtl(m.id, 60)];
  if (odAdres) h.push("From: " + nazwaAdres(od ? od[1].replace(/^"|"$/g, "") : "", odAdres));
  for (const [n, a] of [["To", m.do_adresy], ["Cc", m.dw]] as const) if (lista(a)) h.push(`${n}: ${lista(a)}`);
  h.push("Subject: " + slowo(m.temat ?? ""), "Date: " + new Date(m.czas).toUTCString().replace("GMT", "+0000"));
  if (m.message_id && /^<[\x21-\x3b\x3d\x3f-\x7e]{1,290}>$/.test(m.message_id)) h.push("Message-ID: " + m.message_id);
  h.push("MIME-Version: 1.0");
  const brak = pliki.filter((p) => !p.bytes);
  const wstep = "[KOPIA Z REJESTRU PORTALU — odtworzona z zapisanych części, to nie jest oryginalna wiadomość. Linki dostępowe, hasła i kody są usunięte z treści."
    + (m.wynik === "ok" ? "" : " Wysyłka tej wiadomości zakończyła się błędem.") + (brak.length ? " Bez kopii plików: " + brak.map((p) => bezpiecznaNazwa(p.nazwa)).join(", ") + "." : "") + "]\r\n\r\n";
  const tekst = `Content-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${linie(te.encode(wstep + m.tresc.replace(/\r?\n/g, "\r\n")))}`;
  const sa = pliki.filter((p) => p.bytes);
  if (!sa.length) return te.encode(h.join("\r\n") + "\r\n" + tekst + "\r\n");
  const g = "=_kopia_" + crypto.randomUUID().replace(/-/g, "");
  const czesci = [tekst, ...sa.map((p) => `Content-Type: ${/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(p.typ) ? p.typ : "application/octet-stream"};\r\n ${plik("name", p.nazwa)}\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment;\r\n ${plik("filename", p.nazwa)}\r\n\r\n${linie(p.bytes!)}`)];
  return te.encode(h.join("\r\n") + `\r\nContent-Type: multipart/mixed;\r\n boundary="${g}"\r\n\r\n` + czesci.map((c) => `--${g}\r\n${c}\r\n`).join("") + `--${g}--\r\n`);
}
