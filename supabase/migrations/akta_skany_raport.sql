-- Akta osobowe — the scans report (administrator only, function `skany` action `raport`) and the clients added
-- automatically from scans.
--   akta_skany.stron / stron_zrodlo  pages of the file ('plik': counted from the file, 'odczyt': as the model read it)
--   akta_skany.ponow_przez           who asked for "Odczytaj ponownie" — the next reading is put on that person
--   akta_skany_koszty                append-only: one row per paid reading (scheduler, re-reading, the Akta page) with
--                                    the model, tokens and the cost in USD at the price list of the day
--   akta_kompletnosc_hist            one row per firm and day (the daily control): completeness over time
--   klienci_ze_skanow                an employer read from a scan that was not a client: the claim (one per NIP,
--                                    so parallel scans cannot add it twice), the outcome, and "do ustalenia" until
--                                    an administrator sets the caretakers or marks it settled
-- No worker data in any of these. Additive and re-runnable.

alter table public.akta_skany add column if not exists stron int check (stron is null or stron between 0 and 100000);
alter table public.akta_skany add column if not exists stron_zrodlo text check (stron_zrodlo is null or stron_zrodlo in ('plik', 'odczyt'));
alter table public.akta_skany add column if not exists ponow_przez text check (ponow_przez is null or char_length(ponow_przez) <= 200);

create table if not exists public.akta_skany_koszty (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  zrodlo      text not null check (zrodlo in ('skany', 'akta')),      -- upload link + scheduler / the Akta page
  skan_id     uuid,
  dokument_id uuid,
  link_id     uuid,
  kto         text not null check (char_length(kto) between 1 and 200), -- 'auto' or the e-mail of the person who asked
  powod       text not null check (powod in ('pierwszy', 'czesc', 'ponowny', 'akta')),
  model       text not null,
  wejscie     int not null default 0 check (wejscie >= 0),
  wyjscie     int not null default 0 check (wyjscie >= 0),
  usd         numeric(12, 6),                                            -- null: the model has no price in the portal's list
  ok          boolean not null,
  odtworzone  boolean not null default false                             -- rebuilt from akta_skany.zuzycie (before the ledger)
);
create index if not exists akta_skany_koszty_at on public.akta_skany_koszty (at);
create index if not exists akta_skany_koszty_skan on public.akta_skany_koszty (skan_id);
alter table public.akta_skany_koszty enable row level security;
revoke all on public.akta_skany_koszty from anon, authenticated;
create or replace function public.akta_skany_koszty_stale() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'akta_skany_koszty: wpisów nie można zmieniać ani usuwać'; end $$;
drop trigger if exists akta_skany_koszty_stale on public.akta_skany_koszty;
create trigger akta_skany_koszty_stale before update or delete on public.akta_skany_koszty for each row execute function public.akta_skany_koszty_stale();

create table if not exists public.akta_kompletnosc_hist (
  dzien       date not null,
  nip         text not null check (nip ~ '^[0-9]{10}$'),
  osob        int not null,
  osob_bez_skanow int not null,
  wymaganych  int not null,
  jest        int not null,
  primary key (dzien, nip)
);
alter table public.akta_kompletnosc_hist enable row level security;
revoke all on public.akta_kompletnosc_hist from anon, authenticated;

create table if not exists public.klienci_ze_skanow (
  nip            text primary key check (nip ~ '^[0-9]{10}$'),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  stan           text not null check (stan in ('w_toku', 'utworzony', 'nie_znaleziono', 'odmowa')),
  skan_id        uuid,
  link_id        uuid,
  zrodlo_nip     text check (zrodlo_nip in ('dokument', 'nazwa', 'krs')),   -- how the NIP was known
  rejestr        text,                                                      -- krs | ceidg | gus | mf
  nazwa          text,
  powod          text check (powod is null or char_length(powod) <= 300),
  uzupelniono_at timestamptz,                                               -- the administrator settled the scope of service
  uzupelnil      text
);
alter table public.klienci_ze_skanow enable row level security;
revoke all on public.klienci_ze_skanow from anon, authenticated;

-- readings done before the ledger: rebuilt from the tokens kept on the scan (the last successful reading only)
insert into public.akta_skany_koszty (at, zrodlo, skan_id, link_id, kto, powod, model, wejscie, wyjscie, usd, ok, odtworzone)
select coalesce(s.analiza_at, s.created_at), 'skany', s.id, s.link_id, 'auto', case when s.rodzic is null then 'pierwszy' else 'czesc' end, 'claude-opus-4-8',
       coalesce((s.zuzycie ->> 'wejscie')::int, 0), coalesce((s.zuzycie ->> 'wyjscie')::int, 0),
       round((coalesce((s.zuzycie ->> 'wejscie')::numeric, 0) * 5 + coalesce((s.zuzycie ->> 'wyjscie')::numeric, 0) * 25) / 1000000, 6), true, true
  from public.akta_skany s
 where s.zuzycie is not null
   and not exists (select 1 from public.akta_skany_koszty k where k.skan_id = s.id);

-- pages known so far: an image is one page; a PDF as the model read it
update public.akta_skany set stron = 1, stron_zrodlo = 'plik' where stron is null and mime like 'image/%';
update public.akta_skany set stron = (propozycja ->> 'strony')::int, stron_zrodlo = 'odczyt'
 where stron is null and mime = 'application/pdf' and propozycja ->> 'strony' ~ '^[0-9]{1,5}$';

-- new settings keep what an administrator already set
update public.portal_ustawienia
   set value = jsonb_build_object('budzet_usd_dzien', 0, 'kurs_usd_pln', 4.0754, 'klienci_auto', 'on', 'klienci_dzien', 20) || value
 where key = 'akta_skany';

revoke truncate, trigger, references on public.akta_skany_koszty, public.akta_kompletnosc_hist, public.klienci_ze_skanow from authenticated;
