// Client profile: the firm's own document templates (table klient_wzory, private bucket klient-wzory —
// migration klient_wzory.sql). The client uploads its final contract per position or an attachment
// (e.g. its own RODO clause); the office inserts the {{fields}} in the komplet generator
// (umowa-zlecenie.js) and saves it — only then is it used. Called from klientAkcja (portal.ts) after the
// NIP was checked against the account; the NIP and the storage path are never taken from the browser.
//
//   wzory          the firm's templates: name, contract type, kind, status in words, dates, who added it —
//                  never the text, the file path or another firm's rows
//   wzor_nowy      { nazwa, typ: zlecenie|praca, rodzaj: umowa|zalacznik, uwagi? } + one file (multipart `plik`):
//                  DOCX / DOC / PDF up to 10 MB, recognised by its bytes; stored as <nip>/<id>.<ext>, the row
//                  waits as 'do_przygotowania' (the database trigger forces it too); a task goes to the HR officer
//   wzor_wycofaj   { id }   the client's own upload while it still waits: row and file deleted, the task cancelled

import type { Deps, Konto, Odp, Plik } from "./portal.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
export const WZOR_MAX = 10 * 1024 * 1024; // as the bucket's file_size_limit
export const WZOR_NA_DOBE = 5, WZOR_CZEKA_MAX = 20;
export const BUCKET_WZORY = "klient-wzory";
const TYPY = ["zlecenie", "praca"], RODZAJE = ["umowa", "zalacznik"];
const MIME = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", doc: "application/msword", pdf: "application/pdf",
} as const;
export type RodzajWzoru = keyof typeof MIME;
export const STATUS_SLOWA: Record<string, string> = {
  do_przygotowania: "czeka na przygotowanie przez biuro", aktywny: "aktywny", archiwalny: "archiwalny",
};

const odp = (status: number, body: Any): Odp => ({ status, body });
const uuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
// control characters, markup and the generator's own {{ }} out; spaces folded
// deno-lint-ignore no-control-regex
const czysty = (v: unknown, max: number) => String(v ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ")
  .replace(/[<>{}]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
const nazwaPliku = (s: string) => czysty(s, 200).replace(/[\\/:*?"|]+/g, "_").slice(-150) || "wzor";

// ---------------------------------------------------------------- what the file really is
const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + b[i + 3] * 0x1000000;
type Wpis = { nazwa: string; flagi: number; metoda: number; dlugosc: number; off: number };
/** Entries of a ZIP file, from its central directory (what Word and mammoth read); null when it is not a sound ZIP. */
function zipWpisy(b: Uint8Array): Wpis[] | null {
  if (b.length < 22 || u32(b, 0) !== 0x04034b50) return null;
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (u32(b, i) === 0x06054b50) { e = i; break; }
  if (e < 0) return null;
  const ile = u16(b, e + 10), size = u32(b, e + 12), off = u32(b, e + 16);
  if (ile === 0xffff || off === 0xffffffff || off + size > e || ile > 20000) return null; // ZIP64 or broken
  const out: Wpis[] = [], dec = new TextDecoder();
  let p = off;
  for (let n = 0; n < ile; n++) {
    if (p + 46 > e || u32(b, p) !== 0x02014b50) return null;
    const nl = u16(b, p + 28), xl = u16(b, p + 30), cl = u16(b, p + 32);
    out.push({ nazwa: dec.decode(b.subarray(p + 46, p + 46 + nl)), flagi: u16(b, p + 8), metoda: u16(b, p + 10), dlugosc: u32(b, p + 20), off: u32(b, p + 42) });
    p += 46 + nl + xl + cl;
  }
  return out;
}
/** Names of the entries of a ZIP file; null when it is not a sound ZIP. */
export function zipNazwy(b: Uint8Array): string[] | null { return zipWpisy(b)?.map((w) => w.nazwa) ?? null; }
// one part of the ZIP unpacked (stored or deflate), at most `max` bytes; null when it cannot be read
async function zipCzesc(b: Uint8Array, w: Wpis, max: number): Promise<Uint8Array | null> {
  if (w.flagi & 1 || w.off + 30 > b.length || u32(b, w.off) !== 0x04034b50) return null; // encrypted or a lying directory
  const start = w.off + 30 + u16(b, w.off + 26) + u16(b, w.off + 28), dane = b.subarray(start, Math.min(b.length, start + w.dlugosc));
  if (w.metoda === 0) return dane.length <= max ? dane : null;
  if (w.metoda !== 8) return null;
  const czytnik = new Blob([dane as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const kawalki: Uint8Array[] = [];
  let razem = 0;
  try {
    for (;;) {
      const { done, value } = await czytnik.read();
      if (done) break;
      razem += value.length;
      if (razem > max) { await czytnik.cancel(); return null; }
      kawalki.push(value);
    }
  } catch { return null; }
  const out = new Uint8Array(razem);
  let i = 0;
  for (const k of kawalki) { out.set(k, i); i += k.length; }
  return out;
}
/** A DOCX that makes Word fetch something when the office opens it (a remote template, linked object or picture,
 *  sub-document, frame on a web or network address): '' when clean, otherwise the reason. Plain hyperlinks in the
 *  text and a template on the author's own disk are allowed. */
const ENCJE: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
const encje = (v: string) => v.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, k: string) =>
  k[0] !== "#" ? ENCJE[k.toLowerCase()] ?? m : String.fromCodePoint(Math.min(0x10ffff, k[1] === "x" || k[1] === "X" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10))));
export async function docxZewnetrzne(b: Uint8Array): Promise<string> {
  const wpisy = zipWpisy(b);
  if (!wpisy) return "typ";
  const rels = wpisy.filter((w) => /\.rels$/i.test(w.nazwa));
  if (rels.length > 200) return "typ";
  for (const w of rels) {
    const x = await zipCzesc(b, w, 2 * 1024 * 1024);
    if (!x) return "typ";
    for (const r of new TextDecoder().decode(x).match(/<(?:\w+:)?Relationship\b[^>]*>/g) ?? []) {
      // attributes read one by one (a value cannot pretend to be another attribute), entities decoded as Word does
      const a: Record<string, string> = {};
      for (const m of r.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[m[1]] = encje(m[2] ?? m[3]);
      if (String(a.TargetMode).toLowerCase() !== "external" || /\/hyperlink$/.test(a.Type ?? "")) continue;
      // a template or picture on the author's own disk ("C:\\Szablony\\Firma.dotx") reaches nothing; a web or network address does
      if (!/^(?:file:\/{3})?[a-z]:[\\/]/i.test(a.Target ?? "")) return "zewnetrzne";
    }
  }
  return "";
}
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
// "WordDocument" as the UTF-16 name of a stream in the OLE directory: an Excel or Outlook file is also OLE
const utf16 = (s: string) => new Uint8Array([...s].flatMap((c) => [c.charCodeAt(0), 0]));
const WORD_STRUMIEN = utf16("WordDocument"), VBA_STRUMIEN = utf16("_VBA_PROJECT");
function maBajty(b: Uint8Array, wzor: Uint8Array): boolean {
  outer: for (let i = 0; i + wzor.length <= b.length; i++) {
    for (let j = 0; j < wzor.length; j++) if (b[i + j] !== wzor[j]) continue outer;
    return true;
  }
  return false;
}
/** The bytes decide; the extension may only agree with them. */
export function sprawdzWzor(p: Plik): { ok: true; rodzaj: RodzajWzoru } | { ok: false; kod: string; error: string } {
  const zly = { ok: false as const, kod: "typ", error: "Dozwolone są tylko wzory w formacie DOCX (zalecany), DOC albo PDF." };
  const makra = { ok: false as const, kod: "makra", error: "Plik zawiera makra lub osadzone obiekty — prosimy zapisać wzór jako zwykły dokument DOCX." };
  if (!p.bytes.length) return { ok: false, kod: "pusty", error: "Plik jest pusty." };
  if (p.bytes.length > WZOR_MAX) return { ok: false, kod: "rozmiar", error: "Plik jest za duży — najwyżej 10 MB." };
  const b = p.bytes;
  let r: RodzajWzoru | "" = "";
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) r = "pdf";
  else if (OLE.every((x, i) => b[i] === x)) {
    // the OLE directory may lie anywhere in the file: the whole of it (10 MB at most) is searched
    if (!maBajty(b, WORD_STRUMIEN)) return zly;
    if (maBajty(b, VBA_STRUMIEN)) return makra;
    r = "doc";
  } else if (b[0] === 0x50 && b[1] === 0x4b) {
    const n = zipNazwy(b);
    if (!n || !n.includes("word/document.xml") || !n.includes("[Content_Types].xml")) return zly;
    // a macro-enabled document (.docm) renamed to .docx, ActiveX controls, embedded OLE objects (packaged programs)
    if (n.some((x) => /vbaProject\.bin$|activeX\/|embeddings\/.*\.bin$/i.test(x))) return makra;
    r = "docx";
  }
  if (!r) return zly;
  // any extension counts (not only short ones): the office downloads the file under this name
  const ext = (/\.([a-z0-9]+)$/i.exec(p.nazwa)?.[1] ?? "").toLowerCase();
  if (ext && ext !== r) return { ok: false, kod: "niezgodny", error: "Zawartość pliku nie odpowiada jego rozszerzeniu." };
  return { ok: true, rodzaj: r };
}

// ---------------------------------------------------------------- actions
function wiersz(w: Any) {
  const klienta = w.zrodlo === "klient";
  return {
    id: w.id, nazwa: w.nazwa, typ: w.typ, rodzaj: w.rodzaj, status: w.status, status_opis: STATUS_SLOWA[w.status] ?? w.status,
    zrodlo: klienta ? "klient" : "biuro", dodano: w.created_at ?? null, zmieniono: w.updated_at ?? null,
    // the file's own name only for what the firm sent itself; the office's files stay in the office
    plik: klienta ? w.plik_nazwa ?? null : null,
    mozna_wycofac: klienta && w.status === "do_przygotowania",
  };
}

export async function wzoryAkcja(d: Deps, k: Konto, nip: string, kl: { dane: Any | null; baza: Any | null }, akcja: string, body: Any, pliki: Plik[]): Promise<Odp> {
  if (akcja === "wzory") {
    // the office's archived templates are its own business; the firm's own uploads are shown in every state
    const lista = (await d.store.wzory(nip)).filter((w) => w.nip === nip && (w.zrodlo === "klient" || w.status !== "archiwalny"));
    // waiting ones first, then the newest
    lista.sort((a, b) => (b.status === "do_przygotowania" ? 1 : 0) - (a.status === "do_przygotowania" ? 1 : 0) || String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
    return odp(200, { wzory: lista.map(wiersz), limity: { mb: WZOR_MAX / 1048576, na_dobe: WZOR_NA_DOBE } });
  }
  if (!k.id) return odp(403, { error: "W podglądzie biura wzorów się nie przesyła." });

  if (akcja === "wzor_wycofaj") {
    if (!uuid(body.id)) return odp(404, { error: "Nie znaleziono wzoru." });
    const w = await d.store.wzor(body.id);
    if (!w || w.nip !== nip) return odp(404, { error: "Nie znaleziono wzoru." });
    if (w.zrodlo !== "klient" || w.status !== "do_przygotowania") return odp(409, { kod: "w_uzyciu", error: "Tego wzoru nie można już wycofać — biuro go przygotowało albo jest to wzór biura. Zmianę prosimy zgłosić przez „Napisz do biura”." });
    // deleted only while it still waits (the condition is repeated in the delete itself, against a parallel save by staff)
    const usuniety = await d.store.wzorUsun(w.id, nip);
    if (!usuniety) return odp(409, { kod: "w_uzyciu", error: "Tego wzoru nie można już wycofać — biuro go przygotowało albo jest to wzór biura. Zmianę prosimy zgłosić przez „Napisz do biura”." });
    if (usuniety.plik_path) await d.store.usun(BUCKET_WZORY, [usuniety.plik_path]);
    try { await d.store.zadanieAnuluj(`klient-wzor:${w.id}`); } catch (e) { console.error("zadanie", e); }
    await d.store.log(k, "wzor_wycofany", { nip, id: w.id, nazwa: w.nazwa });
    return odp(200, { ok: true });
  }

  // wzor_nowy
  const nazwa = czysty(body.nazwa, 120), typ = String(body.typ ?? ""), rodzaj = String(body.rodzaj ?? ""), uwagi = czysty(body.uwagi, 1000);
  if (nazwa.length < 2) return odp(400, { kod: "nazwa", error: "Wpisz nazwę wzoru, np. stanowisko („Kierowca”) albo „Załącznik nr 2 – klauzula RODO”." });
  if (!TYPY.includes(typ)) return odp(400, { kod: "typ_umowy", error: "Wybierz rodzaj umowy: umowa zlecenia albo umowa o pracę." });
  if (!RODZAJE.includes(rodzaj)) return odp(400, { kod: "rodzaj", error: "Wybierz, czy to wzór umowy, czy załącznik." });
  if (pliki.length !== 1) return odp(400, { kod: "liczba", error: "Dodaj jeden plik ze wzorem." });
  const s = sprawdzWzor(pliki[0]);
  if (!s.ok) return odp(s.kod === "rozmiar" ? 413 : 400, { kod: s.kod, error: s.error });
  const zewn = s.rodzaj === "docx" ? await docxZewnetrzne(pliki[0].bytes) : "";
  if (zewn === "typ") return odp(400, { kod: "typ", error: "Dozwolone są tylko wzory w formacie DOCX (zalecany), DOC albo PDF." });
  if (zewn) {
    return odp(400, { kod: "zewnetrzne", error: "Plik odwołuje się do zewnętrznych plików lub szablonów — prosimy zapisać wzór jako zwykły dokument DOCX bez połączonych obiektów." });
  }
  const teraz = d.now(), doby = new Date(teraz - 86400000).toISOString();
  const limit = () => odp(429, { kod: "limit", error: "Przesłano już dziś dużo wzorów. Kolejne prosimy przesłać jutro albo wysłać przez „Napisz do biura”." });
  if (await d.store.countLog(k.id, "wzor_nowy", doby) >= WZOR_NA_DOBE) return limit();
  const obecne = (await d.store.wzory(nip)).filter((w) => w.nip === nip);
  if (obecne.filter((w) => w.status === "do_przygotowania").length >= WZOR_CZEKA_MAX) {
    return odp(429, { kod: "czeka", error: "Biuro ma jeszcze do przygotowania wiele Państwa wzorów. Kolejne prosimy przesłać, gdy te zostaną przygotowane." });
  }
  const dubel = (w: Any) => w.status !== "archiwalny" && w.typ === typ && w.rodzaj === rodzaj && String(w.nazwa).trim().toLowerCase() === nazwa.toLowerCase();
  const duplikat = () => odp(409, { kod: "duplikat", error: "Firma ma już wzór o tej nazwie dla tego rodzaju umowy. Prosimy wybrać inną nazwę albo wycofać poprzedni wzór." });
  if (obecne.some(dubel)) return duplikat();
  // the attempt is written down before the file is stored and counted again: parallel uploads cannot all pass the
  // limit (each sees the others' entries; a refused or failed attempt counts too)
  const id = crypto.randomUUID();
  await d.store.log(k, "wzor_nowy", { nip, id, typ, rodzaj, plik: s.rodzaj, rozmiar: pliki[0].bytes.length });
  if (await d.store.countLog(k.id, "wzor_nowy", doby) > WZOR_NA_DOBE) return limit();

  // the id and the path are the server's own; whatever the browser sent as a path is never read;
  // the name the office downloads it under always ends with the real type
  const path = `${nip}/${id}.${s.rodzaj}`, nz = nazwaPliku(pliki[0].nazwa);
  const plikNazwa = nz.toLowerCase().endsWith(`.${s.rodzaj}`) ? nz : `${nz.slice(0, 144)}.${s.rodzaj}`;
  if (!await d.store.upload(BUCKET_WZORY, path, pliki[0].bytes, MIME[s.rodzaj])) return odp(502, { kod: "zapis", error: "Nie udało się zapisać pliku. Prosimy spróbować ponownie." });
  const wynik = await d.store.wzorInsert({
    id, nip, typ, rodzaj, nazwa, tresc: "", zrodlo: "klient", status: "do_przygotowania", klient_konto_id: k.id,
    plik_path: path, plik_nazwa: plikNazwa, uwagi: uwagi || null,
  });
  if (wynik !== "ok") {
    await d.store.usun(BUCKET_WZORY, [path]);
    return wynik === "duplikat" ? duplikat() : odp(500, { kod: "zapis", error: "Nie udało się zapisać wzoru. Prosimy spróbować ponownie." });
  }
  // the task for the HR officer of this client (else the default one), as a request from the profile
  const firma = kl.dane?.nazwa ?? kl.baza?.nazwa ?? `NIP ${nip}`;
  const kto = k.tg_user_id ? `${k.nazwa ?? "klient"} — Telegram` : k.email;
  let zadanie = false;
  try {
    const assignee = await d.store.assignee("kadry", String(kl.baza?.kadrowy ?? kl.dane?.kadrowy ?? "").trim());
    if (assignee) {
      const opis = [
        "Klient przesłał w profilu własny wzór dokumentu do kompletu.", `Firma: ${firma}, NIP ${nip}`, `Od: ${kto}`,
        `Wzór: ${nazwa} (${rodzaj === "zalacznik" ? "załącznik" : "umowa"}, ${typ === "praca" ? "umowa o pracę" : "umowa zlecenia"})`,
        `Plik: ${plikNazwa} (${s.rodzaj.toUpperCase()}, ${Math.max(1, Math.round(pliki[0].bytes.length / 1024))} KB)`, uwagi ? `Uwagi klienta: ${uwagi}` : "", "",
        "Generator kompletu: wpisz NIP firmy i rodzaj umowy, w edytorze wzorów wybierz ten wzór, „Wczytaj plik klienta” (DOCX; DOC i PDF — „Plik oryginalny” i przepisanie), sprawdź pola {{…}} i zapisz. Dopiero zapisany wzór jest używany.",
      ].filter((x, i) => x !== "" || i === 6).join("\n").slice(0, 4000);
      zadanie = !!await d.store.zadanieInsert({
        created_by: "system", assignee, tytul: `Wzór klienta do przygotowania: ${nazwa} — ${firma}`.slice(0, 200), opis, termin: null, pilne: false,
        zrodlo: "reczne", klucz: `klient-wzor:${id}`, link: "umowa-zlecenie.html",
      });
    }
  } catch (e) { console.error("zadanie", e); }
  if (!zadanie) await d.store.log(k, "wzor_bez_zadania", { nip, id });
  return odp(200, { ok: true, id, status: "do_przygotowania", status_opis: STATUS_SLOWA.do_przygotowania });
}
