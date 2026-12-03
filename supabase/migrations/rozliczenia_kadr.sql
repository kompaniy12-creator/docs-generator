-- Rozliczenia kadr: the monthly HR billing of each client firm, computed by the portal instead of the Google Sheet
-- "TD - KADRY - TWOJA DECYZJA". Additive; apply once against the shared TD CONSULTING GROUP project before deploying
-- the function `rozliczenia`. Re-applying is harmless (if not exists / or replace / drop policy if exists).
--
--   rozliczenia_uslugi    the services that can be billed (fixed list, seeded below)
--   rozliczenia_cennik    prices with validity dates; klient = null is the general price, klient = a NIP (or
--                         "nazwa:<name>") is that client's own price, which wins over the general one
--   rozliczenia_pozycje   one line per client, month, service and — for per-person services — worker card.
--                         `klucz` is unique across all months, so the same hiring, permit or worker-month can never
--                         be billed twice. Lines of a month that is no longer a draft cannot change (trigger).
--   rozliczenia_miesiace  status of a client's month: draft -> zatwierdzony -> zafakturowany, with the wFirma
--                         document and the totals frozen at approval
--   rozliczenia_klienci   billing settings of a client: no invoice, invoice to another entity, payment note, suspended
--   rozliczenia_partner   the partner's share (Rel Project, default 50 % of netto) — administrators only
--
--   rozliczenia_kolejka   clients whose worker cards or ordered documents changed, waiting for recomputation
--
-- Automatic sync (owner, 2026-12-04: "fully in sync, fewest actions"): a trigger on zatrudnienie_zgloszenia (and on
-- the order tasks zamow_praca:* in portal_zadania) only puts the affected client(s) in rozliczenia_kolejka - in its
-- own exception block, so a save never fails because of billing. pg_cron looks at the queue every 2 minutes and,
-- when it is not empty, calls the function (action "kolejka"), which recomputes those clients with the same rules
-- as everything else (logic.ts): draft months change, an approved month only gets the mark "korekta". Nightly
-- (action "noc") the whole window is recomputed for every client as a safety net, the month's check task is
-- refreshed and, on the first working day, the approval task is opened. Why not recompute inside the trigger: the
-- rules would have to be written a second time in PL/pgSQL, and a save of a worker would wait for (and depend on)
-- the billing. Recomputing is idempotent (unique keys, ignore-duplicates), so the queue may run twice.
--
-- Who writes: only the function `rozliczenia` (service role), which checks the catalogue keys kadry.rozliczenia.*
-- (uprawnienia.js). Staff read with their own token (RLS below); anon gets nothing. Amounts are netto with VAT
-- rounded per line to grosze (round half away from zero, as Postgres round(numeric)); a total is the sum of lines.

create table if not exists public.rozliczenia_uslugi (
  kod        text primary key check (kod ~ '^[a-z_]{2,30}$'),
  nazwa      text not null check (char_length(nazwa) between 2 and 200),
  jednostka  text not null check (char_length(jednostka) between 1 and 20),
  na_osobe   boolean not null,            -- the line names a worker card
  auto       boolean not null,            -- the portal computes it; false = only added by hand
  kolejnosc  smallint not null default 0
);

create table if not exists public.rozliczenia_cennik (
  id          bigint generated always as identity primary key,
  usluga      text not null references public.rozliczenia_uslugi (kod),
  klient      text check (klient is null or klient ~ '^([0-9]{10}|nazwa:.{1,200})$'),
  netto       numeric(12,2) check (netto is null or netto >= 0),   -- null = the amount is typed on each line
  vat_stawka  smallint not null default 23 check (vat_stawka in (0, 5, 8, 23)),
  wazna_od    date not null,
  wazna_do    date check (wazna_do is null or wazna_do >= wazna_od),
  opis        text check (opis is null or char_length(opis) <= 300),
  created_at  timestamptz not null default now(),
  created_by  text not null default 'system'
);
create index if not exists rozliczenia_cennik_usluga on public.rozliczenia_cennik (usluga, klient, wazna_od);

-- two prices of one service for the same client (or two general ones) may not overlap in time
create or replace function public.rozliczenia_cennik_nakladanie() returns trigger
language plpgsql set search_path to '' as $$
begin
  if exists (
    select 1 from public.rozliczenia_cennik c
    where c.id is distinct from new.id and c.usluga = new.usluga and c.klient is not distinct from new.klient
      and c.wazna_od <= coalesce(new.wazna_do, 'infinity'::date) and coalesce(c.wazna_do, 'infinity'::date) >= new.wazna_od
  ) then
    raise exception 'Cena usługi % nakłada się w czasie na inną cenę tego samego zakresu.', new.usluga using errcode = '23P01';
  end if;
  return new;
end $$;
drop trigger if exists rozliczenia_cennik_nakladanie on public.rozliczenia_cennik;
create trigger rozliczenia_cennik_nakladanie before insert or update on public.rozliczenia_cennik
  for each row execute function public.rozliczenia_cennik_nakladanie();

create table if not exists public.rozliczenia_miesiace (
  id               uuid not null unique default gen_random_uuid(),   -- what the client profile names a month by
  klient           text not null check (klient ~ '^([0-9]{10}|nazwa:.{1,200})$'),
  miesiac          date not null check (extract(day from miesiac) = 1),
  status           text not null default 'draft' check (status in ('draft', 'zatwierdzony', 'zafakturowany')),
  przeliczono_at   timestamptz,
  zatwierdzil      text,
  zatwierdzono_at  timestamptz,
  netto            numeric(12,2),            -- frozen at approval
  vat              numeric(12,2),
  brutto           numeric(12,2),
  faktura_start    timestamptz,              -- a wFirma call is in progress (or its outcome is unknown)
  wfirma_id        bigint,
  wfirma_numer     text check (wfirma_numer is null or char_length(wfirma_numer) <= 100),
  wfirma_typ       text check (wfirma_typ is null or wfirma_typ in ('normal_draft', 'normal', 'proforma')),
  faktura_przez    text,
  faktura_at       timestamptz,
  raport_wyslano_at timestamptz,             -- the last send of the report to the client
  raport_wyslal    text,
  raport_do        text check (raport_do is null or char_length(raport_do) <= 320),
  raport_wysylki   jsonb not null default '[]'::jsonb,   -- every send: [{at, kto, do, faktura}]
  raport_path      text check (raport_path is null or raport_path ~ '^[0-9a-f-]{10,36}/[0-9]{4}-[0-9]{2}\.html$'),  -- snapshot in rozliczenia-raporty
  korekta          jsonb,                    -- approved month whose data changed since: {dodac, usunac, zmienic, at}
  notatka          text check (notatka is null or char_length(notatka) <= 1000),
  zmienil          text,
  zmieniono_at     timestamptz not null default now(),
  primary key (klient, miesiac),
  check (status <> 'zafakturowany' or wfirma_id is not null)
);
create index if not exists rozliczenia_miesiace_m on public.rozliczenia_miesiace (miesiac);

create table if not exists public.rozliczenia_pozycje (
  id               uuid primary key default gen_random_uuid(),
  klient           text not null check (klient ~ '^([0-9]{10}|nazwa:.{1,200})$'),
  miesiac          date not null check (extract(day from miesiac) = 1),
  usluga           text not null references public.rozliczenia_uslugi (kod),
  zgloszenie_id    uuid references public.zatrudnienie_zgloszenia (id) on delete set null,
  osoba            text check (osoba is null or char_length(osoba) <= 200),   -- the worker's name as billed
  ilosc            numeric(10,2) not null check (ilosc > 0),
  cena_netto       numeric(12,2) not null check (cena_netto >= 0),
  vat_stawka       smallint not null check (vat_stawka in (0, 5, 8, 23)),
  netto            numeric(12,2) generated always as (round(ilosc * cena_netto, 2)) stored,
  vat              numeric(12,2) generated always as (round(round(ilosc * cena_netto, 2) * vat_stawka / 100, 2)) stored,
  brutto           numeric(12,2) generated always as (round(ilosc * cena_netto, 2) + round(round(ilosc * cena_netto, 2) * vat_stawka / 100, 2)) stored,
  zrodlo           text not null check (zrodlo in ('auto', 'reczna')),
  zrodlo_ref       text check (zrodlo_ref is null or char_length(zrodlo_ref) <= 300),   -- what the auto line came from
  data_zdarzenia   date,                                                            -- start of work, filing date…
  opis             text check (opis is null or char_length(opis) <= 500),
  klucz            text not null unique check (char_length(klucz) <= 200),
  -- staff changes keep the line but take it out of recomputation: an adjusted or excluded auto line stays as staff left it
  zmieniona_powod  text check (zmieniona_powod is null or char_length(zmieniona_powod) between 3 and 500),
  wylaczona        boolean not null default false,
  wylaczona_powod  text check (wylaczona_powod is null or char_length(wylaczona_powod) between 3 and 500),
  created_at       timestamptz not null default now(),
  created_by       text not null,
  changed_at       timestamptz,
  changed_by       text,
  check (zrodlo = 'auto' or char_length(btrim(coalesce(opis, ''))) >= 3),
  check (not wylaczona or wylaczona_powod is not null)
);
create index if not exists rozliczenia_pozycje_km on public.rozliczenia_pozycje (miesiac, klient);
create index if not exists rozliczenia_pozycje_zgl on public.rozliczenia_pozycje (zgloszenie_id);

-- the lock: a line of a month that is approved or invoiced cannot be added, changed or removed (also not by the
-- service role); a month row moves only draft <-> zatwierdzony -> zafakturowany. The month row is read FOR SHARE, so
-- a line write and the approval of its month never interleave: the approval (an UPDATE of that row) waits for the
-- line's transaction, and a line write that comes after the approval sees the closed month.
-- One exception: a worker card deleted from the Rejestr only unlinks its lines (FK on delete set null) — the billed
-- line itself does not change, and the deletion of the card must not fail because of billing.
create or replace function public.rozliczenia_blokada() returns trigger
language plpgsql set search_path to '' as $$
declare r record; s text;
begin
  if tg_op = 'UPDATE' and old.zgloszenie_id is not null and new.zgloszenie_id is null
     and (to_jsonb(new) - array['zgloszenie_id', 'netto', 'vat', 'brutto']) = (to_jsonb(old) - array['zgloszenie_id', 'netto', 'vat', 'brutto']) then
    return new;
  end if;
  for r in select * from (values (case when tg_op = 'INSERT' then null else old.klient end, case when tg_op = 'INSERT' then null else old.miesiac end),
                                 (case when tg_op = 'DELETE' then null else new.klient end, case when tg_op = 'DELETE' then null else new.miesiac end)) v(k, m)
           where k is not null loop
    select status into s from public.rozliczenia_miesiace where klient = r.k and miesiac = r.m for share;
    if s is not null and s <> 'draft' then
      raise exception 'Miesiąc % klienta % jest zamknięty (%): jego pozycji nie można zmieniać.', to_char(r.m, 'MM.YYYY'), r.k, s using errcode = '55000';
    end if;
  end loop;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists rozliczenia_pozycje_blokada on public.rozliczenia_pozycje;
create trigger rozliczenia_pozycje_blokada before insert or update or delete on public.rozliczenia_pozycje
  for each row execute function public.rozliczenia_blokada();

-- The totals of an approved month are computed HERE from the lines (whatever the caller sent), under the row lock
-- that the line writes wait for — so the frozen totals are always the sum of the frozen lines. A month row is born
-- as a draft; it is approved only by an update.
create or replace function public.rozliczenia_miesiac_przejscie() returns trigger
language plpgsql set search_path to '' as $$
declare t record;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Zamkniętego miesiąca nie można usunąć.' using errcode = '55000'; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then raise exception 'Nowy miesiąc zaczyna się jako szkic.' using errcode = '55000'; end if;
    return new;
  end if;
  if old.status = 'draft' and new.status = 'zatwierdzony' then
    select coalesce(sum(p.netto), 0) n, coalesce(sum(p.vat), 0) v, count(*) c into t
      from public.rozliczenia_pozycje p where p.klient = new.klient and p.miesiac = new.miesiac and not p.wylaczona;
    if t.c = 0 then raise exception 'Brak pozycji do zatwierdzenia.' using errcode = '55000'; end if;
    new.netto := t.n; new.vat := t.v; new.brutto := t.n + t.v;
  elsif old.status <> 'draft' and new.status <> 'draft' then
    new.netto := old.netto; new.vat := old.vat; new.brutto := old.brutto;   -- frozen
  end if;
  if old.status = 'zafakturowany' and (new.status <> 'zafakturowany' or new.wfirma_id is distinct from old.wfirma_id) then
    raise exception 'Miesiąc jest już zafakturowany.' using errcode = '55000';
  end if;
  if old.status = 'draft' and new.status = 'zafakturowany' then
    raise exception 'Najpierw zatwierdź miesiąc.' using errcode = '55000';
  end if;
  new.zmieniono_at := now();
  return new;
end $$;
drop trigger if exists rozliczenia_miesiac_przejscie on public.rozliczenia_miesiace;
create trigger rozliczenia_miesiac_przejscie before insert or update or delete on public.rozliczenia_miesiace
  for each row execute function public.rozliczenia_miesiac_przejscie();

create table if not exists public.rozliczenia_klienci (
  klient          text primary key check (klient ~ '^([0-9]{10}|nazwa:.{1,200})$'),
  bez_faktury     boolean not null default false,    -- "nie wystawiamy FV"
  nabywca_nip     text check (nabywca_nip is null or nabywca_nip ~ '^[0-9]{10}$'),   -- "faktura na spółkę"
  nabywca_nazwa   text check (nabywca_nazwa is null or char_length(nabywca_nazwa) <= 300),
  platnosc        text check (platnosc is null or char_length(platnosc) <= 300),     -- e.g. "gotówka"
  zawieszony      boolean not null default false,    -- billing suspended (e.g. debt)
  notatka         text check (notatka is null or char_length(notatka) <= 1000),
  zmienil         text,
  zmieniono_at    timestamptz not null default now()
);

create table if not exists public.rozliczenia_partner (
  klient       text primary key check (klient ~ '^([0-9]{10}|nazwa:.{1,200})$'),
  partner      text not null default 'Rel Project' check (char_length(partner) between 1 and 100),
  udzial       numeric(5,2) not null default 50 check (udzial >= 0 and udzial <= 100),
  zmienil      text,
  zmieniono_at timestamptz not null default now()
);


-- ---------------------------------------------------------------- the queue of the automatic sync
create table if not exists public.rozliczenia_kolejka (
  id        bigint generated always as identity primary key,
  klient    text not null check (klient ~ '^([0-9]{10}|nazwa:.{1,200})$'),
  dodano_at timestamptz not null default now()
);
create index if not exists rozliczenia_kolejka_k on public.rozliczenia_kolejka (klient);

-- the client of a payload, as logic.ts klientKarty(): the employer NIP, else "nazwa:<name>"
create or replace function public.rozliczenia_klient(p jsonb) returns text
language sql immutable set search_path to '' as $$
  select case when length(regexp_replace(coalesce(p->>'z_nip', ''), '\D', '', 'g')) = 10
              then regexp_replace(p->>'z_nip', '\D', '', 'g')
              when btrim(coalesce(p->>'z_nazwa', '')) <> ''
              then 'nazwa:' || left(btrim(regexp_replace(lower(p->>'z_nazwa'), '\s+', ' ', 'g')), 200) end
$$;
-- the payload keys the billing reads: a change of anything else (addresses, files, send log...) is not queued
create or replace function public.rozliczenia_istotne(p jsonb) returns jsonb
language sql immutable set search_path to '' as $$
  select jsonb_build_object('a', p->'z_nip', 'b', p->'z_nazwa', 'c', p->'u_od', 'd', p->'u_do', 'e', p->'u_bezterminowo',
    'f', p->'u_typ', 'g', p->'k_pup', 'h', p->'k_zus', 'i', p->'praca_sami', 'j', p->'zamow_praca', 'k', p->'_archiwum',
    'l', p->'p_obywatelstwo', 'm', p->'p_imiona', 'n', p->'p_nazwisko', 'o', p->'p_pesel')
$$;
create or replace function public.rozliczenia_do_kolejki() returns trigger
language plpgsql security definer set search_path to '' as $$
declare k1 text; k2 text;
begin
  begin
    if tg_op = 'UPDATE' then
      if old.status is not distinct from new.status and public.rozliczenia_istotne(old.payload) = public.rozliczenia_istotne(new.payload) then
        return null;
      end if;
    end if;
    if tg_op <> 'INSERT' then k1 := public.rozliczenia_klient(old.payload); end if;
    if tg_op <> 'DELETE' then k2 := public.rozliczenia_klient(new.payload); end if;
    insert into public.rozliczenia_kolejka (klient)
      select distinct k from (values (k1), (k2)) v(k) where k is not null;
  exception when others then
    raise warning 'rozliczenia_kolejka: pominięto (%)', sqlstate;
  end;
  return null;
end $$;
drop trigger if exists rozliczenia_kolejka_zgl on public.zatrudnienie_zgloszenia;
create trigger rozliczenia_kolejka_zgl after insert or update or delete on public.zatrudnienie_zgloszenia
  for each row execute function public.rozliczenia_do_kolejki();

-- an ordered legalisation document marked done (or reopened): the task key is zamow_praca:<card id>
create or replace function public.rozliczenia_zadanie_do_kolejki() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  begin
    if new.klucz like 'zamow_praca:%' then
      if tg_op = 'INSERT' or old.status is distinct from new.status or old.done_at is distinct from new.done_at then
        insert into public.rozliczenia_kolejka (klient)
          select public.rozliczenia_klient(z.payload) from public.zatrudnienie_zgloszenia z
          where z.id::text = substr(new.klucz, 13) and public.rozliczenia_klient(z.payload) is not null;
      end if;
    end if;
  exception when others then
    raise warning 'rozliczenia_kolejka: pominięto (%)', sqlstate;
  end;
  return null;
end $$;
drop trigger if exists rozliczenia_kolejka_zad on public.portal_zadania;
create trigger rozliczenia_kolejka_zad after insert or update on public.portal_zadania
  for each row execute function public.rozliczenia_zadanie_do_kolejki();

-- the scheduler: the queue every 2 minutes (a call only when it holds something), the night run at 02:30 UTC
create or replace function public.rozliczenia_kolejka_uruchom() returns void
language sql security definer set search_path to '' as $$
  select public.portal_cron_call('rozliczenia', 'kolejka') from (select 1) x where exists (select 1 from public.rozliczenia_kolejka)
$$;
revoke all on function public.rozliczenia_kolejka_uruchom() from public, anon, authenticated;
revoke all on function public.rozliczenia_do_kolejki(), public.rozliczenia_zadanie_do_kolejki() from public, anon, authenticated;
do $do$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobname) from cron.job where jobname in ('portal-rozliczenia-kolejka', 'portal-rozliczenia-noc');
    perform cron.schedule('portal-rozliczenia-kolejka', '*/2 * * * *', 'select public.rozliczenia_kolejka_uruchom()');
    perform cron.schedule('portal-rozliczenia-noc', '30 2 * * *', $c$select public.portal_cron_call('rozliczenia', 'noc')$c$);
  end if;
end $do$;

-- ---------------------------------------------------------------- the client's report: snapshots
-- The report of an approved month is written as an HTML file (no scripts, no external loads but the office's logo)
-- when the month is approved and again when it is sent. The client profile (function klient) hands it out through
-- its usual short-lived download link, for the firm's own months only. Service role only: no policies.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('rozliczenia-raporty', 'rozliczenia-raporty', false, 2097152, array['text/html'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------- the services and the price list of 2026
insert into public.rozliczenia_uslugi (kod, nazwa, jednostka, na_osobe, auto, kolejnosc) values
  ('obsluga',       'Obsługa kadrowa pracownika',                                   'os./mies.', true,  true,  1),
  ('zatrudnienie',  'Zatrudnienie pracownika',                                      'os.',       true,  true,  2),
  ('uop',           'Obsługa kadrowa pracownika — umowa o pracę',                   'os./mies.', true,  true,  3),
  ('powiadomienie', 'Powiadomienie urzędu pracy (obywatel Ukrainy)',                'os.',       true,  true,  4),
  ('oswiadczenie',  'Oświadczenie o powierzeniu pracy cudzoziemcowi',               'os.',       true,  true,  5),
  ('zezwolenie',    'Zezwolenie na pracę (wniosek do wojewody)',                    'os.',       true,  true,  6),
  ('dodatkowe',     'Usługa dodatkowa',                                             'usł.',      false, false, 9)
on conflict (kod) do nothing;

insert into public.rozliczenia_cennik (usluga, klient, netto, vat_stawka, wazna_od, opis)
select x.usluga, null, x.netto, 23, x.od::date, 'Cennik z arkusza kadr (2026)'
from (values ('obsluga', 50.00, '2026-01-01'), ('zatrudnienie', 50.00, '2026-01-01'), ('uop', 80.00, '2026-02-01'),
             ('powiadomienie', 100.00, '2026-01-01'), ('oswiadczenie', 150.00, '2026-01-01'), ('zezwolenie', 250.00, '2026-01-01'),
             ('dodatkowe', null, '2026-01-01')) x(usluga, netto, od)
where not exists (select 1 from public.rozliczenia_cennik c where c.usluga = x.usluga and c.klient is null);

-- ---------------------------------------------------------------- access
alter table public.rozliczenia_uslugi enable row level security;
alter table public.rozliczenia_cennik enable row level security;
alter table public.rozliczenia_miesiace enable row level security;
alter table public.rozliczenia_pozycje enable row level security;
alter table public.rozliczenia_klienci enable row level security;
alter table public.rozliczenia_partner enable row level security;
alter table public.rozliczenia_kolejka enable row level security;   -- no policies: service role and the trigger only
revoke all on public.rozliczenia_kolejka from anon, authenticated;

revoke all on public.rozliczenia_uslugi, public.rozliczenia_cennik, public.rozliczenia_miesiace, public.rozliczenia_pozycje,
  public.rozliczenia_klienci, public.rozliczenia_partner from anon, authenticated;
grant select on public.rozliczenia_uslugi, public.rozliczenia_cennik, public.rozliczenia_miesiace, public.rozliczenia_pozycje,
  public.rozliczenia_klienci, public.rozliczenia_partner to authenticated;

drop policy if exists rozliczenia_uslugi_select on public.rozliczenia_uslugi;
create policy rozliczenia_uslugi_select on public.rozliczenia_uslugi for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.rozliczenia'));
drop policy if exists rozliczenia_cennik_select on public.rozliczenia_cennik;
create policy rozliczenia_cennik_select on public.rozliczenia_cennik for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.rozliczenia'));
drop policy if exists rozliczenia_miesiace_select on public.rozliczenia_miesiace;
create policy rozliczenia_miesiace_select on public.rozliczenia_miesiace for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.rozliczenia'));
drop policy if exists rozliczenia_pozycje_select on public.rozliczenia_pozycje;
create policy rozliczenia_pozycje_select on public.rozliczenia_pozycje for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.rozliczenia'));
drop policy if exists rozliczenia_klienci_select on public.rozliczenia_klienci;
create policy rozliczenia_klienci_select on public.rozliczenia_klienci for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.rozliczenia'));
drop policy if exists rozliczenia_partner_select on public.rozliczenia_partner;
create policy rozliczenia_partner_select on public.rozliczenia_partner for select to authenticated
  using (public.is_portal_admin());
-- no insert / update / delete policies: every change goes through the function (service role)

comment on table public.rozliczenia_pozycje is 'Rozliczenia kadr: pozycje miesięcznego rozliczenia klienta (zapis tylko przez funkcję rozliczenia).';
comment on table public.rozliczenia_partner is 'Rozliczenia kadr: udział partnera (Rel Project) — tylko administratorzy.';
