-- Autokontrola zgłoszeń: the automatic check of worker submissions in SHADOW mode (owner, 2026-12-04, step 2 of
-- "auto komplet"). The portal checks every submission itself, records its verdict and the problems it found, and
-- compares the verdict on the ORIGINAL data with what the HR officer then did — so the owner can see, after a few dozen
-- submissions, how often the automatic check agreed. It never sends anything and never changes a submission.
-- Rules: supabase/functions/autokontrola/logic.ts. Additive, safe to run twice (one transaction).
--
--   autokontrola_wyniki      one row per distinct result: rodzaj 'biezacy' (the data as they are now; a new row only when
--                            the result changes) or 'oryginal' (the data as the client sent them, from
--                            zatrudnienie_oryginaly, judged at the moment they came in; one per rules version).
--                            problemy: [{kod, waga, rodzaj, pola, blok, tekst}] — codes, field NAMES and fixed Polish
--                            sentences; never a value of the submission.
--   autokontrola_porownania  one row per submission: the original verdict against what HR did before the komplet went out
--                            (keys a person corrected — names only — and the codes of rules that raised a false alarm)
--   autokontrola_kolejka     submissions waiting for a check (trigger below), service role only
--
-- The queue: a trigger on zatrudnienie_zgloszenia queues a submission when it is inserted, when its status changes, and
-- when its data change while it is open (nowe / sprawdzone / wyslane) — in its own exception block, so a save never
-- fails because of the check. pg_cron looks at the queue every 2 minutes and calls the function `autokontrola`
-- (action "kolejka") when it holds something; nightly (action "noc") every open submission is checked again.
--
-- Access: staff of the Kadry section with the page key kadry.zgloszenia read the results and the comparison (RLS);
-- the statistics (autokontrola_statystyka) only administrators; only the function (service role) writes. anon: nothing.
-- Retention: rows go with their submission (on delete cascade); at most 36 months; and nothing of a person whose personnel
-- file was destroyed or handed over (as zatrudnienie_zmiany_sprzataj), daily.
--
-- Rollout: 1) run this file (supabase db query --linked -f supabase/migrations/autokontrola.sql);
--          2) supabase functions deploy autokontrola;  3) publish the pages. Until 2) the cron calls fail harmlessly
--          (the queue just waits) and the card says "jeszcze nie sprawdzono".
-- Roll back:
--   select cron.unschedule(jobname) from cron.job where jobname in ('portal-autokontrola-kolejka', 'portal-autokontrola-noc', 'portal-autokontrola-sprzataj');
--   drop trigger if exists autokontrola_kolejka_zgl on public.zatrudnienie_zgloszenia;
--   drop table if exists public.autokontrola_porownania, public.autokontrola_wyniki, public.autokontrola_kolejka;
--   drop function if exists public.autokontrola_do_kolejki(), public.autokontrola_kolejka_uruchom(),
--     public.autokontrola_sprzataj(int), public.autokontrola_statystyka(timestamptz, timestamptz, text);

begin;

-- ---------------------------------------------------------------- tables
create table if not exists public.autokontrola_wyniki (
  id            bigint generated always as identity primary key,
  zgloszenie_id uuid not null references public.zatrudnienie_zgloszenia (id) on delete cascade,
  at            timestamptz not null default now(),
  rodzaj        text not null check (rodzaj in ('biezacy', 'oryginal')),
  status_zgl    text,
  zrodlo        text,
  odcisk        text not null check (char_length(odcisk) <= 4000),
  wersja_regul  text not null check (char_length(wersja_regul) <= 40),
  werdykt       text not null check (werdykt in ('gotowe', 'do_sprawdzenia', 'blokada')),
  problemy      jsonb not null default '[]'::jsonb check (jsonb_typeof(problemy) = 'array' and pg_column_size(problemy) < 100000),
  bledow        int not null default 0
);
create index if not exists autokontrola_wyniki_zgl on public.autokontrola_wyniki (zgloszenie_id, rodzaj, id desc);
create index if not exists autokontrola_wyniki_at on public.autokontrola_wyniki (at);

create table if not exists public.autokontrola_porownania (
  zgloszenie_id  uuid primary key references public.zatrudnienie_zgloszenia (id) on delete cascade,
  wersja_regul   text not null,
  werdykt_auto   text check (werdykt_auto in ('gotowe', 'do_sprawdzenia', 'blokada')),
  wynik          text not null check (wynik in ('w_toku', 'zgodne', 'przeoczenie', 'falszywy_alarm', 'czesciowo', 'brak_oryginalu')),
  akcja          text check (akcja in ('wyslane', 'zatrudniony')),
  akcja_at       timestamptz,
  poprawione     text[] not null default '{}',   -- payload keys a person changed before the komplet went out
  kosmetyczne    text[] not null default '{}',   -- the same text in another form (case, spaces)
  trafione       text[] not null default '{}',   -- corrected keys a problem pointed at
  przeoczone     text[] not null default '{}',   -- corrected keys no problem pointed at (misses)
  falszywe       text[] not null default '{}',   -- rule codes whose fields nobody corrected (false alarms)
  sprawdzone_at  timestamptz,
  komplet_at     timestamptz,
  wyslane_at     timestamptz,
  zatrudniony_at timestamptz,
  przeliczono_at timestamptz not null default now()
);
create index if not exists autokontrola_porownania_wynik on public.autokontrola_porownania (wynik);

create table if not exists public.autokontrola_kolejka (
  id            bigint generated always as identity primary key,
  zgloszenie_id uuid not null,
  dodano_at     timestamptz not null default now()
);
create index if not exists autokontrola_kolejka_zgl on public.autokontrola_kolejka (zgloszenie_id);

-- ---------------------------------------------------------------- the queue
create or replace function public.autokontrola_do_kolejki() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  begin
    if tg_op = 'INSERT'
       or old.status is distinct from new.status
       or (new.status in ('nowe', 'sprawdzone', 'wyslane') and old.payload is distinct from new.payload) then
      insert into public.autokontrola_kolejka (zgloszenie_id) values (new.id);
    end if;
  exception when others then
    raise warning 'autokontrola_kolejka: pominięto (%)', sqlstate;
  end;
  return null;
end $$;
drop trigger if exists autokontrola_kolejka_zgl on public.zatrudnienie_zgloszenia;
create trigger autokontrola_kolejka_zgl after insert or update on public.zatrudnienie_zgloszenia
  for each row execute function public.autokontrola_do_kolejki();

create or replace function public.autokontrola_kolejka_uruchom() returns void
language sql security definer set search_path to '' as $$
  select public.portal_cron_call('autokontrola', 'kolejka') from (select 1) x where exists (select 1 from public.autokontrola_kolejka)
$$;

-- ---------------------------------------------------------------- retention
create or replace function public.autokontrola_sprzataj(p_miesiecy int default 36) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare granica timestamptz; a bigint := 0; b bigint := 0; c bigint := 0;
begin
  if p_miesiecy is null or p_miesiecy < 1 or p_miesiecy > 36 then
    raise exception 'autokontrola_sprzataj: okres poza zakresem 1..36' using errcode = '22023';
  end if;
  granica := now() - make_interval(months => p_miesiecy);
  delete from public.autokontrola_wyniki where at < granica;
  get diagnostics a = row_count;
  delete from public.autokontrola_porownania where przeliczono_at < granica;
  get diagnostics b = row_count;
  if to_regclass('public.akta_przechowanie') is not null then
    execute 'delete from public.autokontrola_wyniki w using public.akta_przechowanie p
              where p.worker_id = w.zgloszenie_id and p.stan in (''zniszczono'', ''wydano'')';
    execute 'delete from public.autokontrola_porownania w using public.akta_przechowanie p
              where p.worker_id = w.zgloszenie_id and p.stan in (''zniszczono'', ''wydano'')';
    get diagnostics c = row_count;
  end if;
  -- entries of a submission deleted meanwhile, and anything stuck for a week
  delete from public.autokontrola_kolejka q where q.dodano_at < now() - interval '7 days'
     or not exists (select 1 from public.zatrudnienie_zgloszenia z where z.id = q.zgloszenie_id);
  return jsonb_build_object('wyniki', a, 'porownania', b, 'akta', c);
end $$;

-- ---------------------------------------------------------------- statistics (administrators)
-- p_od / p_do: submissions that came in in this period (null = all); p_wersja: one rules version (null = the current
-- comparisons, whatever version computed them). Counts, field names and rule codes only.
create or replace function public.autokontrola_statystyka(p_od timestamptz default null, p_do timestamptz default null, p_wersja text default null)
returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare r jsonb;
begin
  if not public.is_portal_admin() and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Statystyka kontroli automatycznej jest dostępna tylko dla administratorów.' using errcode = '42501';
  end if;
  with c as (
    select c.* from public.autokontrola_porownania c
      join public.zatrudnienie_zgloszenia z on z.id = c.zgloszenie_id
     where (p_od is null or z.created_at >= p_od) and (p_do is null or z.created_at < p_do)
       and (p_wersja is null or c.wersja_regul = p_wersja)
  ), d as (select * from c where wynik not in ('w_toku', 'brak_oryginalu')),
  ost as (   -- the current verdict of each open submission
    select distinct on (w.zgloszenie_id) w.zgloszenie_id, w.werdykt, w.problemy
      from public.autokontrola_wyniki w join public.zatrudnienie_zgloszenia z on z.id = w.zgloszenie_id
     where w.rodzaj = 'biezacy' and z.status in ('nowe', 'sprawdzone', 'wyslane')
     order by w.zgloszenie_id, w.id desc
  )
  select jsonb_build_object(
    'z_oryginalem', (select count(*) from c where wynik <> 'brak_oryginalu'),
    'bez_oryginalu', (select count(*) from c where wynik = 'brak_oryginalu'),
    'w_toku', (select count(*) from c where wynik = 'w_toku'),
    'decyzji', (select count(*) from d),
    'zgodne', (select count(*) from d where wynik = 'zgodne'),
    'procent', (select case when count(*) > 0 then round(100.0 * count(*) filter (where wynik = 'zgodne') / count(*), 1) end from d),
    'wg_wyniku', coalesce((select jsonb_object_agg(wynik, n) from (select wynik, count(*) n from c group by wynik) x), '{}'::jsonb),
    'wg_werdyktu', coalesce((select jsonb_agg(jsonb_build_object('werdykt', werdykt_auto, 'n', n, 'zgodne', zg) order by werdykt_auto)
                               from (select werdykt_auto, count(*) n, count(*) filter (where wynik = 'zgodne') zg from d group by werdykt_auto) x), '[]'::jsonb),
    'gotowe_trafnie', (select count(*) from d where werdykt_auto = 'gotowe' and wynik = 'zgodne'),
    'gotowe_bledne', (select count(*) from d where werdykt_auto = 'gotowe' and wynik <> 'zgodne'),
    'przeoczenia', coalesce((select jsonb_agg(jsonb_build_object('pole', k, 'n', n) order by n desc, k)
                               from (select k, count(*) n from d, unnest(przeoczone) k group by k order by 2 desc, 1 limit 20) x), '[]'::jsonb),
    'falszywe', coalesce((select jsonb_agg(jsonb_build_object('kod', k, 'n', n) order by n desc, k)
                            from (select k, count(*) n from d, unnest(falszywe) k group by k order by 2 desc, 1 limit 20) x), '[]'::jsonb),
    'trafione', coalesce((select jsonb_agg(jsonb_build_object('pole', k, 'n', n) order by n desc, k)
                            from (select k, count(*) n from d, unnest(trafione) k group by k order by 2 desc, 1 limit 20) x), '[]'::jsonb),
    'biezace', coalesce((select jsonb_object_agg(werdykt, n) from (select werdykt, count(*) n from ost group by werdykt) x), '{}'::jsonb),
    'problemy_biezace', coalesce((select jsonb_agg(jsonb_build_object('kod', kod, 'n', n) order by n desc, kod)
                            from (select e->>'kod' kod, count(distinct o.zgloszenie_id) n from ost o, jsonb_array_elements(o.problemy) e
                                   where e->>'waga' in ('blad', 'blokada') group by 1 order by 2 desc, 1 limit 20) x), '[]'::jsonb),
    'ostatnio', (select max(przeliczono_at) from c)
  ) into r;
  return r;
end $$;

-- ---------------------------------------------------------------- schedules
do $do$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobname) from cron.job where jobname in ('portal-autokontrola-kolejka', 'portal-autokontrola-noc', 'portal-autokontrola-sprzataj');
    perform cron.schedule('portal-autokontrola-kolejka', '*/2 * * * *', 'select public.autokontrola_kolejka_uruchom()');
    perform cron.schedule('portal-autokontrola-noc', '50 2 * * *', $c$select public.portal_cron_call('autokontrola', 'noc')$c$);
    perform cron.schedule('portal-autokontrola-sprzataj', '40 3 * * *', 'select public.autokontrola_sprzataj()');
  end if;
end $do$;

-- every submission that is still open gets its first check at once
insert into public.autokontrola_kolejka (zgloszenie_id)
select z.id from public.zatrudnienie_zgloszenia z
 where z.status in ('nowe', 'sprawdzone', 'wyslane')
   and not exists (select 1 from public.autokontrola_kolejka q where q.zgloszenie_id = z.id);

-- ---------------------------------------------------------------- access
alter table public.autokontrola_wyniki enable row level security;
alter table public.autokontrola_porownania enable row level security;
alter table public.autokontrola_kolejka enable row level security;   -- no policies: the trigger and the service role
revoke all on public.autokontrola_wyniki, public.autokontrola_porownania, public.autokontrola_kolejka from public, anon, authenticated;
grant select on public.autokontrola_wyniki, public.autokontrola_porownania to authenticated;
grant select, insert, delete on public.autokontrola_kolejka to service_role;
grant select, insert on public.autokontrola_wyniki to service_role;
grant select, insert, update on public.autokontrola_porownania to service_role;
revoke all on sequence public.autokontrola_wyniki_id_seq, public.autokontrola_kolejka_id_seq from public, anon, authenticated;

drop policy if exists autokontrola_wyniki_select on public.autokontrola_wyniki;
create policy autokontrola_wyniki_select on public.autokontrola_wyniki for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.zgloszenia'));
drop policy if exists autokontrola_porownania_select on public.autokontrola_porownania;
create policy autokontrola_porownania_select on public.autokontrola_porownania for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.zgloszenia'));

revoke all on function public.autokontrola_do_kolejki(), public.autokontrola_kolejka_uruchom(), public.autokontrola_sprzataj(int) from public, anon, authenticated;
revoke all on function public.autokontrola_statystyka(timestamptz, timestamptz, text) from public, anon;
grant execute on function public.autokontrola_statystyka(timestamptz, timestamptz, text) to authenticated, service_role;

comment on table public.autokontrola_wyniki is 'Autokontrola zgłoszeń (tryb testowy): werdykt i problemy — kody, nazwy pól, stałe zdania; bez wartości ze zgłoszenia.';
comment on table public.autokontrola_porownania is 'Autokontrola zgłoszeń: werdykt na danych oryginalnych wobec tego, co zrobił dział kadr (nazwy pól i kody reguł).';

commit;
