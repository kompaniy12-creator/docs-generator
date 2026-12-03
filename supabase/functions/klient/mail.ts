// The client profile's login and invitation e-mails, in the portal's layout (_shared/mail_html.ts).
// The link opens the client's profile: it is one-time, short-lived, and appears only in this mail — the button and the
// same address as text under it. index.ts sends it; the registry gets only that a mail went out (no text, no HTML).

import { blok, h, RODO_TEKST, ukladMaila } from "../_shared/mail_html.ts";

export const APP = "https://docgenerator.td-group.pl/klient/";
export const LINK_MIN = 20;
// the one-time login link: the client page and the token in the fragment (never sent to a server by the browser)
const LINK = /^https:\/\/docgenerator\.td-group\.pl\/klient\/#t=[A-Za-z0-9_-]{16,128}$/;

export function mailLogowania(link: string, invitation: boolean): { subject: string; text: string; html: string } {
  // only a link of the client page of the portal, the way makeLink() builds it: a wrong address never becomes a button
  if (!LINK.test(link)) throw new Error("mailLogowania: tylko link profilu klienta");
  const subject = invitation ? "Profil klienta TD Consulting Group — dostęp" : "Logowanie do profilu klienta TD Consulting Group";
  const wstep = invitation
    ? "biuro TD Consulting Group udostępniło Państwu profil klienta — podgląd pracowników, terminów dokumentów i spraw prowadzonych dla Państwa firmy."
    : "oto link do logowania w profilu klienta TD Consulting Group.";
  const text = `Dzień dobry,

${wstep}

Aby wejść, proszę otworzyć link (ważny ${LINK_MIN} minut, jednorazowy):
${link}

Przy pierwszym wejściu ustawią Państwo własne hasło — kolejne logowania odbywają się adresem e-mail i tym hasłem na stronie ${APP}

Jeżeli to nie Państwo prosili o logowanie, proszę zignorować tę wiadomość.

Pozdrawiamy
TD Consulting Group

${RODO_TEKST}`;
  const html = ukladMaila({
    tytul: subject,
    etykieta: "Profil klienta",
    zajawka: invitation ? "Dostęp do profilu klienta — link ważny " + LINK_MIN + " minut." : "Link do logowania — ważny " + LINK_MIN + " minut, jednorazowy.",
    tresc: h`${blok.akapit("Dzień dobry,")}
${blok.akapit(wstep)}
${blok.akapit(`Aby wejść, proszę kliknąć przycisk (link jest **ważny ${LINK_MIN} minut** i działa **jeden raz**):`)}
${blok.przycisk(invitation ? "Otwórz profil klienta" : "Zaloguj się do profilu", link)}
${blok.akapit(h`Przy pierwszym wejściu ustawią Państwo własne hasło — kolejne logowania odbywają się adresem e-mail i tym hasłem na stronie <a href="${APP}" style="color:#1B3F7F;text-decoration:underline">${APP}</a>`)}
${blok.notka("Jeżeli to nie Państwo prosili o logowanie, proszę zignorować tę wiadomość.")}
${blok.podpis("Pozdrawiamy", "TD Consulting Group")}`,
  });
  return { subject, text, html };
}
