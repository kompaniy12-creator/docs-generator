# Kopia zewnętrzna plików portalu (hosting JDM)

Druga, niezależna kopia plików z magazynu portalu (skany dokumentów pracowników, akta osobowe, podpisane
dokumenty, umowy klientów, załączniki wysłanych e-maili). Pierwsza kopia powstaje automatycznie w Supabase (funkcja `kopia`, bucket `kopie`,
co 15 minut); ten skrypt pobiera ją na konto hostingowe biura w JDM (Polska) i potwierdza sumą SHA-256.

| Gdzie | Co |
|---|---|
| `~/kopie-portal/pull.php` | skrypt (wzorzec: `tools/kopia-jdm/pull.php` w repozytorium — bez klucza) |
| `~/kopie-portal/.klucz` | klucz `KOPIA_KEY` (chmod 600) — ten sam co sekret funkcji `kopia` |
| `~/kopie-portal/pliki/<bucket>/<wersja>/<ścieżka>` | pobrane pliki (katalogi 700, pliki 600, poza `public_html`) |
| `~/kopie-portal/log.txt` | jedna linia na uruchomienie (rotacja przy 1 MB → `log.1.txt`) |

## Uruchomienie ręczne

    ssh jdm-tdgroup '/usr/bin/php83 ~/kopie-portal/pull.php'

Wynik to jedna linia, np. `ok pobrano=3 bajty=51234 bledy=0 usunieto=0 zostalo=0 czas=2s`.
Skrypt można uruchamiać dowolnie często — pobiera tylko to, czego jeszcze nie potwierdził.

## Cron (panel JDM — dodaje właściciel konta)

`crontab` z powłoki na tym hostingu nie działa; zadanie dodaje się w panelu JDM (Zadania cron / Cron jobs),
co godzinę:

    17 * * * * /usr/bin/php83 /home/omiqjtac/kopie-portal/pull.php >/dev/null 2>&1

Jeśli panel ma osobne pola: minuta `17`, godzina `*`, dzień `*`, miesiąc `*`, dzień tygodnia `*`,
polecenie `/usr/bin/php83 /home/omiqjtac/kopie-portal/pull.php >/dev/null 2>&1`.

## Aktualizacja skryptu po zmianie w repozytorium

    ssh jdm-tdgroup 'umask 077; cat > ~/kopie-portal/pull.php && /usr/bin/php83 -l ~/kopie-portal/pull.php' < tools/kopia-jdm/pull.php

## Jak przywrócić plik

1. Plik usunięty w portalu (do 90 dni wstecz; załączniki e-maili — niżej) — w konsoli przeglądarki na dowolnej stronie portalu, jako administrator:

       const kopia = async (b) => { const { data } = await sb.auth.getSession(); const r = await fetch(sb.supabaseUrl + '/functions/v1/kopia', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: sb.supabaseKey, Authorization: 'Bearer ' + data.session.access_token }, body: JSON.stringify(b) }); return r.json(); };
       await kopia({ action: 'stan' });                                  // stan kopii
       await kopia({ action: 'lista', usuniete: true });                 // albo { fraza: 'fragment nazwy' }, { bucket: 'akta-osobowe' }
       await kopia({ action: 'przywroc', id: 123 });                     // id z listy

   Plik wraca na swoje miejsce w magazynie; istniejącego pliku funkcja nigdy nie nadpisuje. Przywracany jest sam plik —
   jeśli usunięto też wpis w bazie (np. całe zgłoszenie), wpis trzeba odtworzyć osobno (kopia zapasowa bazy).
   Załącznik e-maila (bucket `maile-wyslane`) funkcja przywraca tylko wtedy, gdy wiadomość w rejestrze nadal używa
   dokładnie tej ścieżki, a plik nie jest przeznaczony do usunięcia. Pliku usuniętej wiadomości nie da się tak przywrócić.
2. Awaria Supabase / brak kopii w buckecie `kopie` — plik leży na JDM:
   `scp jdm-tdgroup:'kopie-portal/pliki/<bucket>/<wersja>/<ścieżka>' .` i wgranie go z powrotem do właściwego bucketu.
   Do `maile-wyslane` nie wgrywaj pliku, którego nie używa żadna wiadomość: sprzątanie nigdy by go nie usunęło.

## Retencja i RODO

- Kopia pliku usuniętego w portalu (i starsza wersja pliku nadpisanego) jest kasowana po 90 dniach
  (`portal_ustawienia`, klucz `kopie`: `{"dni_po_usunieciu": 90}`); codzienne zadanie `sprzataj` usuwa ją z bucketu
  `kopie`, a przy następnym uruchomieniu ten skrypt usuwa ją także z JDM. Poza tym skrypt niczego nie kasuje.
- Załączniki wysłanych e-maili (`maile-wyslane`) mają osobną zasadę (30 dni, stała `DNI_MAILE` w `kopia/logic.ts`):
  kopia znika z `kopie`, gdy pliku nie ma już w magazynie i od 30 dni nic go nie używa. Dni liczą się od nocnego
  sprzątania, które to stwierdziło, więc w praktyce trwa to około 30 dni. Potem, jak wyżej, kopia znika z JDM.
  Dopóki jakaś wiadomość używa pliku (także oznaczona „nie usuwać”), jego kopia zostaje, nawet jeśli plik zniknął przez
  awarię. Gdy nie da się sprawdzić, czy plik jest używany, żadna kopia z tego bucketu nie jest kasowana
  (`maile_sprawdzone: false` w dzienniku kopii).
- Lista do usunięcia z JDM obejmuje 120 dni: jeśli skrypt nie działa dłużej, te pliki trzeba usunąć z JDM ręcznie.
- Dostęp: bucket `kopie` i tabele `kopie_*` — tylko klucz serwisowy (brak polityk); katalog na JDM — tylko konto
  hostingowe biura. Klucz `KOPIA_KEY` pozwala pobrać wyłącznie pliki czekające na potwierdzenie (linki ważne 10 minut).
- Wymiana klucza: `openssl rand -hex 32` → `supabase secrets set KOPIA_KEY=…` → ten sam ciąg do `~/kopie-portal/.klucz`.

Konto: strona td-group.pl na JDM (web13.jdm.pl:2233, użytkownik omiqjtac; alias SSH `jdm-tdgroup`, klucz ~/.ssh/jdm_tdgroup_ed25519). Przeniesione 27.11.2026 z konta strony twojadecyzja.pl — tam zadanie cron jest wyłączone, a folder usunięty.
