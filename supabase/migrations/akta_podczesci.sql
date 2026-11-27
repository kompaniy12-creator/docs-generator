-- Akta osobowe — sub-parts of the personnel file and the access log (Dziennik dostępu).
-- Apply once against the shared TD CONSULTING GROUP project, before deploying the function `skany` and the page.
--
-- Sub-parts, § 4 ust. 2–4 of the regulation on employee documentation (t.j. Dz.U. 2026 poz. 474, read in ELI on
-- 2026-11-28): documents of parts A, B and C that belong together may be kept in sub-parts A1, B1, C1…; in part D every
-- penalty has its own sub-part D1, D2…, in part E every check its own E1, E2…; order, numbering and the list (wykaz)
-- apply to each sub-part. When a penalty is deemed void (art. 113 KP: after a year of impeccable work, earlier by the
-- employer's decision) or the sobriety / drug-check information must go (art. 22¹c § 6–9, art. 22¹d § 11, art. 22¹e § 2
-- KP: a year from its collection; until the penalty is void; until a proceeding ends), the whole sub-part is removed and
-- the remaining ones are numbered again. The portal never removes on its own: the daily run of `skany` gives HR a task
-- on the day, a person removes (action podczesc_usun: files, rows, the pages in the original scan, renumbering, a log
-- entry without the content).
--   data          the day the penalty was notified (D) / the check was made (E); for A–C optional
--   kara_id       E: the penalty (a D sub-part) this check was the ground for — kept until that penalty is void
--   postepowanie  E: evidence in a proceeding — kept until it ends with final effect (no date until HR sets usun_od)
--   usun_od       set by HR: an earlier decision (penalty deemed void), a renewed year after another penalty, the end
--                 of a proceeding; empty = the date the law gives (data + 1 year)
--   zadanie_at    when the daily run gave HR the task (one task per sub-part)
create table if not exists public.akta_podczesci (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  created_by   text,
  worker_id    uuid not null,
  czesc        text not null check (czesc in ('A', 'B', 'C', 'D', 'E')),
  nr           int not null check (nr between 1 and 999),
  nazwa        text check (nazwa is null or length(nazwa) <= 200),
  data         date,
  kara_id      uuid references public.akta_podczesci (id) on delete set null,
  postepowanie boolean not null default false,
  usun_od      date,
  zadanie_at   timestamptz,
  unique (worker_id, czesc, nr)
);
alter table public.akta_podczesci enable row level security;
revoke all on public.akta_podczesci from anon;
-- read with the files; every change goes through `skany` (logged), never straight from the browser
revoke insert, update, delete, truncate, trigger, references on public.akta_podczesci from authenticated;
drop policy if exists akta_podczesci_select on public.akta_podczesci;
create policy akta_podczesci_select on public.akta_podczesci for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.akta'));

alter table public.akta_dokumenty add column if not exists podczesc uuid references public.akta_podczesci (id) on delete set null;
create index if not exists akta_dokumenty_podczesc on public.akta_dokumenty (podczesc) where podczesc is not null;
-- a document belongs to a sub-part of its own person and part only: moved elsewhere, it leaves the sub-part
create or replace function public.akta_podczesc_zgodna() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.podczesc is not null and not exists (select 1 from public.akta_podczesci p where p.id = new.podczesc and p.worker_id = new.worker_id and p.czesc = new.czesc) then
    new.podczesc := null;
  end if;
  return new;
end $$;
drop trigger if exists akta_podczesc_zgodna on public.akta_dokumenty;
create trigger akta_podczesc_zgodna before insert or update on public.akta_dokumenty for each row execute function public.akta_podczesc_zgodna();

-- The access log: what a person did with a document straight from the browser goes into the append-only trail
-- akta_skany_log — added (dodano), moved (przeniesiono), deleted (usunieto). The function `skany` (service role, no
-- e-mail in the token) writes its own entries with the person who asked; opening and downloading go only through it.
-- Replaces akta_przeniesienie_log (migration akta_teczki.sql).
create or replace function public.akta_dziennik_log() returns trigger language plpgsql security definer set search_path = '' as $$
declare me text := nullif(auth.jwt() ->> 'email', '');
begin
  if me is null then return null; end if;
  if tg_op = 'INSERT' then
    if new.status = 'przypisany' then
      insert into public.akta_skany_log (akcja, kto, skan_id, info) values ('dodano', me, null, jsonb_build_object(
        'dokument_id', new.id, 'worker_id', new.worker_id, 'worker_name', new.worker_name, 'czesc', new.czesc, 'droga', 'strona'));
    end if;
  elsif tg_op = 'DELETE' then
    insert into public.akta_skany_log (akcja, kto, skan_id, info) values ('usunieto', me, null, jsonb_build_object(
      'dokument_id', old.id, 'worker_id', old.worker_id, 'worker_name', old.worker_name, 'czesc', old.czesc, 'status', old.status,
      'rodzaj', left(coalesce(old.rodzaj, old.nazwa), 120), 'droga', 'strona'));
  elsif old.status in ('przypisany', 'zrodlo') and new.status is not distinct from old.status
        and (new.worker_id is distinct from old.worker_id or new.czesc is distinct from old.czesc) then
    insert into public.akta_skany_log (akcja, kto, skan_id, info) values ('przeniesiono', me, null, jsonb_build_object(
      'dokument_id', new.id, 'droga', 'strona',
      'z', jsonb_build_object('worker_id', old.worker_id, 'worker_name', old.worker_name, 'czesc', old.czesc),
      'na', jsonb_build_object('worker_id', new.worker_id, 'worker_name', new.worker_name, 'czesc', new.czesc)));
  end if;
  return null;
end $$;
revoke all on function public.akta_dziennik_log() from public, anon, authenticated;
drop trigger if exists akta_przeniesienie_log on public.akta_dokumenty;
drop function if exists public.akta_przeniesienie_log();
drop trigger if exists akta_dziennik_log on public.akta_dokumenty;
create trigger akta_dziennik_log after insert or update or delete on public.akta_dokumenty for each row execute function public.akta_dziennik_log();

-- Retention of the trail (RODO art. 5 ust. 1 lit. e): opening and downloading entries live 3 years, then the daily run
-- of `skany` deletes them; every other entry (who filed, moved, deleted, removed a sub-part) stays as the record of
-- changes to the documentation. Nothing else may change or delete an entry — the service role included.
create or replace function public.akta_skany_log_stale() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and old.akcja in ('otwarto', 'pobrano', 'pobrano_teczke') and old.at < now() - interval '3 years' then return old; end if;
  raise exception 'akta_skany_log: wpisów nie można zmieniać ani usuwać';
end $$;
create index if not exists akta_skany_log_at on public.akta_skany_log (at desc);

-- the rules, for HR (Baza wiedzy)
insert into public.portal_wiedza (id, dzial, temat, tresc, podstawa, eli, zweryfikowano, kolejnosc) values
('akta-podczesci', 'Akta osobowe', 'Wydzielone części akt: A1, B1, C1, D1, E1',
 $$Dokumenty w częściach A, B i C powiązane ze sobą tematycznie można przechowywać w wydzielonych częściach A1, B1, C1 i kolejnych. W części D każda kara ma własną wydzieloną część (D1, D2…), a w części E — każda kontrola trzeźwości lub kontrola na obecność środków działających podobnie do alkoholu (E1, E2…). Porządek chronologiczny, numeracja i wykaz dokumentów dotyczą każdej wydzielonej części osobno. Po usunięciu odpisu zawiadomienia o ukaraniu albo informacji o kontroli usuwa się całą wydzieloną część dotyczącą tej kary lub kontroli, a pozostałym przyporządkowuje się następujące po sobie numery.$$,
 '§ 4 ust. 2–4 rozporządzenia w sprawie dokumentacji pracowniczej (t.j. Dz.U. 2026 poz. 474)', 'DU/2018/2369', '2026-11-28', 19),
('akta-kara-zatarcie', 'Akta osobowe', 'Kara porządkowa: usunięcie z akt po roku',
 $$Odpis zawiadomienia o ukaraniu (upomnienie, nagana, kara pieniężna) składa się do akt osobowych — część D. Karę uważa się za niebyłą, a odpis zawiadomienia usuwa z akt osobowych po roku nienagannej pracy; pracodawca może z własnej inicjatywy lub na wniosek zakładowej organizacji związkowej uznać karę za niebyłą wcześniej. Tak samo usuwa się odpis po uwzględnieniu sprzeciwu przez pracodawcę albo po uchyleniu kary przez sąd pracy. Usuwa się całą wydzieloną część D dotyczącą tej kary (także z akt papierowych). W portalu termin liczy się od daty ukarania; jeżeli w tym roku pracownik został ponownie ukarany, praca nie była nienaganna — wpisz w podczęści późniejszą datę usunięcia.$$,
 'art. 108, art. 110, art. 112 i art. 113 Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245); § 3 pkt 4 i § 4 ust. 3 rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-28', 20),
('akta-trzezwosc-okres', 'Akta osobowe', 'Kontrola trzeźwości i na obecność środków podobnych do alkoholu: jak długo w aktach',
 $$Informacje o dacie, godzinie i minucie badania oraz o wyniku wskazującym na stan po użyciu alkoholu albo stan nietrzeźwości pracodawca przechowuje w aktach osobowych (część E) przez okres nieprzekraczający roku od dnia ich zebrania. Jeżeli zastosowano karę upomnienia, nagany lub karę pieniężną — do czasu uznania kary za niebyłą. Jeżeli informacje mogą stanowić lub stanowią dowód w postępowaniu, a pracodawca jest jego stroną lub wie o wytoczeniu powództwa albo wszczęciu postępowania — do prawomocnego zakończenia postępowania. Po upływie tych okresów informacje podlegają usunięciu (całą wydzieloną część E). Te same zasady stosuje się do informacji z badania przeprowadzonego przez policję oraz do kontroli na obecność środków działających podobnie do alkoholu.$$,
 'art. 22¹c § 6–9, art. 22¹d § 10–11, art. 22¹e § 2 i art. 22¹f § 2 Kodeksu pracy (t.j. Dz.U. 2026 poz. 1245); § 3 pkt 5 i § 4 ust. 4 rozporządzenia w sprawie dokumentacji pracowniczej', 'DU/1974/141', '2026-11-28', 21),
('akta-dziennik-dostepu', 'Akta osobowe', 'Dziennik dostępu do akt — co zapisuje portal i jak długo',
 $$Portal zapisuje, kto i kiedy otworzył, pobrał (także całą teczkę), dodał, przeniósł lub usunął dokument akt i której osoby dotyczył — to część zabezpieczenia dokumentacji pracowniczej (poufność, integralność) i rozliczalności administratora. Wpisy o otwarciu i pobraniu przechowuje się 3 lata, potem usuwa je codzienne zadanie portalu; wpisy o zmianach w aktach (dodanie, przeniesienie, usunięcie, usunięcie wydzielonej części) zostają tak długo jak historia dokumentacji. Przy usunięciu części D lub E dziennik nie zapisuje treści kary ani wyniku kontroli — tylko część, numer i liczbę usuniętych plików. Dziennik widzi osoba z uprawnieniem „Dziennik dostępu do akt”.$$,
 'art. 5 ust. 1 lit. e i f, art. 5 ust. 2 i art. 32 RODO; art. 94 pkt 9b Kodeksu pracy', null, '2026-11-28', 22)
on conflict (id) do update set dzial = excluded.dzial, temat = excluded.temat, tresc = excluded.tresc,
  podstawa = excluded.podstawa, eli = excluded.eli, zweryfikowano = excluded.zweryfikowano, kolejnosc = excluded.kolejnosc;
