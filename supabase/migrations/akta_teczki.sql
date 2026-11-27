-- Akta osobowe — the file explorer as a working tool: "Dokumenty pracownicze" as a section of its own, moving documents
-- between parts and people, and a trail of who moved and who opened or downloaded what.
-- Apply once against the shared TD CONSULTING GROUP project, before deploying the function `skany` and the page.
--
-- 'P' — Dokumenty pracownicze poza aktami osobowymi: the documentation in matters related to the employment
-- relationship that § 6 of the regulation on employee documentation (t.j. Dz.U. 2026 poz. 474) keeps apart from the
-- personnel file (working-time records, leave, the pay card, work clothing), and other papers of a worker that belong
-- to no part A–E (certificates, tax and PPK forms). Like 'Z' it is ours, not a part of the personnel file.

alter table public.akta_dokumenty drop constraint if exists akta_dokumenty_czesc_check;
alter table public.akta_dokumenty add constraint akta_dokumenty_czesc_check
  check (czesc is null or czesc in ('A', 'B', 'C', 'D', 'E', 'P', 'Z'));
alter table public.akta_wymagania drop constraint if exists akta_wymagania_czesc_check;
alter table public.akta_wymagania add constraint akta_wymagania_czesc_check
  check (czesc in ('A', 'B', 'C', 'D', 'E', 'P', 'Z'));

-- A filed document changed its person or its part from the browser (the "Zmień" dialog, RLS key kadry.akta.edycja):
-- the change goes into the append-only trail akta_skany_log. The function `skany` (service role, no e-mail in the
-- token) writes its own entries with the person who asked, so it is not counted twice here.
create or replace function public.akta_przeniesienie_log() returns trigger language plpgsql security definer set search_path = '' as $$
declare me text := nullif(auth.jwt() ->> 'email', '');
begin
  if me is null then return new; end if;
  if old.status not in ('przypisany', 'zrodlo') or new.status is distinct from old.status then return new; end if;
  if new.worker_id is not distinct from old.worker_id and new.czesc is not distinct from old.czesc then return new; end if;
  insert into public.akta_skany_log (akcja, kto, skan_id, info) values ('przeniesiono', me, null, jsonb_build_object(
    'dokument_id', new.id, 'droga', 'strona',
    'z', jsonb_build_object('worker_id', old.worker_id, 'worker_name', old.worker_name, 'czesc', old.czesc),
    'na', jsonb_build_object('worker_id', new.worker_id, 'worker_name', new.worker_name, 'czesc', new.czesc)));
  return new;
end $$;
revoke all on function public.akta_przeniesienie_log() from public, anon, authenticated;
drop trigger if exists akta_przeniesienie_log on public.akta_dokumenty;
create trigger akta_przeniesienie_log after update on public.akta_dokumenty for each row execute function public.akta_przeniesienie_log();

-- the rules behind the new section and the printed list, for HR (Baza wiedzy)
insert into public.portal_wiedza (id, dzial, temat, tresc, podstawa, eli, zweryfikowano, kolejnosc) values
('akta-poza-aktami', 'Akta osobowe', 'Dokumenty pracownicze poza aktami osobowymi',
 $$Dokumentacja pracownicza to akta osobowe oraz dokumentacja w sprawach związanych ze stosunkiem pracy. Tę drugą pracodawca prowadzi oddzielnie dla każdego pracownika, ale poza aktami osobowymi: ewidencja czasu pracy i wnioski z nią związane, dokumenty urlopów wypoczynkowych, karta (lista) wypłaconego wynagrodzenia i wniosek o wypłatę do rąk własnych, karta przydziału odzieży i obuwia roboczego oraz środków ochrony indywidualnej. W portalu takie dokumenty, a także inne papiery pracownika, które nie należą do żadnej z części A–E (np. zaświadczenia, formularze podatkowe, PPK), trafiają do sekcji „Dokumenty pracownicze” (P). Całą dokumentację pracowniczą przechowuje się w sposób gwarantujący poufność, integralność, kompletność i dostępność — przez okres zatrudnienia i 10 lat od końca roku, w którym stosunek pracy ustał, chyba że przepisy szczególne przewidują dłużej.$$,
 'art. 94 pkt 9a i 9b Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245); § 6 rozporządzenia w sprawie dokumentacji pracowniczej (t.j. Dz.U. 2026 poz. 474)', 'DU/2018/2369', '2026-11-27', 17),
('akta-wykaz-czesci', 'Akta osobowe', 'Wykaz dokumentów w każdej części akt',
 $$Każda część akt osobowych (A, B, C, D, E) zawiera wykaz znajdujących się w niej oświadczeń lub dokumentów, ułożonych chronologicznie i ponumerowanych — numeracja zaczyna się od 1 w każdej części. Dokumenty powiązane tematycznie w częściach A, B i C można przechowywać w wydzielonych częściach A1, B1, C1…; w części D każda kara ma własną wydzieloną część (D1, D2…), a w części E — każda kontrola (E1, E2…); wtedy porządek, numeracja i wykaz dotyczą każdej wydzielonej części, a po usunięciu kary albo informacji o kontroli usuwa się całą jej część i przenumerowuje pozostałe. Wykaz drukowany z portalu odpowiada skanom w portalu; wykazem w aktach jest wykaz w teczce papierowej, dopóki pracodawca nie zmieni postaci akt na elektroniczną.$$,
 '§ 4 ust. 1–4 rozporządzenia w sprawie dokumentacji pracowniczej (t.j. Dz.U. 2026 poz. 474); art. 94⁸ Kodeksu pracy', 'DU/2018/2369', '2026-11-27', 18)
on conflict (id) do update set dzial = excluded.dzial, temat = excluded.temat, tresc = excluded.tresc,
  podstawa = excluded.podstawa, eli = excluded.eli, zweryfikowano = excluded.zweryfikowano, kolejnosc = excluded.kolejnosc;
