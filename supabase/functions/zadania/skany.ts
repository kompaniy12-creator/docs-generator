// Signed scans of a komplet: did the client send them back, reminders to the client, the HR officer's task.
//
// wyslij-komplet keeps every send in payload.wyslano [{at, by, email, telegram, message_id, temat}]. Once a day (the
// `zadania` run, before its tasks) this step:
//   1. looks in the kadry@ mailbox table (poczta_wiadomosci, filled by the `poczta` function) for a reply to a komplet
//      mail — In-Reply-To / References (column `odwolania`) holding the komplet's Message-ID — WITH a scan attached
//      (a PDF, or an image of at least 40 kB: a logo in a signature is not a scan). The first one found is written to
//      payload.skany_wplynely {at, wiadomosc, zalaczniki}. Only mails of the current komplet file count, and only a sender
//      in the domain of the address it went to (not DMARC-failed). Nothing is accepted: the HR officer opens the mail, checks
//      the signatures and presses "Skany sprawdzone — podpisane, zatrudnij" in the card.
//   2. while status = 'wyslane', no scans, no "Wstrzymaj przypomnienia" (payload.przypomnienia_stop) and the firm is
//      still a client: a polite reminder to the address the komplet went to, as a reply in the same thread
//      (In-Reply-To / References = the komplet's Message-ID, no attachment). PRZYPOMNIENIA_PO days after the send,
//      then every PRZYPOMNIENIA_CO working days, at most PRZYPOMNIENIA_MAX, only on working days (Polish holidays:
//      ksieg-terminy.js). The whole sending is behind the setting portal_ustawienia 'skany_przypomnienia'
//      {wlaczone: true}; without it nothing goes out (the run only counts what would). The recipient and subject are
//      taken from the sent-mail registry (maile_wyslane), never from the payload alone; when the client base cannot be
//      read, nothing goes out.
//      One reminder number is claimed in portal_powiadomienia before it is sent (unique index, rodzaj 'skany_klient',
//      status 'ok'), so two runs never send it twice; a failed send turns the claim into 'blad' and is tried again on
//      a later day (BLEDY_MAX failures in all, then it stops). The card reads payload.przypomnienia_skany.
//   3. tasks for the HR officer of the firm (key skany:<id> while waiting, skany:<id>:wplynely once scans arrived) —
//      returned as specs; the run creates, renames and closes them with its other system tasks.
// No personal data goes to Telegram: task titles name the firm, never the worker (the rule of the `zadania` run).

import { blok, h, ukladMaila, RODO_TEKST } from "../_shared/mail_html.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
// deno-lint-ignore no-explicit-any
const KT = () => (globalThis as any).KsiegTerminy as { czyWolny(d: string): string };

export const PRZYPOMNIENIA_PO = 2;   // working days from the send to the first reminder
export const PRZYPOMNIENIA_CO = 3;   // working days between reminders
export const PRZYPOMNIENIA_MAX = 4;  // reminders per komplet, at most
export const BLEDY_MAX = 3;          // failed sends per komplet before the step gives up
export const SKAN_OBRAZ_MIN = 40 * 1024;
export const USTAWIENIE = "skany_przypomnienia";
const NADAWCA_BIURA = /@td-group\.pl$/i;

const plusDni = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
export const dzienWarszawa = (iso: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(new Date(iso));
const pl = (iso: string) => iso.split("-").reverse().join(".");
const plKrotko = (iso: string) => pl(iso).slice(0, 5);
export const roboczy = (iso: string) => !KT().czyWolny(iso);
/** The n-th working day after `iso` (n >= 1). */
export function dodajRobocze(iso: string, n: number): string {
  let d = iso;
  for (let i = 0; i < n;) { d = plusDni(d, 1); if (roboczy(d)) i++; }
  return d;
}
const MID = /^<[^<>\s]{1,290}>$/;
// one plain address (as wyslij-komplet's jedenAdres): no list, no display name, no header characters
const ADRES = /^[^\s@,;:<>()[\]"\\]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/i;
const domena = (a: unknown) => String(a ?? "").trim().toLowerCase().split("@")[1] ?? "";

// E-mail sends of the CURRENT komplet file (sent at or after it was generated; all of them when its time is unknown),
// as kompletStan in zatrudnienie-karta.js counts them: scans signed on an older file never count for a new one.
function wysylkiKompletu(p: Any): Any[] {
  const k = Date.parse(String(p?.komplet?.at ?? ""));
  return (Array.isArray(p?.wyslano) ? p.wyslano : []).filter((w: Any) => w && typeof w.email === "string" && ADRES.test(w.email)
    && MID.test(String(w.message_id ?? "")) && !isNaN(Date.parse(w.at)) && (isNaN(k) || Date.parse(w.at) >= k));
}
export type Wysylka = { at: string; dzien: string; email: string; message_id: string; temat: string };
/** The newest e-mail send of the komplet that has a Message-ID (the thread the reminders answer), or null. */
export function ostatniaWysylka(p: Any): Wysylka | null {
  const l = wysylkiKompletu(p);
  if (!l.length) return null;
  const w = l.sort((a: Any, b: Any) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  return { at: w.at, dzien: dzienWarszawa(w.at), email: w.email, message_id: w.message_id, temat: typeof w.temat === "string" ? w.temat : "" };
}
/** Message-IDs of every mail of the current komplet (a client may answer an earlier send of it). */
export const idsKompletu = (p: Any): string[] => [...new Set(wysylkiKompletu(p).map((w: Any) => String(w.message_id)))] as string[];
/** The addresses those mails went to: a reply with scans counts only from one of their domains. */
export const adresyKompletu = (p: Any): string[] => [...new Set(wysylkiKompletu(p).map((w: Any) => String(w.email).toLowerCase()))] as string[];

/** Is this attachment (poczta_wiadomosci.zalaczniki: {nazwa, typ, rozmiar}) a scan? */
export function toSkan(z: Any): boolean {
  const typ = String(z?.typ ?? "").toLowerCase(), nazwa = String(z?.nazwa ?? "").toLowerCase(), r = Number(z?.rozmiar ?? 0);
  if (typ === "application/pdf" || /\.pdf$/.test(nazwa)) return r > 0;
  return (/^image\//.test(typ) || /\.(jpe?g|png|heic|heif|tiff?|webp)$/.test(nazwa)) && r >= SKAN_OBRAZ_MIN;
}
export type Wiadomosc = { id: string; message_id: string; odwolania: string[]; od_adres: string | null; data: string | null; created_at: string; zalaczniki: Any[]; flagi: Any };
/** The first reply (oldest) to one of `ids` that carries scans; own, automatic, bounced, list and DMARC-failed mail
 *  never counts, and the sender must be in the domain of an address the komplet went to (`adresy`): someone outside
 *  the thread who learned the Message-ID cannot mark the scans as arrived and stop the reminders. A reply from another
 *  domain (an accountant's office) is not counted — the reminders go on and the HR officer pauses them in the card. */
export function odpowiedzZeSkanami(wiad: Wiadomosc[], ids: string[], adresy: string[]): { wiadomosc: Wiadomosc; zalaczniki: number } | null {
  const szukane = new Set(ids), domeny = new Set(adresy.map(domena).filter(Boolean));
  const ok = wiad.filter((m) => !ids.includes(m.message_id) && (m.odwolania ?? []).some((x) => szukane.has(x))
    && !m.flagi?.wlasna && !m.flagi?.auto && !m.flagi?.odbicie && !m.flagi?.lista && !m.flagi?.podejrzany
    && !NADAWCA_BIURA.test(m.od_adres ?? "") && domeny.has(domena(m.od_adres))
    && (m.zalaczniki ?? []).some(toSkan))
    .sort((a, b) => Date.parse(a.data ?? a.created_at) - Date.parse(b.data ?? b.created_at));
  return ok.length ? { wiadomosc: ok[0], zalaczniki: ok[0].zalaczniki.filter(toSkan).length } : null;
}

export type Przyp = { at: string; n: number; do: string; komplet: string; wynik: "ok" | "blad"; message_id?: string | null; blad?: string };
const przypomnienia = (p: Any, mid: string): Przyp[] => (Array.isArray(p?.przypomnienia_skany) ? p.przypomnienia_skany : []).filter((x: Any) => x && x.komplet === mid);
/** Reminders that went out for the current komplet mail. */
export const wyslanePrzypomnienia = (p: Any): Przyp[] => { const w = ostatniaWysylka(p); return w ? przypomnienia(p, w.message_id).filter((x) => x.wynik === "ok") : []; };

/** Why no reminder is due, or the number of the one that is. */
export function planPrzypomnienia(row: { status: string; payload: Any }, dzis: string): { n: number; wysylka: Wysylka } | { powod: string } {
  const p = row.payload ?? {};
  if (row.status !== "wyslane") return { powod: "status" };
  if (p.skany_wplynely) return { powod: "skany" };
  if (p.przypomnienia_stop) return { powod: "wstrzymane" };
  const w = ostatniaWysylka(p);
  if (!w) return { powod: "brak_maila" };
  if (!roboczy(dzis)) return { powod: "dzien_wolny" };
  const l = przypomnienia(p, w.message_id), ok = l.filter((x) => x.wynik === "ok"), bledy = l.filter((x) => x.wynik === "blad");
  if (ok.length >= PRZYPOMNIENIA_MAX) return { powod: "limit" };
  if (bledy.length >= BLEDY_MAX) return { powod: "bledy" };
  if (l.some((x) => dzienWarszawa(x.at) === dzis)) return { powod: "dzis" };
  const ostatni = ok.length ? dzienWarszawa(ok.at(-1)!.at) : null;
  const kiedy = ostatni ? dodajRobocze(ostatni, PRZYPOMNIENIA_CO) : dodajRobocze(w.dzien, PRZYPOMNIENIA_PO);
  return kiedy <= dzis ? { n: ok.length + 1, wysylka: w } : { powod: "za_wczesnie" };
}

/** Subject, text and HTML of a reminder (a reply in the komplet's thread); the HTML says the same as the text. */
export function tekstPrzypomnienia(worker: string, firma: string, w: Wysylka, n: number, potwierdzil: boolean) {
  // one header line whatever was stored (nodemailer folds it too)
  const temat = (w.temat || `Dokumenty do podpisu — ${worker}`).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim().slice(0, 200);
  const text = `Dzień dobry,

uprzejmie przypominamy o odesłaniu podpisanych dokumentów do zatrudnienia: ${worker}${firma ? ", " + firma.replace(/\.$/, "") : ""}. Komplet dokumentów wysłaliśmy ${pl(w.dzien)} na adres ${w.email}.
${potwierdzil ? "\nW formularzu zgłoszenia potwierdzili Państwo, że podpisane skany zostaną odesłane w odpowiedzi na wiadomość z kompletem.\n" : ""}
Prosimy o:
1. wydrukowanie dokumentów z tamtej wiadomości,
2. podpisanie ich przez pracownika oraz osobę reprezentującą firmę,
3. zeskanowanie wszystkich stron,
4. odesłanie skanów w odpowiedzi na tę wiadomość (przycisk „Odpowiedz”, skany jako załączniki).

Umowa musi być podpisana przed dopuszczeniem pracownika do pracy.

Jeżeli skany zostały już wysłane, dziękujemy i prosimy zignorować tę wiadomość. Gdyby brakowało dokumentów, wystarczy odpowiedzieć — prześlemy je ponownie.${n >= PRZYPOMNIENIA_MAX ? "\n\nTo ostatnie automatyczne przypomnienie." : ""}

Pozdrawiamy
Dział kadr — TD Consulting Group

${RODO_TEKST}`;
  const html = ukladMaila({
    tytul: temat,
    zajawka: "Przypomnienie: prosimy o odesłanie podpisanych skanów dokumentów do zatrudnienia.",
    tresc: h`${blok.akapit("Dzień dobry,")}
${blok.akapit(h`uprzejmie przypominamy o odesłaniu podpisanych dokumentów do zatrudnienia: <strong>${worker}</strong>${firma ? ", " + firma.replace(/\.$/, "") : ""}. Komplet dokumentów wysłaliśmy <strong>${pl(w.dzien)}</strong> na adres ${w.email}.`)}
${potwierdzil ? blok.notka("W formularzu zgłoszenia potwierdzili Państwo, że podpisane skany zostaną odesłane w odpowiedzi na wiadomość z kompletem.") : ""}
${blok.kroki("Prosimy o:", [
  "wydrukowanie dokumentów z tamtej wiadomości,",
  "podpisanie ich przez **pracownika** oraz **osobę reprezentującą firmę**,",
  "zeskanowanie wszystkich stron,",
  "odesłanie skanów **w odpowiedzi na tę wiadomość** (przycisk „Odpowiedz”, skany jako załączniki).",
])}
${blok.akapit("Umowa musi być podpisana przed dopuszczeniem pracownika do pracy.")}
${blok.akapit("Jeżeli skany zostały już wysłane, dziękujemy i prosimy zignorować tę wiadomość. Gdyby brakowało dokumentów, wystarczy odpowiedzieć — prześlemy je ponownie.")}
${n >= PRZYPOMNIENIA_MAX ? blok.notka("**To ostatnie automatyczne przypomnienie.**") : ""}
${blok.podpis()}`,
  });
  return { subject: /^re:/i.test(temat) ? temat : `Re: ${temat}`, text, html };
}

export type SpecSkany = { klucz: string; tytul: string; opis: string; termin: string; pilne: boolean; link: string; nip: string };
/** The HR officer's task about the scans of one submission, or null. `czysty` cleans free text (zadania/index.ts). */
export function zadanieSkanow(w: { id: string; worker_name: string | null; status: string; payload: Any }, dzis: string, czysty: (v: unknown, max: number) => string): SpecSkany | null {
  const p = w.payload ?? {};
  if (w.status !== "wyslane") return null;
  const wys = ostatniaWysylka(p);
  const firma = czysty(p.z_nazwa, 100) || "firma bez nazwy", osoba = czysty(w.worker_name, 120);
  const kto = osoba ? `Pracownik: ${osoba}. ` : "";
  const nip = String(p.z_nip ?? "").replace(/\D/g, "");
  const link = `zatrudnienie.html#z=${w.id}`;
  const s = p.skany_wplynely;
  if (s && typeof s === "object" && !isNaN(Date.parse(s.at))) {
    return { klucz: `skany:${w.id}:wplynely`, tytul: `Skany wpłynęły — sprawdź i oznacz jako podpisane — ${firma}`,
      opis: `${kto}Klient odpowiedział ${pl(dzienWarszawa(s.at))} na wiadomość z kompletem (załączniki: ${Number(s.zalaczniki) || 0}). Otwórz odpowiedź w Poczcie (kadry@), sprawdź podpisy pracownika i firmy na wszystkich stronach, a potem w zgłoszeniu kliknij „Skany sprawdzone — podpisane, zatrudnij”. Jeśli czegoś brakuje, odpowiedz klientowi.`,
      termin: dzienWarszawa(s.at), pilne: false, link, nip };
  }
  if (!wys) return null;
  const pierwsze = dodajRobocze(wys.dzien, PRZYPOMNIENIA_PO);
  if (dzis < pierwsze) return null; // the client has two working days before anyone is reminded
  const wyslane = wyslanePrzypomnienia(p);
  const stan = p.przypomnienia_stop ? "Przypomnienia do klienta wstrzymane w karcie zgłoszenia."
    : wyslane.length ? `Przypomnienia do klienta: ${wyslane.map((x) => pl(dzienWarszawa(x.at))).join(", ")}.` : "Przypomnień do klienta jeszcze nie wysłano.";
  return { klucz: `skany:${w.id}`, tytul: `Klient nie odesłał podpisanych skanów — ${firma}, wysłano ${plKrotko(wys.dzien)}, przypomnień: ${wyslane.length}`,
    opis: `${kto}Komplet wysłano ${pl(wys.dzien)} na adres ${wys.email}. ${stan} Skontaktuj się z klientem; gdy skany przyjdą inną drogą, sprawdź je i oznacz w zgłoszeniu „Skany sprawdzone — podpisane, zatrudnij”.`,
    termin: pierwsze, pilne: false, link, nip };
}

// ---------------------------------------------------------------- the step of the daily run
type Db = (path: string, init?: RequestInit) => Promise<Response>;
export type Mail = { do: string; temat: string; tekst: string; html?: string; inReplyTo: string; nip: string; firma: string; zgloszenie: string };
export type SkanyDeps = {
  db: Db;
  /** Sends one reminder (through zRejestrem); resolves to the new mail's Message-ID, throws on failure. */
  wyslij: (m: Mail) => Promise<string | null>;
  teraz: () => Date;
};
type Row = { id: string; worker_name: string | null; status: string; payload: Any };

async function ustawienie(d: SkanyDeps): Promise<boolean> {
  const r = await d.db(`portal_ustawienia?key=eq.${USTAWIENIE}&select=value`);
  const v = r.ok ? (await r.json())[0]?.value : (await r.body?.cancel(), null);
  return v?.wlaczone === true;
}
/** Messages of kadry@ that refer to any of these Message-IDs (in chunks: the ids go into the URL). */
async function odpowiedzi(d: SkanyDeps, ids: string[]): Promise<Wiadomosc[]> {
  const out: Wiadomosc[] = [];
  for (let i = 0; i < ids.length; i += 40) {
    const lista = ids.slice(i, i + 40).map((x) => `"${x.replace(/["\\]/g, "")}"`).join(",");
    const r = await d.db(`poczta_wiadomosci?skrzynka=eq.kadry&odwolania=ov.${encodeURIComponent("{" + lista + "}")}&select=id,message_id,odwolania,od_adres,data,created_at,zalaczniki,flagi&limit=1000`);
    if (!r.ok) { await r.body?.cancel(); throw new Error("poczta_wiadomosci: " + r.status); }
    out.push(...await r.json());
  }
  return out;
}
async function zmien(d: SkanyDeps, id: string, zmiany: Any, oczekiwane: Any): Promise<Any> {
  const r = await d.db("rpc/zatrudnienie_payload_zmien", { method: "POST", body: JSON.stringify({ p_id: id, p_zmiany: zmiany, p_oczekiwane: oczekiwane }) });
  return r.ok ? await r.json() : (await r.body?.cancel(), { ok: false, powod: "http " + r.status });
}
// a reminder appended to the payload's list; a list changed meanwhile is read again (twice at most)
async function dopisz(d: SkanyDeps, row: Row, wpis: Przyp): Promise<void> {
  let teraz = Array.isArray(row.payload?.przypomnienia_skany) ? row.payload.przypomnienia_skany : null;
  for (let i = 0; i < 3; i++) {
    const w = await zmien(d, row.id, { przypomnienia_skany: [...(teraz ?? []), wpis] }, { przypomnienia_skany: teraz });
    if (w?.ok) { row.payload = w.payload; return; }
    if (w?.powod !== "konflikt") break;
    teraz = w.konflikt?.przypomnienia_skany ?? null;
  }
  console.error("skany: przypomnienie nie zapisane w zgłoszeniu");
}
// null when the base cannot be read: then nothing is sent (a firm whose service ended is never reminded by mistake)
async function zakonczeni(d: SkanyDeps, dzis: string): Promise<Set<string> | null> {
  try {
    const r = await d.db(`klienci_baza?select=nip&status=eq.zakonczony&koniec_od=lte.${dzis}`);
    if (!r.ok) { await r.body?.cancel(); return null; }
    const s = new Set<string>();
    for (const k of await r.json()) if (k.nip) s.add(String(k.nip));
    return s;
  } catch (e) { console.error("klienci_baza", e instanceof Error ? e.name : "error"); return null; }
}
// The komplet mail as the sent-mail registry has it (maile_wyslane: written by the functions only, no portal user can
// change it): the reminder goes only to the one address that mail really went to for this submission, with its
// subject. The payload's send log is writable by HR (and its keys by nobody else), so it never decides the recipient.
async function zRejestru(d: SkanyDeps, zgloszenie: string, mid: string): Promise<{ do: string; temat: string } | null> {
  const r = await d.db(`maile_wyslane?funkcja=eq.wyslij-komplet&rodzaj=eq.komplet&wynik=eq.ok&message_id=eq.${encodeURIComponent(mid)}&zgloszenia=cs.${encodeURIComponent("{" + zgloszenie + "}")}&select=do_adresy,temat&limit=1`);
  if (!r.ok) { await r.body?.cancel(); return null; }
  const m = (await r.json())[0], l = Array.isArray(m?.do_adresy) ? m.do_adresy : [];
  return l.length === 1 && typeof l[0] === "string" && ADRES.test(l[0]) ? { do: l[0], temat: typeof m.temat === "string" ? m.temat : "" } : null;
}

/** Steps 1 and 2 for the rows of the run (their payloads are updated in place). dry: reads only. */
export async function skanyKrok(d: SkanyDeps, rows: Row[], dzis: string, dry: boolean) {
  const info = { wplynely: 0, przypomnienia: 0, doWyslania: 0, bledy: 0, wlaczone: false, bezRejestru: 0, bezBazy: false };
  const czekaja = rows.filter((r) => r.status === "wyslane" && !r.payload?.skany_wplynely && idsKompletu(r.payload).length);
  // 1. replies with scans
  const ids = [...new Set(czekaja.flatMap((r) => idsKompletu(r.payload)))];
  const wiad = ids.length ? await odpowiedzi(d, ids) : [];
  for (const r of czekaja) {
    const hit = odpowiedzZeSkanami(wiad, idsKompletu(r.payload), adresyKompletu(r.payload));
    if (!hit) continue;
    info.wplynely++;
    const s = { at: new Date(Date.parse(hit.wiadomosc.data ?? "") || Date.parse(hit.wiadomosc.created_at)).toISOString(), wiadomosc: hit.wiadomosc.id, zalaczniki: hit.zalaczniki };
    if (dry) { r.payload = { ...r.payload, skany_wplynely: s }; continue; }
    const w = await zmien(d, r.id, { skany_wplynely: s }, { skany_wplynely: null });
    if (w?.ok) r.payload = w.payload;
    else if (w?.powod === "konflikt") r.payload = { ...r.payload, skany_wplynely: w.konflikt.skany_wplynely };
  }
  // 2. reminders to the client
  info.wlaczone = await ustawienie(d);
  const koniec = await zakonczeni(d, dzis);
  info.bezBazy = !koniec;
  for (const r of rows) {
    const plan = planPrzypomnienia(r, dzis);
    if (!("n" in plan)) continue;
    const p = r.payload ?? {}, nip = String(p.z_nip ?? "").replace(/\D/g, "");
    if (nip && koniec?.has(nip)) continue;
    info.doWyslania++;
    if (dry || !info.wlaczone || !koniec) continue;
    const reg = await zRejestru(d, r.id, plan.wysylka.message_id);
    if (!reg || reg.do.toLowerCase() !== plan.wysylka.email.toLowerCase()) { info.bezRejestru++; continue; }
    plan.wysylka = { ...plan.wysylka, email: reg.do, temat: reg.temat };
    // the claim: one row per submission / komplet mail / reminder number with status 'ok' (unique index)
    const claim = await d.db("portal_powiadomienia?select=id", {
      method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({ rodzaj: "skany_klient", nip: nip || null, worker_id: r.id, doc_key: ("skany:" + plan.wysylka.message_id).slice(0, 300), doc_date: plan.wysylka.dzien, prog: plan.n, kanal: "mail", adresat: plan.wysylka.email, status: "ok", wyslal: "auto" }),
    });
    const claimId = claim.ok ? (await claim.json())[0]?.id : (await claim.body?.cancel(), null);
    if (!claimId) continue; // sent already by another run (or the log cannot be written: nothing goes out uncounted)
    const m = tekstPrzypomnienia(String(r.worker_name ?? ""), String(p.z_nazwa ?? ""), plan.wysylka, plan.n, typeof p.potw_skany === "string" && !!p.potw_skany);
    let mid: string | null = null, blad = "";
    try { mid = await d.wyslij({ do: plan.wysylka.email, temat: m.subject, tekst: m.text, html: m.html, inReplyTo: plan.wysylka.message_id, nip, firma: String(p.z_nazwa ?? ""), zgloszenie: r.id }); }
    catch (e) { blad = String((e as Any)?.code ?? (e as Any)?.responseCode ?? "blad").slice(0, 40); }
    if (blad) {
      info.bledy++;
      await (await d.db(`portal_powiadomienia?id=eq.${claimId}`, { method: "PATCH", body: JSON.stringify({ status: "blad", blad }) })).body?.cancel();
    } else info.przypomnienia++;
    await dopisz(d, r, { at: d.teraz().toISOString(), n: plan.n, do: plan.wysylka.email, komplet: plan.wysylka.message_id, wynik: blad ? "blad" : "ok", message_id: mid, ...(blad ? { blad } : {}) });
  }
  return info;
}
