-- Akta osobowe: a scan of a whole personnel file becomes one file per document.
-- Apply once against the shared TD CONSULTING GROUP project (before deploying the functions `skany` and the page).
--
-- The function `skany` cuts a filed PDF of one person by the pages of each document in its reading (no new reading)
-- and files every part as an ordinary document of the same worker, in the part of the files § 3 of the regulation on
-- employee documentation gives it. The original stays, marked status 'zrodlo': hidden from the lists and from the
-- completeness count (which reads status 'przypisany' only), retrievable from the worker's file.
--   rodzic  the original file a document was cut out of
--   zakres  its pages in the original ("3-4"); one part per range, so a repeated run cannot add a second copy

alter table public.akta_dokumenty drop constraint if exists akta_dokumenty_status_check;
alter table public.akta_dokumenty add constraint akta_dokumenty_status_check
  check (status in ('nowy', 'analiza', 'przypisany', 'do_sprawdzenia', 'blad', 'zrodlo'));
alter table public.akta_dokumenty add column if not exists rodzic uuid references public.akta_dokumenty (id) on delete set null;
alter table public.akta_dokumenty add column if not exists zakres text check (zakres is null or zakres ~ '^[0-9]{1,4}(-[0-9]{1,4})?$');
create unique index if not exists akta_dokumenty_rodzic_zakres on public.akta_dokumenty (rodzic, zakres) where rodzic is not null;

-- the rule behind the parts, for HR (Baza wiedzy)
insert into public.portal_wiedza (id, dzial, temat, tresc, podstawa, eli, zweryfikowano, kolejnosc) values
('akta-zlecenie-z', 'Akta osobowe', 'Dokumenty zleceniobiorcy nie są aktami osobowymi',
 $$Akta osobowe (części A–E) prowadzi się dla pracowników, czyli osób zatrudnionych na podstawie stosunku pracy. Dokumenty osoby wykonującej pracę na podstawie umowy zlecenia lub o dzieło (umowa, rachunki, oświadczenia, a także jej szkolenie BHP czy kopia dokumentu pobytowego) przechowuje się osobno — w portalu jako „Z”. Jeżeli ta sama osoba była później zatrudniona na umowę o pracę, dokumenty z okresu stosunku pracy trafiają do części A–E według § 3 rozporządzenia, a dokumenty umowy cywilnoprawnej zostają w „Z”. W każdej części dokumenty przechowuje się w porządku chronologicznym i numeruje.$$,
 'art. 2 i art. 94 pkt 9a Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245); § 3 i § 4 ust. 1 rozporządzenia w sprawie dokumentacji pracowniczej (t.j. Dz.U. 2026 poz. 474)', 'DU/2018/2369', '2026-11-27', 16)
on conflict (id) do update set dzial = excluded.dzial, temat = excluded.temat, tresc = excluded.tresc,
  podstawa = excluded.podstawa, eli = excluded.eli, zweryfikowano = excluded.zweryfikowano, kolejnosc = excluded.kolejnosc;
