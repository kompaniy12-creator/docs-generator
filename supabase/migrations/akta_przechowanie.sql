-- Akta osobowe — retention of a whole personnel file, its destruction or handing over, and the kept record of it.
-- Apply once against the shared TD CONSULTING GROUP project, before deploying the function `skany` and the page.
--
-- Read in ELI on 2026-11-28: art. 94 pkt 9b, art. 94⁴–94⁷ Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245); art. 7 ust. 2–3
-- ustawy z dnia 10 stycznia 2018 r. (Dz.U. 2018 poz. 357); art. 125a ust. 4–4b ustawy o emeryturach i rentach z FUS
-- (t.j. Dz.U. 2026 poz. 1533). The computation lives in the function (skany/przechowanie.ts); here only what HR decided
-- and what was done. NOTHING is destroyed on its own: the daily run (cron portal-akta-okresy -> skany "okresy") gives HR
-- one task per file whose time has come; a person with the key kadry.akta.niszczenie destroys or hands over.
--
-- akta_przechowanie — one row per person (worker_id = zatrudnienie_zgloszenia.id), only when HR set something:
--   koniec               the day the employment ended, when the Rejestr has none or another one (u_do of the contract)
--   okres / ria_rok      employment begun before 2019: '10_ria' (ZUS RIA filed in ria_rok: 10 years from the end of that
--                        year), '50' (earlier rules), '10' (confirmed: employment from 2019); empty = 10 from 2019, else
--                        50 until a person confirms
--   wstrzymanie          art. 94⁴: 'strona' (the employer is a party: kept until the final end, postepowanie_koniec),
--                        'wiadomosc' (the employer learned of a suit: +12 months, then the notice — zawiadomiono = the day
--                        the former employee received it; destroyed 30 days later if not collected)
--   wniosek_wydania      the day the former employee asked to collect the file: no destruction while it is set
--   stan / protokol_id   'zniszczono' | 'wydano' and the record of it (the row stays, the files are gone)
create table if not exists public.akta_przechowanie (
  worker_id           uuid primary key,
  updated_at          timestamptz not null default now(),
  updated_by          text,
  koniec              date,
  okres               text check (okres is null or okres in ('10', '10_ria', '50')),
  ria_rok             int check (ria_rok is null or ria_rok between 2019 and 2100),
  okres_kto           text,
  okres_at            timestamptz,
  wstrzymanie         text check (wstrzymanie is null or wstrzymanie in ('strona', 'wiadomosc')),
  wstrzymanie_powod   text check (wstrzymanie_powod is null or length(wstrzymanie_powod) <= 300),
  wstrzymanie_od      date,
  wstrzymanie_kto     text,
  postepowanie_koniec date,
  zawiadomiono        date,
  wniosek_wydania     date,
  zadanie_at          timestamptz,
  stan                text check (stan is null or stan in ('wydano', 'zniszczono')),
  protokol_id         uuid,
  niszczenie_at       timestamptz
);
-- niszczenie_at: a destruction / handing over is running (skany takes the row for 15 minutes: one run at a time)
alter table public.akta_przechowanie add column if not exists niszczenie_at timestamptz;
alter table public.akta_przechowanie enable row level security;
revoke all on public.akta_przechowanie from anon;
-- read with the files; every change goes through `skany` (checked and logged), never straight from the browser
revoke insert, update, delete, truncate, trigger, references on public.akta_przechowanie from authenticated;
drop policy if exists akta_przechowanie_select on public.akta_przechowanie;
create policy akta_przechowanie_select on public.akta_przechowanie for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.akta'));

-- The record of a destroyed or handed-over file (protokół zniszczenia / wydania): who, when, whose file, the employment,
-- how many documents of which parts, how, the legal basis. Never a document's name or content, never the PESEL.
-- Kept as the employer's proof of having met art. 94⁷ KP (RODO art. 5 ust. 2) — nothing may change or delete it.
create table if not exists public.akta_protokoly (
  id              uuid primary key default gen_random_uuid(),
  nr              text not null unique,
  created_at      timestamptz not null default now(),
  kto             text not null,
  rodzaj          text not null check (rodzaj in ('zniszczenie', 'wydanie')),
  worker_id       uuid not null,
  osoba           text not null,
  firma           text,
  nip             text,
  umowa           text,
  zatrudnienie_od date,
  zatrudnienie_do date,
  okres           text,
  okres_do        date,
  dokumentow      int not null default 0,
  plikow          int not null default 0,
  czesci          jsonb not null default '{}'::jsonb,
  podczesci       int not null default 0,
  sposob          text,
  komu            text,
  papier          text,
  uwagi           text,
  podstawa        text not null
);
create index if not exists akta_protokoly_worker on public.akta_protokoly (worker_id);
alter table public.akta_protokoly enable row level security;
revoke all on public.akta_protokoly from anon;
revoke insert, update, delete, truncate, trigger, references on public.akta_protokoly from authenticated;
drop policy if exists akta_protokoly_select on public.akta_protokoly;
create policy akta_protokoly_select on public.akta_protokoly for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.akta'));
create or replace function public.akta_protokoly_stale() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'akta_protokoly: protokołu nie można zmieniać ani usuwać'; end $$;
drop trigger if exists akta_protokoly_stale on public.akta_protokoly;
create trigger akta_protokoly_stale before update or delete on public.akta_protokoly for each row execute function public.akta_protokoly_stale();
drop trigger if exists akta_protokoly_stale_t on public.akta_protokoly;
create trigger akta_protokoly_stale_t before truncate on public.akta_protokoly for each statement execute function public.akta_protokoly_stale();

-- A destroyed or handed-over file stays closed, and a file being destroyed takes no new documents: no row of
-- akta_dokumenty may be added to (or moved into) that person's file, from the page or from the intake.
-- SECURITY DEFINER: the check must see akta_przechowanie whatever the caller's own rights.
create or replace function public.akta_teczka_zamknieta() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.worker_id is not null and (tg_op = 'INSERT' or new.worker_id is distinct from old.worker_id)
     and exists (select 1 from public.akta_przechowanie p where p.worker_id = new.worker_id
                 and (p.stan is not null or p.niszczenie_at > now() - interval '15 minutes')) then
    raise exception 'akta: teczka tej osoby została zniszczona albo wydana (albo jest właśnie niszczona)';
  end if;
  return new;
end $$;
revoke all on function public.akta_teczka_zamknieta() from public, anon, authenticated;
drop trigger if exists akta_teczka_zamknieta on public.akta_dokumenty;
create trigger akta_teczka_zamknieta before insert or update of worker_id on public.akta_dokumenty for each row execute function public.akta_teczka_zamknieta();

-- daily at 06:20 UTC (07:20 / 08:20 in Warsaw), after the morning runs: files whose time has come -> one HR task each
select cron.unschedule(jobname) from cron.job where jobname = 'portal-akta-okresy';
select cron.schedule('portal-akta-okresy', '20 6 * * *', $$select public.portal_cron_call('skany', 'okresy')$$);

-- the rules, for HR (Baza wiedzy)
insert into public.portal_wiedza (id, dzial, temat, tresc, podstawa, eli, zweryfikowano, kolejnosc) values
('akta-okres-przechowywania', 'Akta osobowe', 'Jak długo przechowuje się akta: 10 lat od końca roku ustania zatrudnienia',
 $$Dokumentację pracowniczą (akta osobowe i dokumentację w sprawach związanych ze stosunkiem pracy) przechowuje się przez okres zatrudnienia, a także przez 10 lat, licząc od końca roku kalendarzowego, w którym stosunek pracy uległ rozwiązaniu lub wygasł, chyba że odrębne przepisy przewidują dłużej. Przykład: umowa ustała 23.08.2024 — okres trwa do 31.12.2034. Jeżeli ten sam pracownik zostanie ponownie zatrudniony w tym okresie, dokumentację prowadzi się dalej, a okres liczy się od końca roku, w którym ustał stosunek pracy kończący się najpóźniej. W portalu okres liczy się od daty ustania z Rejestru (osoba w archiwum, „umowa do”) albo od daty wpisanej przez kadry w teczce.$$,
 'art. 94 pkt 9b i art. 94⁵ Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245)', 'DU/1974/141', '2026-11-28', 40),
('akta-przed-2019', 'Akta osobowe', 'Zatrudnienie sprzed 2019 r.: 50 lat albo 10 lat po raporcie ZUS RIA',
 $$Do stosunków pracy nawiązanych przed 1 stycznia 2019 r. okres przechowywania ustala się według przepisów obowiązujących przed tą datą — przyjmuje się 50 lat od zakończenia pracy u pracodawcy (wprost tak dla list płac i kart wynagrodzeń: art. 125a ust. 4 ustawy emerytalnej). Dla stosunków pracy nawiązanych po 31 grudnia 1998 r., a przed 1 stycznia 2019 r. okres skraca się do 10 lat, licząc od końca roku kalendarzowego, w którym pracodawca złożył za pracownika raport informacyjny (ZUS RIA). Raport nie obejmuje zatrudnienia sprzed 1999 r. — tam zostaje 50 lat. Tak samo listy płac i karty wynagrodzeń: 10 lat od końca roku zakończenia pracy u płatnika dla osób zgłoszonych po 31 grudnia 2018 r. albo po złożeniu raportu, w pozostałych przypadkach 50 lat od zakończenia pracy. W portalu teczka osoby zatrudnionej przed 2019 r. (albo bez daty rozpoczęcia w Rejestrze) czeka na potwierdzenie okresu przez kadry; do tego czasu liczy się 50 lat i nie można jej zniszczyć.$$,
 'art. 7 ust. 2–3 ustawy z dnia 10 stycznia 2018 r. o zmianie niektórych ustaw w związku ze skróceniem okresu przechowywania akt pracowniczych oraz ich elektronizacją (Dz.U. 2018 poz. 357); art. 125a ust. 4–4b ustawy o emeryturach i rentach z FUS (t.j. Dz.U. 2026 poz. 1533)', 'DU/2018/357', '2026-11-28', 41),
('akta-postepowanie-wstrzymanie', 'Akta osobowe', 'Dokumentacja jako dowód w postępowaniu: wstrzymanie zniszczenia',
 $$Jeżeli przechowywana dokumentacja pracownicza może stanowić lub stanowi dowód w postępowaniu, a pracodawca jest jego stroną — przechowuje ją do prawomocnego zakończenia postępowania, nie krócej jednak niż przez zwykły okres. Jeżeli pracodawca dowiedział się o wytoczeniu powództwa lub wszczęciu postępowania (nie będąc stroną) — okres przechowywania przedłuża się o 12 miesięcy; po ich upływie pracodawca zawiadamia byłego pracownika (papierowo lub elektronicznie) o możliwości odbioru dokumentacji w terminie 30 dni od otrzymania zawiadomienia oraz o jej zniszczeniu, jeżeli jej nie odbierze. W portalu: teczka → „Okres przechowywania” → „Wstrzymaj…” (z powodem, np. sygnaturą sprawy); zakończenie postępowania albo datę doręczenia zawiadomienia wpisuje kadrowa.$$,
 'art. 94⁴ Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245)', 'DU/1974/141', '2026-11-28', 42),
('akta-odbior-zniszczenie', 'Akta osobowe', 'Po okresie przechowywania: odbiór przez byłego pracownika albo zniszczenie',
 $$Wraz ze świadectwem pracy pracodawca informuje pracownika o okresie przechowywania dokumentacji, o możliwości jej odbioru do końca miesiąca kalendarzowego następującego po upływie tego okresu i o jej zniszczeniu, jeżeli jej nie odbierze. Po upływie terminu na odbiór pracodawca niszczy dokumentację w sposób uniemożliwiający odtworzenie jej treści — w ciągu 12 miesięcy; do czasu zniszczenia może ją wydać byłemu pracownikowi. Przykład: okres do 31.12.2034, odbiór do 31.01.2035, zniszczenie od 01.02.2035, najpóźniej 31.01.2036. Portal niczego nie usuwa sam: w dniu, od którego można zniszczyć, daje kadrom zadanie. Zniszczenie (albo wydanie) robi osoba z uprawnieniem „Niszczenie akt”, po wpisaniu nazwiska pracownika; portal usuwa wtedy wszystkie skany i wpisy dokumentów teczki i zapisuje protokół. Akta papierowe trzeba zniszczyć (albo wydać) osobno — np. przez firmę niszczącą dokumenty, z jej potwierdzeniem.$$,
 'art. 94⁶ i art. 94⁷ Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245)', 'DU/1974/141', '2026-11-28', 43),
('akta-protokol-zniszczenia', 'Akta osobowe', 'Protokół zniszczenia lub wydania akt — co zawiera i jak długo jest przechowywany',
 $$Po zniszczeniu albo wydaniu teczki portal zapisuje protokół z numerem: kto i kiedy, imię i nazwisko byłego pracownika, pracodawca, daty zatrudnienia, okres przechowywania, liczba dokumentów w każdej części, sposób zniszczenia (albo komu wydano), stan akt papierowych i podstawa prawna. Protokół nie zawiera numeru PESEL ani nazw czy treści dokumentów. Służy jako dowód, że pracodawca wykonał obowiązek zniszczenia (rozliczalność administratora), dlatego nie można go zmienić ani usunąć; wydruk dołącza się do dokumentacji firmy. Wpisy dziennika dostępu do akt tej osoby zostają według własnych terminów (otwarcia i pobrania — 3 lata).$$,
 'art. 94⁷ Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245); art. 5 ust. 1 lit. e i ust. 2 RODO', null, '2026-11-28', 44),
('akta-zleceniobiorcy-okres', 'Akta osobowe', 'Dokumenty zleceniobiorcy (Z): jak długo',
 $$Dokumenty zleceniobiorcy nie są aktami osobowymi i Kodeks pracy ich nie obejmuje. Płatnik składek przechowuje jednak listy płac, karty wynagrodzeń albo inne dowody, na podstawie których ustala się podstawę wymiaru emerytury lub renty, także osób na umowie zlecenia: 10 lat od końca roku kalendarzowego, w którym ubezpieczony zakończył pracę u płatnika (gdy zgłoszono go do ubezpieczeń po 31 grudnia 2018 r. albo złożono za niego raport informacyjny ZUS RIA), w przeciwnym razie 50 lat od zakończenia pracy. Portal liczy dla części Z ten sam okres co dla akt pracownika: 10 lat od końca roku, w którym umowa się skończyła.$$,
 'art. 125a ust. 4, 4a i 4b ustawy o emeryturach i rentach z FUS (t.j. Dz.U. 2026 poz. 1533) w zw. z art. 6 ust. 1 pkt 1 i 4 ustawy o systemie ubezpieczeń społecznych', null, '2026-11-28', 45)
on conflict (id) do update set dzial = excluded.dzial, temat = excluded.temat, tresc = excluded.tresc,
  podstawa = excluded.podstawa, eli = excluded.eli, zweryfikowano = excluded.zweryfikowano, kolejnosc = excluded.kolejnosc;
