-- Windykacja: overdue invoices of the office (wFirma -> invoices), the final payment demand ("wezwanie ostateczne do
-- zapłaty", 7 days) and the suspension of service until the debt is paid (page windykacja.html, function windykacja).
--
--   windykacja_sprawy     one row per client (NIP): brak / wezwanie_wyslane / zablokowany, with the demand and the block
--                         (date, deadline, amount, the invoices at that moment, who)
--   windykacja_historia   every step (append-only): demand, block, unblock (manual / automatic), paid, task, exception
--   windykacja_wyjatki    an administrator's exception from a block for one kind of action, with a reason, for 1–30 days
--   windykacja_blokuje()  is the client blocked for this kind of action (no live exception) — functions and the trigger
--   windykacja_blokady()  the blocked clients for the red banner on every page (any portal user; name, amount, since)
--
-- Why not klienci_baza.status = 'wstrzymany': that status is an administrator's general service state (a pause at the
-- client's request, a holiday break…) with its own history. The debt block has its own life — it is lifted by itself
-- when wFirma shows the invoices paid, it carries the amount and the invoices, and it has per-action exceptions. Putting
-- it into the same column would make the automatic unblock overwrite a pause that had another reason, so the two stay
-- separate; the clients page shows both.
--
-- Access: only the function writes (service role). Staff with the page key (ksiegowosc.windykacja, Księgowość section)
-- may read the three tables; every portal user gets the short list of blocked clients through windykacja_blokady().
-- The public worker form (anon insert into zatrudnienie_zgloszenia) is refused by a trigger for a blocked client, with a
-- polite sentence and no amount. Purely additive: nothing existing is altered (the trigger is new; the bot's invoice
-- tables are only read).

-- ---------------------------------------------------------------- state per client
create table if not exists public.windykacja_sprawy (
  klient            text primary key check (klient ~ '^[0-9]{10}$'),     -- NIP: invoices are matched to clients by it
  status            text not null default 'brak' check (status in ('brak', 'wezwanie_wyslane', 'zablokowany')),
  -- the last demand
  wezwanie_at       timestamptz,
  wezwanie_kto      text,
  termin            date,                                                -- the payment deadline the demand gave
  wezwanie_kwota    numeric(12,2),
  wezwanie_faktury  jsonb not null default '[]'::jsonb,                  -- [{wfirma_id, numer, data, termin, kwota, waluta}]
  wezwanie_kanaly   jsonb,                                               -- {mail: "ok"|..., do, telegram: n}
  -- the block
  zablokowano_at    timestamptz,
  zablokowal        text,
  blokada_kwota     numeric(12,2),                                       -- PLN owed when the block was set
  blokada_faktury   jsonb not null default '[]'::jsonb,                  -- the overdue invoices at that moment
  -- the last unblock
  odblokowano_at    timestamptz,
  odblokowal        text,                                                -- staff e-mail or 'system' (wFirma shows paid)
  odblokowanie_powod text check (odblokowanie_powod is null or char_length(odblokowanie_powod) <= 1000),
  zmieniono_at      timestamptz not null default now(),
  constraint windykacja_sprawy_wezwanie check (status <> 'wezwanie_wyslane' or (wezwanie_at is not null and termin is not null)),
  constraint windykacja_sprawy_blokada check (status <> 'zablokowany' or (zablokowano_at is not null and zablokowal is not null and blokada_kwota is not null)),
  constraint windykacja_sprawy_rozmiar check (pg_column_size(wezwanie_faktury) < 200000 and pg_column_size(blokada_faktury) < 200000)
);
create index if not exists windykacja_sprawy_status on public.windykacja_sprawy (status);

create table if not exists public.windykacja_historia (
  id         uuid primary key default gen_random_uuid(),
  at         timestamptz not null default now(),
  klient     text not null check (klient ~ '^[0-9]{10}$'),
  zdarzenie  text not null check (zdarzenie in ('wezwanie', 'blokada', 'odblokowanie', 'odblokowanie_auto', 'splacone', 'zadanie', 'wyjatek', 'wyjatek_cofniety')),
  kto        text not null,                                              -- staff e-mail or 'system'
  kwota      numeric(12,2),
  faktury    jsonb,
  powod      text check (powod is null or char_length(powod) <= 1000),
  dane       jsonb check (dane is null or pg_column_size(dane) < 20000)
);
create index if not exists windykacja_historia_klient on public.windykacja_historia (klient, at desc);
-- append-only, also for the service role
create or replace function public.windykacja_historia_stala() returns trigger
language plpgsql set search_path to '' as $$
begin
  raise exception 'Historia windykacji jest tylko do dopisywania.' using errcode = '55000';
end $$;
drop trigger if exists windykacja_historia_stala on public.windykacja_historia;
create trigger windykacja_historia_stala before update or delete on public.windykacja_historia
  for each row execute function public.windykacja_historia_stala();

create table if not exists public.windykacja_wyjatki (
  id          uuid primary key default gen_random_uuid(),
  klient      text not null check (klient ~ '^[0-9]{10}$'),
  akcja       text not null check (akcja in ('komplet', 'formularz', 'rozsylka', 'przypomnienia', 'wszystkie')),
  powod       text not null check (char_length(powod) between 5 and 500),
  kto         text not null,
  od          timestamptz not null default now(),
  do_kiedy    timestamptz not null,
  cofnieto_at timestamptz,
  cofnal      text,
  constraint windykacja_wyjatki_okres check (do_kiedy > od and do_kiedy <= od + interval '31 days')
);
create index if not exists windykacja_wyjatki_klient on public.windykacja_wyjatki (klient, do_kiedy desc);

alter table public.windykacja_sprawy enable row level security;
alter table public.windykacja_historia enable row level security;
alter table public.windykacja_wyjatki enable row level security;
revoke all on public.windykacja_sprawy, public.windykacja_historia, public.windykacja_wyjatki from anon, authenticated;
grant select on public.windykacja_sprawy, public.windykacja_historia, public.windykacja_wyjatki to authenticated;
drop policy if exists windykacja_sprawy_select on public.windykacja_sprawy;
create policy windykacja_sprawy_select on public.windykacja_sprawy for select to authenticated
  using (public.has_portal_section('onboarding') and public.portal_moze('ksiegowosc.windykacja'));
drop policy if exists windykacja_historia_select on public.windykacja_historia;
create policy windykacja_historia_select on public.windykacja_historia for select to authenticated
  using (public.has_portal_section('onboarding') and public.portal_moze('ksiegowosc.windykacja'));
drop policy if exists windykacja_wyjatki_select on public.windykacja_wyjatki;
create policy windykacja_wyjatki_select on public.windykacja_wyjatki for select to authenticated
  using (public.has_portal_section('onboarding') and public.portal_moze('ksiegowosc.windykacja'));

-- ---------------------------------------------------------------- the rule (the same as windykacja/logic.ts blokuje())
create or replace function public.windykacja_blokuje(p_klient text, p_akcja text) returns boolean
language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.windykacja_sprawy s
     where s.klient = p_klient and s.status = 'zablokowany'
       and not exists (select 1 from public.windykacja_wyjatki w
                        where w.klient = s.klient and w.cofnieto_at is null and w.od <= now() and w.do_kiedy > now()
                          and w.akcja in (p_akcja, 'wszystkie')))
$$;
revoke all on function public.windykacja_blokuje(text, text) from public, anon, authenticated;
grant execute on function public.windykacja_blokuje(text, text) to service_role;

-- the red banner: every portal user sees which clients are not served, since when and how much is owed
create or replace function public.windykacja_blokady()
returns table (klient text, nazwa text, kwota numeric, od timestamptz)
language sql stable security definer set search_path to '' as $$
  -- the amount only for Kadry and Księgowość staff (data minimisation: a sole trader's debt is personal data)
  select s.klient, coalesce(b.nazwa, 'NIP ' || s.klient),
         case when public.has_portal_section('kadry') or public.has_portal_section('onboarding') then s.blokada_kwota end,
         s.zablokowano_at
    from public.windykacja_sprawy s
    left join public.klienci_baza b on b.id = s.klient
   where s.status = 'zablokowany' and public.is_portal_user()
   order by s.zablokowano_at
$$;
revoke all on function public.windykacja_blokady() from public, anon;
grant execute on function public.windykacja_blokady() to authenticated, service_role;

-- ---------------------------------------------------------------- the public worker form
-- A blocked client gets no new submissions (owner, 2026-12-04), unless an administrator made an exception
-- ('formularz'). Only the browser's roles are stopped (the form and staff typing in the portal); the service role
-- (the portal's own functions) is not. Only a NEW submission is stopped — the shape the form inserts (status 'nowe', the
-- only status the public insert policy allows): the Kadry import of workers already employed (import.js, status
-- 'zatrudniony') goes on, and updates of existing rows never reach this trigger (before insert only).
-- The sentence is what the form shows: no amount, no word on debt.
create or replace function public.windykacja_formularz() returns trigger
language plpgsql security definer set search_path to '' as $$
declare k text;
begin
  if coalesce(auth.role(), '') not in ('anon', 'authenticated') or new.status is distinct from 'nowe' then return new; end if;
  k := regexp_replace(coalesce(new.payload ->> 'z_nip', ''), '\D', '', 'g');
  if length(k) = 10 and public.windykacja_blokuje(k, 'formularz') then
    raise exception 'Przyjmowanie zgłoszeń dla tej firmy jest obecnie wstrzymane. Prosimy o kontakt z biurem.'
      using errcode = 'P0001', hint = 'td_obsluga_wstrzymana';
  end if;
  return new;
end $$;
drop trigger if exists windykacja_formularz on public.zatrudnienie_zgloszenia;
create trigger windykacja_formularz before insert on public.zatrudnienie_zgloszenia
  for each row execute function public.windykacja_formularz();

-- ---------------------------------------------------------------- schedule
-- every 3 hours, 15 minutes after the wFirma sync (portal-faktury at :05): automatic unblock on fresh data, the
-- "deadline passed — block?" task, a demand settled by payment
select cron.unschedule(jobname) from cron.job where jobname = 'portal-windykacja';
select cron.schedule('portal-windykacja', '20 */3 * * *', $$select public.portal_cron_call('windykacja', 'sprawdz')$$);

-- ---------------------------------------------------------------- knowledge base (read in ELI on 2026-12-04)
insert into public.portal_prawo_akty (eli, tytul, skrot) values
  ('DU/2013/403', 'Ustawa o przeciwdziałaniu nadmiernym opóźnieniom w transakcjach handlowych', 'Ustawa o opóźnieniach w transakcjach handlowych')
on conflict (eli) do nothing;
insert into public.portal_wiedza (id, dzial, temat, tresc, podstawa, eli, zweryfikowano, kolejnosc) values
('windykacja-odsetki-handlowe', 'Księgowość', 'Odsetki ustawowe za opóźnienie w transakcjach handlowych',
 $$W transakcji handlowej (strony z art. 2 ustawy, m.in. przedsiębiorcy), w której dłużnikiem nie jest podmiot publiczny, wierzycielowi bez wezwania przysługują odsetki ustawowe za opóźnienie w transakcjach handlowych — chyba że strony uzgodniły wyższe — od dnia wymagalności świadczenia pieniężnego do dnia zapłaty, jeżeli wierzyciel spełnił swoje świadczenie i nie otrzymał zapłaty w terminie z umowy. Wysokość: stopa referencyjna NBP + 10 punktów procentowych (dla dłużnika będącego publicznym podmiotem leczniczym + 8 p.p.); obowiązującą wysokość ogłasza minister w Monitorze Polskim. Wezwanie ostateczne portalu przytacza tę zasadę bez podawania stawki ani kwoty odsetek.$$,
 'art. 4 pkt 3 i art. 7 ust. 1 ustawy z 8.03.2013 r. o przeciwdziałaniu nadmiernym opóźnieniom w transakcjach handlowych (Dz. U. z 2023 r. poz. 1790)', 'DU/2013/403', '2026-12-04', 600),
('windykacja-rekompensata', 'Księgowość', 'Rekompensata za koszty odzyskiwania należności (40 / 70 / 100 euro)',
 $$Od dnia nabycia uprawnienia do odsetek z art. 7 ust. 1 (lub art. 8 ust. 1) wierzycielowi przysługuje od dłużnika, bez wezwania, rekompensata za koszty odzyskiwania należności równa: 40 euro — gdy wartość świadczenia pieniężnego nie przekracza 5000 zł; 70 euro — gdy jest wyższa niż 5000 zł, ale niższa niż 50 000 zł; 100 euro — gdy jest równa lub wyższa od 50 000 zł. Przelicza się ją po średnim kursie euro NBP z ostatniego dnia roboczego miesiąca poprzedzającego miesiąc, w którym świadczenie stało się wymagalne. Roszczenia o rekompensatę nie można zbyć. Portal nie wylicza kwoty rekompensaty — wezwanie tylko informuje o uprawnieniu.$$,
 'art. 10 ust. 1, 1a i 4 ustawy z 8.03.2013 r. o przeciwdziałaniu nadmiernym opóźnieniom w transakcjach handlowych (Dz. U. z 2023 r. poz. 1790)', 'DU/2013/403', '2026-12-04', 605)
on conflict (id) do nothing;

-- ROLLBACK (nothing else depends on these objects):
--   select cron.unschedule('portal-windykacja');
--   drop trigger if exists windykacja_formularz on public.zatrudnienie_zgloszenia;
--   drop function if exists public.windykacja_formularz(), public.windykacja_blokady(), public.windykacja_blokuje(text, text);
--   drop table if exists public.windykacja_wyjatki, public.windykacja_historia, public.windykacja_sprawy;
--   drop function if exists public.windykacja_historia_stala();
--   delete from public.portal_wiedza where id in ('windykacja-odsetki-handlowe', 'windykacja-rekompensata');
