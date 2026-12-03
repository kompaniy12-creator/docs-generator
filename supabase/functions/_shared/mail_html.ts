// The look of the portal's e-mails: one layout (logo, white card, firm footer with the RODO link) and a few blocks.
//
// RULE (owner, 2026-12-03): EVERY e-mail the portal sends — now and in future — uses ukladMaila(), attaches
// LOGO_ZALACZNIK() and ends its plain-text part with RODO_TEKST. The only exception is the Poczta module
// (poczta/index.ts): what staff write there is their own correspondence with their own signatures, sent as they
// wrote it. _shared/mail_html_test.ts fails for any sending function that does not follow this rule.
//
//   import { blok, h, kroki, ukladMaila, LOGO_ZALACZNIK } from "../_shared/mail_html.ts";
//   const html = ukladMaila({ tytul, zajawka, tresc: h`${blok.akapit("Dzień dobry,")}…` });
//   nodemailer: { …, text, html, attachments: [...pliki, LOGO_ZALACZNIK()] }, inside zRejestrem() as every portal mail
//
// Every mail keeps its plain-text version as the `text` part (and that text is what the registry stores, zRejestrem);
// the HTML only presents the same content. Email-safe: tables, inline styles, 600 px, no remote images (the logo is
// an inline CID attachment, mail_logo.ts), no scripts. Light colours are set on every cell with text, and the mail
// asks for the light scheme: a client that darkens it inverts background and text together, never white on nothing.
// The firm footer sits inside the card too, so no text depends on the outer background a dark client may drop.
// Values are escaped by h`…` (names of workers and firms come from what clients typed).

import { LOGO_PNG_B64, LOGO_PX } from "./mail_logo.ts";

export const KOLOR = { navy: "#1B3F7F", navyD: "#15315F", green: "#1FA84B", greenD: "#198D3F", tint: "#EEF3F9", tekst: "#1B2434", szary: "#5B6779", linia: "#E2E8F2" };
// (no quotes: the value goes into style attributes)
export const FONT = "-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif";
export const LOGO_CID = "logo-td@td-group.pl";
// the privacy notice, linked from every mail (owner, 2026-12-03)
export const RODO_URL = "https://docgenerator.td-group.pl/rodo.html";
export const RODO_TEKST = "Informacja o przetwarzaniu danych osobowych (RODO): " + RODO_URL;
export const FIRMA = "TD CONSULTING GROUP sp. z o.o. · ul. Stanisława Taczaka 24/301, 61-819 Poznań · KRS 0001136960 · NIP 7831916366";
export const KADRY = "kadry@td-group.pl";

let logo: Uint8Array | null = null;
/** The logo as a nodemailer attachment, shown in the HTML by its Content-ID (never a separate file for the reader). */
export function LOGO_ZALACZNIK() {
  logo ??= Uint8Array.from(atob(LOGO_PNG_B64.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  return { filename: "logo-td-consulting-group.png", content: logo, contentType: "image/png", cid: LOGO_CID, contentDisposition: "inline" as const };
}

// ---------------------------------------------------------------- escaping
/** HTML already made safe; anything else put into h`…` is escaped. */
export class Html { constructor(readonly s: string) {} toString() { return this.s; } }
export const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const wstaw = (v: unknown): string => v instanceof Html ? v.s : Array.isArray(v) ? v.map(wstaw).join("") : v === null || v === undefined || v === false ? "" : esc(v);
/** Tagged template: the literal parts are trusted HTML, every value is escaped (unless it is Html). */
export function h(lit: TemplateStringsArray, ...v: unknown[]): Html {
  return new Html(lit.reduce((a, s, i) => a + s + (i < v.length ? wstaw(v[i]) : ""), ""));
}
/** Text with **bold** parts (only in the mail's own wording, never around a client's value). */
export const pogrub = (t: string) => new Html(esc(t).replace(/\*\*(.+?)\*\*/g, `<strong style="color:${KOLOR.navy}">$1</strong>`));

// ---------------------------------------------------------------- blocks
const P = `margin:0 0 16px;font-family:${FONT};font-size:15px;line-height:1.6;color:${KOLOR.tekst}`;
export const blok = {
  akapit: (t: string | Html) => h`<p style="${P}">${typeof t === "string" ? pogrub(t) : t}</p>`,
  /** "Who and what": label / value rows on a light card. Rows with an empty value are left out. */
  dane: (wiersze: [string, unknown][]) => h`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px;border-collapse:separate;background:${KOLOR.tint};border-radius:10px" bgcolor="${KOLOR.tint}">
<tr><td style="padding:14px 18px">${wiersze.filter(([, w]) => String(w ?? "").trim()).map(([k, w]) => h`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td class="td-etyk" valign="top" width="120" style="padding:4px 10px 4px 0;font-family:${FONT};font-size:13px;line-height:1.5;color:${KOLOR.szary};width:120px">${k}</td>
<td valign="top" style="padding:4px 0;font-family:${FONT};font-size:15px;line-height:1.5;color:${KOLOR.tekst};font-weight:600;word-break:break-word">${w}</td></tr></table>`)}</td></tr></table>`,
  /** The highlighted "what to do" box with numbered steps. */
  kroki: (tytul: string, lista: string[]) => h`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;border-collapse:separate;background:#F1FAF4;border:1px solid #BFE6CC;border-left:4px solid ${KOLOR.green};border-radius:10px" bgcolor="#F1FAF4">
<tr><td style="padding:18px 20px 8px">
<p style="margin:0 0 14px;font-family:${FONT};font-size:13px;line-height:1.4;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${KOLOR.greenD}">Co zrobić</p>
<p style="margin:0 0 14px;font-family:${FONT};font-size:16px;line-height:1.45;font-weight:700;color:${KOLOR.navy}">${tytul}</p>
${lista.map((t, i) => h`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 10px"><tr>
<td valign="top" width="28" style="width:28px;padding:0 10px 0 0"><div style="width:24px;height:24px;line-height:24px;border-radius:12px;background:${KOLOR.navy};color:#FFFFFF;text-align:center;font-family:${FONT};font-size:13px;font-weight:700">${i + 1}</div></td>
<td valign="top" style="padding:2px 0 0;font-family:${FONT};font-size:15px;line-height:1.5;color:${KOLOR.tekst}">${pogrub(t)}</td></tr></table>`)}
</td></tr></table>`,
  /** A small navy heading over a block (a section, a person's text). */
  naglowek: (t: string) => h`<p style="margin:0 0 6px;font-family:${FONT};font-size:15px;line-height:1.4;font-weight:700;color:${KOLOR.navy}">${t}</p>`,
  /** A short titled section ("Dlaczego to ważne"). */
  sekcja: (tytul: string, t: string) => h`<p style="margin:0 0 6px;font-family:${FONT};font-size:15px;line-height:1.4;font-weight:700;color:${KOLOR.navy}">${tytul}</p><p style="${P}">${pogrub(t)}</p>`,
  /** A quiet note with a navy rule on the left. */
  notka: (t: string | Html) => h`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px"><tr>
<td style="border-left:3px solid ${KOLOR.navy};padding:2px 0 2px 14px;font-family:${FONT};font-size:14px;line-height:1.55;color:${KOLOR.szary}">${typeof t === "string" ? pogrub(t) : t}</td></tr></table>`,
  /** Plain text written by a person (a broadcast, a message from the site form): escaped, blank lines make
   *  paragraphs, single line breaks stay as <br>. Links stay text (the mail client may make them clickable). */
  tekst: (t: string) => new Html(String(t ?? "").replace(/\r\n?/g, "\n").trim().split(/\n[ \t]*\n\s*/).filter((a) => a.trim())
    .map((a) => h`<p style="${P};word-break:break-word">${a.split("\n").map((l, i) => i ? h`<br>${l}` : l)}</p>`.s).join("\n")),
  /** A list of items: a bold first line and a quieter second one; `pilne` marks an item with a small red label. */
  pozycje: (lista: { tytul: string; opis: string; pilne?: boolean }[]) => h`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px;border-collapse:separate;background:${KOLOR.tint};border-radius:10px" bgcolor="${KOLOR.tint}">
<tr><td style="padding:6px 18px">${lista.map((x, i) => h`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="top" style="padding:10px 0;${i ? `border-top:1px solid ${KOLOR.linia};` : ""}font-family:${FONT};font-size:15px;line-height:1.45;color:${KOLOR.tekst};word-break:break-word">
<strong style="color:${KOLOR.navy}">${x.tytul}</strong>${x.pilne ? h` <span style="display:inline-block;padding:1px 7px;border-radius:9px;background:#FDECEC;color:#B42318;font-size:11px;font-weight:700;letter-spacing:.04em;vertical-align:1px">PILNE</span>` : ""}<br>
<span style="font-size:14px;color:${KOLOR.szary}">${x.opis}</span></td></tr></table>`)}</td></tr></table>`,
  /** A clear button to an https:// address (a link of the portal), with the address as text under it for clients
   *  that block buttons. */
  przycisk: (etykieta: string, url: string) => {
    if (!/^https:\/\/[^\s"'<>]+$/.test(url)) throw new Error("przycisk: tylko adres https://");
    return h`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 14px"><tr>
<td align="center" bgcolor="${KOLOR.navy}" style="background:${KOLOR.navy};border-radius:8px">
<a href="${url}" target="_blank" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:15px;line-height:1.2;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px">${etykieta}</a></td></tr></table>
<p style="margin:0 0 20px;font-family:${FONT};font-size:13px;line-height:1.5;color:${KOLOR.szary}">Jeżeli przycisk nie działa, proszę skopiować ten adres do przeglądarki:<br>
<a href="${url}" target="_blank" style="color:${KOLOR.navy};text-decoration:underline;word-break:break-all">${url}</a></p>`;
  },
  /** The closing and the signature (the HR department unless another sender is named). */
  podpis: (pozdrowienie = "Pozdrawiamy", kto = "Dział kadr — TD Consulting Group") => h`<p style="margin:8px 0 4px;font-family:${FONT};font-size:15px;line-height:1.6;color:${KOLOR.tekst}">${pozdrowienie}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0"><tr>
<td style="border-top:2px solid ${KOLOR.green};padding:10px 0 0;font-family:${FONT};font-size:15px;line-height:1.5;color:${KOLOR.tekst}">
<strong style="color:${KOLOR.navy}">${kto}</strong><br>
<a href="mailto:${KADRY}" style="color:${KOLOR.navy};text-decoration:underline">${KADRY}</a></td></tr></table>`,
};

// ---------------------------------------------------------------- the layout
/** The whole document. `zajawka` is the preview line the inbox shows next to the subject; `etykieta` the department
 *  named in the header (Dział kadr by default). */
export function ukladMaila(o: { tytul: string; zajawka?: string; etykieta?: string; tresc: Html }): string {
  const w = LOGO_PX.w / 2, hh = LOGO_PX.h / 2;
  return h`<!DOCTYPE html>
<html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${o.tytul}</title>
<style>:root{color-scheme:light;supported-color-schemes:light}@media (max-width:620px){.td-karta{padding:22px 18px!important}.td-glowa{padding:14px 18px 10px!important}.td-stopka{padding:14px 18px 16px!important}.td-etyk{width:96px!important}.td-zew{padding:12px 8px!important}}</style></head>
<body style="margin:0;padding:0;background:${KOLOR.tint};-webkit-text-size-adjust:100%">
${o.zajawka ? h`<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${o.zajawka}</div>` : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${KOLOR.tint}" style="background:${KOLOR.tint}"><tr>
<td class="td-zew" align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;border-collapse:separate">
<tr><td height="4" bgcolor="${KOLOR.green}" style="height:4px;line-height:4px;font-size:0;background:${KOLOR.green};border-radius:12px 12px 0 0">&nbsp;</td></tr>
<tr><td class="td-glowa" bgcolor="#FFFFFF" style="background:#FFFFFF;padding:18px 32px 12px;border-bottom:1px solid ${KOLOR.linia}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td align="left" valign="middle"><img src="cid:${LOGO_CID}" width="${w}" height="${hh}" alt="TD Consulting Group" style="display:block;border-radius:6px;width:${w}px;height:${hh}px;border:0;outline:none;text-decoration:none;font-family:${FONT};font-size:16px;font-weight:700;color:${KOLOR.navy}"></td>
<td align="right" valign="middle" style="font-family:${FONT};font-size:13px;line-height:1.4;font-weight:600;color:${KOLOR.navy};white-space:nowrap">${o.etykieta ?? "Dział kadr"}</td>
</tr></table></td></tr>
<tr><td class="td-karta" bgcolor="#FFFFFF" style="background:#FFFFFF;padding:28px 32px 30px">
${o.tresc}
</td></tr>
<tr><td class="td-stopka" align="center" bgcolor="#F7F9FC" style="background:#F7F9FC;padding:16px 32px 18px;border-top:1px solid ${KOLOR.linia};border-radius:0 0 12px 12px;font-family:${FONT};font-size:12px;line-height:1.6;color:${KOLOR.szary}">
${FIRMA}<br>Kontakt: <a href="mailto:${KADRY}" style="color:${KOLOR.szary};text-decoration:underline">${KADRY}</a> · <a href="${RODO_URL}" style="color:${KOLOR.szary};text-decoration:underline">Informacja o przetwarzaniu danych (RODO)</a>
</td></tr>
</table></td></tr></table>
</body></html>`.s;
}
