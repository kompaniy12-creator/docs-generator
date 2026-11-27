-- Baza wiedzy: akta osobowe — what the file consists of and which documents the completeness check asks for.
-- Read in the consolidated texts through ELI on 2026-11-27: rozporządzenie MRPiPS z 10.12.2018 r. w sprawie
-- dokumentacji pracowniczej (t.j. Dz.U. 2026 poz. 474), Kodeks pracy (t.j. Dz.U. 2026 poz. 1245, stan prawny z
-- uwzględnieniem zmian do Dz.U. 2026 poz. 1046), ustawa o powierzaniu pracy cudzoziemcom (Dz.U. 2025 poz. 621).
-- Additive and re-runnable. Table akta_wymagania (akta_skany.sql) points at these entries.
insert into public.portal_wiedza (id, dzial, temat, tresc, podstawa, eli, zweryfikowano, kolejnosc) values
('akta-czesci', 'Akta osobowe', 'Pięć części akt osobowych (A–E)',
 $$Pracodawca prowadzi oddzielne akta osobowe dla każdego pracownika. Akta składają się z 5 części: A — oświadczenia i dokumenty dotyczące danych osobowych zgromadzone w związku z ubieganiem się o zatrudnienie oraz skierowania i orzeczenia lekarskie z badań osoby przyjmowanej do pracy; B — nawiązanie stosunku pracy i przebieg zatrudnienia; C — rozwiązanie albo wygaśnięcie stosunku pracy; D — odpis zawiadomienia o ukaraniu i inne dokumenty odpowiedzialności porządkowej; E — dokumenty kontroli trzeźwości lub kontroli na obecność środków działających podobnie do alkoholu. Portal dodaje własne oznaczenie „Z” dla dokumentów zleceniobiorcy — to nie jest część akt osobowych, bo zleceniobiorca nie ma ustawowych akt.$$,
 '§ 2 i § 3 rozporządzenia MRPiPS z 10.12.2018 r. w sprawie dokumentacji pracowniczej (t.j. Dz.U. 2026 poz. 474)', 'DU/2018/2369', '2026-11-27', 10),
('akta-badania-czesc', 'Akta osobowe', 'Badania lekarskie — część A czy B',
 $$Skierowanie i orzeczenie z badań wstępnych osoby przyjmowanej do pracy (także orzeczenie przejęte od poprzedniego pracodawcy) należą do części A. Skierowania i orzeczenia z badań okresowych i kontrolnych pracownika oraz z badań wstępnych przy przeniesieniu na inne stanowisko należą do części B. Orzeczenia z badań okresowych po ustaniu pracy z czynnikami rakotwórczymi lub pyłami zwłókniającymi — do części C.$$,
 '§ 3 pkt 1, pkt 2 lit. r i pkt 3 lit. g rozporządzenia w sprawie dokumentacji pracowniczej; art. 229 § 1, 1¹, 1², 2 i 5 Kodeksu pracy', 'DU/2018/2369', '2026-11-27', 12),
('akta-porzadek', 'Akta osobowe', 'Porządek w aktach: chronologia, numeracja, wykaz',
 $$Dokumenty w każdej części akt przechowuje się w porządku chronologicznym i numeruje, a każda część zawiera wykaz znajdujących się w niej dokumentów. W aktach papierowych przechowuje się odpisy lub kopie dokumentów przedłożonych przez kandydata lub pracownika, poświadczone przez pracodawcę (lub osobę upoważnioną) za zgodność z przedłożonym dokumentem.$$,
 '§ 4 ust. 1 i § 5 rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/2018/2369', '2026-11-27', 14),
('akta-skan-a-postac', 'Akta osobowe', 'Skan w portalu nie zmienia postaci akt na elektroniczną',
 $$Zmiana postaci dokumentacji pracowniczej z papierowej na elektroniczną wymaga sporządzenia odwzorowania cyfrowego (np. skanu) i opatrzenia go kwalifikowanym podpisem elektronicznym lub kwalifikowaną pieczęcią elektroniczną pracodawcy albo kwalifikowanym podpisem osoby upoważnionej, potwierdzającym zgodność z dokumentem papierowym; o zmianie postaci trzeba poinformować pracowników. Skany wgrywane do portalu są kopią roboczą do porządkowania i kontroli — akta papierowe pozostają oryginałem i nadal trzeba je przechowywać.$$,
 'art. 94⁸ § 1–2 i art. 94⁹ § 1 Kodeksu pracy', 'DU/1974/141', '2026-11-27', 16),
('akta-umowa', 'Akta osobowe', 'Umowa o pracę na piśmie',
 $$Umowę o pracę zawiera się na piśmie. Jeżeli nie zachowano formy pisemnej, pracodawca przed dopuszczeniem pracownika do pracy potwierdza mu na piśmie ustalenia co do stron umowy, rodzaju umowy i jej warunków. Umowa (albo potwierdzenie) należy do części B akt.$$,
 'art. 29 § 2 Kodeksu pracy; § 3 pkt 2 lit. b rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-27', 20),
('akta-informacja-warunki', 'Akta osobowe', 'Informacja o warunkach zatrudnienia — 7 dni',
 $$Pracodawca informuje pracownika w postaci papierowej lub elektronicznej o warunkach zatrudnienia nie później niż w terminie 7 dni od dnia dopuszczenia do pracy. Potwierdzenie poinformowania należy do części B akt.$$,
 'art. 29 § 3 pkt 1 Kodeksu pracy; § 3 pkt 2 lit. f rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-27', 22),
('akta-orzeczenie', 'Akta osobowe', 'Aktualne orzeczenie lekarskie',
 $$Pracodawca nie może dopuścić do pracy pracownika bez aktualnego orzeczenia lekarskiego stwierdzającego brak przeciwwskazań do pracy na określonym stanowisku. Badania przeprowadza się na podstawie skierowania wydanego przez pracodawcę. Portal pilnuje terminu następnego badania wpisanego w orzeczeniu i w Rejestrze.$$,
 'art. 229 § 4 i § 4a Kodeksu pracy', 'DU/1974/141', '2026-11-27', 24),
('akta-bhp-szkolenie', 'Akta osobowe', 'Szkolenie BHP przed dopuszczeniem do pracy',
 $$Pracodawca zapewnia przeszkolenie pracownika w zakresie bezpieczeństwa i higieny pracy przed dopuszczeniem go do pracy oraz szkolenia okresowe. Szkolenie przed dopuszczeniem nie jest wymagane, gdy pracownik podejmuje pracę na tym samym stanowisku, które zajmował u tego pracodawcy bezpośrednio przed kolejną umową. Dokumenty potwierdzające ukończenie szkolenia należą do części B akt.$$,
 'art. 237³ § 2 Kodeksu pracy; § 3 pkt 2 lit. h rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-27', 26),
('akta-bhp-zapoznanie', 'Akta osobowe', 'Potwierdzenie zapoznania się z przepisami BHP',
 $$Pracownik potwierdza w postaci papierowej lub elektronicznej zapoznanie się z przepisami oraz zasadami bezpieczeństwa i higieny pracy. Potwierdzenie należy do części B akt.$$,
 'art. 237⁴ § 3 Kodeksu pracy; § 3 pkt 2 lit. e rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-27', 28),
('akta-ryzyko', 'Akta osobowe', 'Informacja o ryzyku zawodowym',
 $$Pracodawca informuje pracowników o ryzyku zawodowym, które wiąże się z wykonywaną pracą, oraz o zasadach ochrony przed zagrożeniami. Potwierdzenie poinformowania należy do części B akt.$$,
 'art. 226 pkt 2 Kodeksu pracy; § 3 pkt 2 lit. f rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-27', 30),
('akta-dane-osobowe', 'Akta osobowe', 'Dane osobowe kandydata i pracownika',
 $$Od osoby ubiegającej się o zatrudnienie pracodawca żąda m.in. imienia i nazwiska, daty urodzenia i danych kontaktowych, a od pracownika dodatkowo m.in. adresu zamieszkania i numeru PESEL (a w razie jego braku — rodzaju i numeru dokumentu tożsamości). Oświadczenia lub dokumenty z tymi danymi (w praktyce kwestionariusz osobowy) należą do części A (kandydat) i B (pracownik) akt.$$,
 'art. 22¹ § 1 i § 3 Kodeksu pracy; § 3 pkt 1 i pkt 2 lit. a rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-27', 32),
('akta-regulamin', 'Akta osobowe', 'Zapoznanie z regulaminem pracy',
 $$Pracodawca, u którego obowiązuje regulamin pracy, zapoznaje pracownika z jego treścią przed dopuszczeniem do pracy; potwierdzenie zapoznania się należy do części B akt. Portal traktuje tę pozycję jako warunkową — dotyczy tylko firm, które mają regulamin pracy.$$,
 'art. 104³ § 2 Kodeksu pracy; § 3 pkt 2 lit. e rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-27', 34),
('akta-swiadectwo', 'Akta osobowe', 'Kopia świadectwa pracy w części C',
 $$W związku z rozwiązaniem lub wygaśnięciem stosunku pracy pracodawca wydaje pracownikowi świadectwo pracy w dniu ustania stosunku pracy, jeżeli nie zamierza nawiązać z nim kolejnego stosunku pracy w ciągu 7 dni. Kopię wydanego świadectwa pracy oraz oświadczenia związane z rozwiązaniem umowy przechowuje się w części C akt.$$,
 'art. 97 § 1 Kodeksu pracy; § 3 pkt 3 lit. a i d rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-27', 36)
on conflict (id) do update set dzial = excluded.dzial, temat = excluded.temat, tresc = excluded.tresc,
  podstawa = excluded.podstawa, eli = excluded.eli, zweryfikowano = excluded.zweryfikowano, kolejnosc = excluded.kolejnosc;

-- What a file should hold. poziom: wymagany = counted as a gap; warunkowy / zalecany = shown, never counted.
-- Rows for foreigners rest on entries verified earlier (cudz-dokument-pobytowy: art. 4 ust. 2–4; cudz-umowa-pisemna: art. 5 ust. 1).
insert into public.akta_wymagania (kod, nazwa, czesc, umowa, cudzoziemiec, po_ustaniu, poziom, typy, waznosc, termin_pole, wiedza_id, uwaga, kolejnosc) values
('kwestionariusz',     'Kwestionariusz osobowy / oświadczenie o danych osobowych', 'B', '{praca}', false, false, 'wymagany', '{kwestionariusz}', false, null, 'akta-dane-osobowe', null, 10),
('umowa_o_prace',      'Umowa o pracę (albo pisemne potwierdzenie warunków)', 'B', '{praca}', false, false, 'wymagany', '{umowa_o_prace}', false, null, 'akta-umowa', null, 20),
('informacja_warunki', 'Informacja o warunkach zatrudnienia', 'B', '{praca}', false, false, 'wymagany', '{informacja_warunki}', false, null, 'akta-informacja-warunki', null, 30),
('orzeczenie',         'Orzeczenie lekarskie (aktualne)', 'A', '{praca}', false, false, 'wymagany', '{orzeczenie_lekarskie}', true, 'p_badania_do', 'akta-orzeczenie', null, 40),
('szkolenie_bhp',      'Szkolenie BHP (karta szkolenia wstępnego / zaświadczenie)', 'B', '{praca}', false, false, 'wymagany', '{szkolenie_bhp}', false, null, 'akta-bhp-szkolenie', null, 50),
('zapoznanie_bhp',     'Potwierdzenie zapoznania się z przepisami BHP', 'B', '{praca}', false, false, 'wymagany', '{zapoznanie_bhp,szkolenie_bhp}', false, null, 'akta-bhp-zapoznanie', 'Często jest częścią karty szkolenia wstępnego — wtedy wystarczy karta.', 60),
('ryzyko_zawodowe',    'Potwierdzenie poinformowania o ryzyku zawodowym', 'B', '{praca}', false, false, 'wymagany', '{ryzyko_zawodowe}', false, null, 'akta-ryzyko', null, 70),
('regulamin',          'Potwierdzenie zapoznania się z regulaminem pracy', 'B', '{praca}', false, false, 'warunkowy', '{regulamin}', false, null, 'akta-regulamin', 'Tylko gdy u pracodawcy obowiązuje regulamin pracy.', 80),
('swiadectwo_pracy',   'Kopia wydanego świadectwa pracy', 'C', '{praca}', false, true, 'wymagany', '{swiadectwo_pracy}', false, null, 'akta-swiadectwo', null, 90),
('umowa_zlecenie',     'Umowa zlecenie / o dzieło', 'Z', '{zlecenie}', false, false, 'zalecany', '{umowa_zlecenie}', false, null, null, 'Praktyka biura: egzemplarz umowy w dokumentach zleceniobiorcy.', 100),
('cudz_umowa',         'Umowa pisemna z cudzoziemcem (zawarta przed dopuszczeniem do pracy)', null, '{praca,zlecenie}', true, false, 'wymagany', '{umowa_o_prace,umowa_zlecenie}', false, null, 'cudz-umowa-pisemna', null, 110),
('cudz_pobyt',         'Kopia ważnego dokumentu pobytowego', 'B', '{praca,zlecenie}', true, false, 'wymagany', '{dokument_pobytowy}', true, 'p_karta_do', 'cudz-dokument-pobytowy', null, 120),
('cudz_praca',         'Dokument uprawniający do pracy (zezwolenie, oświadczenie albo powiadomienie)', 'B', '{praca,zlecenie}', true, false, 'warunkowy', '{podstawa_pracy}', true, 'p_zezwolenie_do', 'cudz-nielegalne-powierzenie', 'Zależy od podstawy pobytu — część cudzoziemców ma swobodny dostęp do rynku pracy.', 130)
on conflict (kod) do update set nazwa = excluded.nazwa, czesc = excluded.czesc, umowa = excluded.umowa, cudzoziemiec = excluded.cudzoziemiec,
  po_ustaniu = excluded.po_ustaniu, poziom = excluded.poziom, typy = excluded.typy, waznosc = excluded.waznosc, termin_pole = excluded.termin_pole,
  wiedza_id = excluded.wiedza_id, uwaga = excluded.uwaga, kolejnosc = excluded.kolejnosc;
