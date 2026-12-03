-- Zgłoszenia pracowników: a record of what is changed in a submission's data after the client sent it.
-- Step 1 of the automatic check (owner, 2026-12-03): the record will be used to write checking rules and to measure
-- an automatic check against the HR person's decisions. No page reads it; service role only.
-- Additive, safe to run twice (one transaction). Apply against the shared TD CONSULTING GROUP project.
--
-- zatrudnienie_oryginaly  one row per submission: the payload exactly as it was inserted (stan 'oryginal').
--                         A separate 1:1 table and not "the first log entry", because the original is one object, not
--                         a change of a key: reading it is one row, the log stays one shape (one key, before, after),
--                         and any later state = the original + the changes in order of id. `zrodlo` says who inserted
--                         it: 'formularz' (the public form, anon) is a client submission; 'portal' (import, Akta) and
--                         'funkcja' (wFirma reconciliation) are records the office created, not something to check.
--                         Rows that existed before this migration get stan 'nieznany' and payload null: they were
--                         already edited, and their current payload is NOT what the client sent.
--                         No row (e.g. after the 36-month cleanup) means the same as 'nieznany'.
-- zatrudnienie_zmiany     one row per changed top-level payload key on every UPDATE (and one for a change of
--                         `status`), written by a statement trigger, so every path is caught: zatrudnienie_payload_zmien,
--                         direct updates from the pages, the service-role functions (wyslij-komplet, powiadom, zadania,
--                         skany) and SQL run by hand. przed / po: SQL null = the key was missing, JSON null = null;
--                         a value over 64 kB is replaced by {"_za_duze": true, "bajtow": n}.
--   rodzaj  'dane'    a data field (what the analysis is about)
--           'obieg'   machine / workflow bookkeeping, not a data correction (zatrudnienie_zmiany_rodzaj):
--                       wyslano        send log appended by wyslij-komplet (who, when, to whom)
--                       komplet        path of the generated PDF, written by umowa-zlecenie.js after "Generuj komplet"
--                       documents      list of files uploaded by the form (written with the submission; no typed data)
--                       k_zus, k_pup   "done" marks of the ZUS / labour-office duty (kontrola.js, zadania)
--                       _*             every key starting with "_": _powiadomiono (powiadom: Telegram notice sent),
--                                      _import (import.js / akta-skany.js / wfirma-zgodnosc), _archiwum, _zid
--           'status'  the column `status` (nowe -> sprawdzone -> wyslane -> zatrudniony / archiwum): an event, kept
--                     because the moment a submission was checked or sent matters
--   kto     an authenticated portal user: the e-mail from the JWT claims (request.jwt.claims), `uzytkownik` = sub.
--           service role: 'system', or the e-mail in the header x-portal-kto (trusted ONLY with the service role, which
--           a browser never holds; the functions put there the e-mail of the signed-in person they act for).
--           anything else: 'system'. Nothing is ever taken from the payload.
--   kanal   'portal' (authenticated) | 'funkcja' (service_role; `funkcja` = header x-portal-funkcja) |
--           'formularz' (anon) | 'sql' (no API request: SQL by hand, pg_cron); `rola` = the role, `sciezka` = the
--           API path (/rpc/zatrudnienie_payload_zmien, /zatrudnienie_zgloszenia), `transakcja` groups one save.
-- A failure of the record never fails the save: the insert runs in its own exception block and only raises a WARNING
-- (no data in the text).
--
-- Privacy (both tables hold PESEL, document numbers, addresses, before and after):
--   RLS on, no policies; nothing for anon / authenticated; the service role may only SELECT (nobody but the trigger
--   and the cleanup — owner, security definer — writes or deletes). Sequence: no rights for anyone.
--   Rows go with their submission (FK on delete cascade; the only delete path is zatrudnienie.js "Usuń", the
--   files of the form are removed there too).
--   Akta osobowe: destroying or handing over a file (skany zniszczTeczke) removes the scans, their rows and what the
--   intake read from them, but never the submission row. Values read from scans that went into the Rejestr (validity
--   dates, skany -> zatrudnienie_payload_zmien) are logged here, so the daily cleanup also removes the record and the
--   original of every person whose file has akta_przechowanie.stan 'zniszczono' / 'wydano'. Nothing in the portal
--   anonymises a submission today; if that is added, it must delete from both tables for that id.
--   Cap: 36 months from the change (log) / from the insert (original), daily cron 'portal-zatrudnienie-zmiany'.
--
-- Analysis (service role): zatrudnienie_zmiany_statystyka(od, do, tylko_formularz) per key,
-- zatrudnienie_zmiany_przebieg(od, do) per submission.
--
-- Roll back:  select cron.unschedule('portal-zatrudnienie-zmiany');
--   drop trigger if exists zz_zmiany_po_zmianie on public.zatrudnienie_zgloszenia;
--   drop trigger if exists zz_zmiany_po_dodaniu on public.zatrudnienie_zgloszenia;
--   drop table if exists public.zatrudnienie_zmiany, public.zatrudnienie_oryginaly;
--   drop function if exists public.zz_zmiany_po_zmianie(), public.zz_zmiany_po_dodaniu(), public.zz_zmiany_kto(),
--     public.zz_zmiany_wartosc(jsonb), public.zz_zmiany_pusta(jsonb), public.zatrudnienie_zmiany_rodzaj(text),
--     public.zatrudnienie_zmiany_sprzataj(int), public.zatrudnienie_zmiany_statystyka(timestamptz, timestamptz, boolean),
--     public.zatrudnienie_zmiany_przebieg(timestamptz, timestamptz);

begin;

-- ---- tables -------------------------------------------------------------------------------------------------------
create table if not exists public.zatrudnienie_oryginaly (
  zgloszenie_id uuid primary key references public.zatrudnienie_zgloszenia (id) on delete cascade,
  stan          text not null check (stan in ('oryginal', 'nieznany')),
  payload       jsonb,
  status        text,
  zrodlo        text not null,
  kto           text not null,
  funkcja       text,
  zapisano_at   timestamptz not null default now(),
  constraint zatrudnienie_oryginaly_payload check ((stan = 'oryginal') = (payload is not null))
);

create table if not exists public.zatrudnienie_zmiany (
  id            bigint generated always as identity primary key,
  zgloszenie_id uuid not null references public.zatrudnienie_zgloszenia (id) on delete cascade,
  at            timestamptz not null default now(),
  transakcja    bigint,
  rodzaj        text not null check (rodzaj in ('dane', 'obieg', 'status')),
  klucz         text not null,
  przed         jsonb,
  po            jsonb,
  kto           text not null,
  uzytkownik    uuid,
  rola          text,
  kanal         text not null,
  funkcja       text,
  sciezka       text
);
create index if not exists zatrudnienie_zmiany_zgl on public.zatrudnienie_zmiany (zgloszenie_id, id);
create index if not exists zatrudnienie_zmiany_at on public.zatrudnienie_zmiany (at);
create index if not exists zatrudnienie_oryginaly_at on public.zatrudnienie_oryginaly (zapisano_at);

alter table public.zatrudnienie_oryginaly enable row level security;
alter table public.zatrudnienie_zmiany enable row level security;
revoke all on table public.zatrudnienie_oryginaly, public.zatrudnienie_zmiany from public, anon, authenticated, service_role;
grant select on table public.zatrudnienie_oryginaly, public.zatrudnienie_zmiany to service_role;
revoke all on sequence public.zatrudnienie_zmiany_id_seq from public, anon, authenticated, service_role;

-- ---- helpers ------------------------------------------------------------------------------------------------------
-- 'obieg' = bookkeeping (see the header), everything else 'dane'
create or replace function public.zatrudnienie_zmiany_rodzaj(p_klucz text) returns text
language sql immutable set search_path = '' as $$
  select case when left(p_klucz, 1) = '_' or p_klucz in ('wyslano', 'komplet', 'documents', 'k_zus', 'k_pup')
              then 'obieg' else 'dane' end
$$;

-- empty = missing, JSON null, a blank string, [] or {}
create or replace function public.zz_zmiany_pusta(v jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select v is null or v = 'null'::jsonb or v = '[]'::jsonb or v = '{}'::jsonb
      or (jsonb_typeof(v) = 'string' and btrim(v #>> '{}') = '')
$$;

create or replace function public.zz_zmiany_wartosc(v jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when v is null then null
              when octet_length(v::text) > 65536 then jsonb_build_object('_za_duze', true, 'bajtow', octet_length(v::text))
              else v end
$$;

-- who and through what: only the JWT claims and, for the service role, two headers its functions set
create or replace function public.zz_zmiany_kto(
  out kto text, out uzytkownik uuid, out rola text, out kanal text, out funkcja text, out sciezka text)
language plpgsql stable set search_path = '' as $$
declare
  c jsonb; h jsonb; e text; f text;
begin
  begin c := nullif(current_setting('request.jwt.claims', true), '')::jsonb; exception when others then c := null; end;
  begin h := nullif(current_setting('request.headers', true), '')::jsonb; exception when others then h := null; end;
  if jsonb_typeof(c) is distinct from 'object' then c := null; end if;
  if jsonb_typeof(h) is distinct from 'object' then h := null; end if;
  rola := left(coalesce(nullif(c ->> 'role', ''), nullif(current_setting('role', true), 'none'), session_user::text), 64);
  sciezka := left(nullif(current_setting('request.path', true), ''), 120);
  kto := 'system';
  if rola = 'authenticated' then
    kanal := 'portal';
    begin uzytkownik := (c ->> 'sub')::uuid; exception when others then uzytkownik := null; end;
    e := lower(btrim(c ->> 'email'));
    kto := case when e ~ '^[^@[:space:]]{1,100}@[^@[:space:]]{1,150}$' then e
                else 'uzytkownik:' || coalesce(uzytkownik::text, '?') end;
  elsif rola = 'service_role' then
    kanal := 'funkcja';
    f := lower(btrim(h ->> 'x-portal-funkcja'));
    funkcja := case when f ~ '^[a-z0-9][a-z0-9_-]{0,39}$' then f end;
    e := lower(btrim(h ->> 'x-portal-kto'));
    if e ~ '^[^@[:space:]]{1,100}@[^@[:space:]]{1,150}$' then kto := e; end if;
  elsif rola = 'anon' then
    kanal := 'formularz';
  else
    kanal := 'sql';
  end if;
end $$;

-- ---- triggers -----------------------------------------------------------------------------------------------------
create or replace function public.zz_zmiany_po_dodaniu() returns trigger
language plpgsql security definer set search_path = '' as $$
declare w record;
begin
  begin
    select * into w from public.zz_zmiany_kto();
    insert into public.zatrudnienie_oryginaly (zgloszenie_id, stan, payload, status, zrodlo, kto, funkcja)
    select n.id, 'oryginal', n.payload, n.status, w.kanal, w.kto, w.funkcja
      from zz_nowe n
     where n.payload is not null
    on conflict (zgloszenie_id) do nothing;
  exception when others then
    raise warning 'zatrudnienie_oryginaly: zapis pominięty (%)', sqlstate;
  end;
  return null;
end $$;

create or replace function public.zz_zmiany_po_zmianie() returns trigger
language plpgsql security definer set search_path = '' as $$
declare w record;
begin
  begin
    select * into w from public.zz_zmiany_kto();
    insert into public.zatrudnienie_zmiany
           (zgloszenie_id, transakcja, rodzaj, klucz, przed, po, kto, uzytkownik, rola, kanal, funkcja, sciezka)
    select n.id, txid_current(), x.rodzaj, x.klucz, public.zz_zmiany_wartosc(x.przed), public.zz_zmiany_wartosc(x.po),
           w.kto, w.uzytkownik, w.rola, w.kanal, w.funkcja, w.sciezka
      from zz_stare o
      join zz_nowe n on n.id = o.id
     cross join lateral (
           select public.zatrudnienie_zmiany_rodzaj(k.k) as rodzaj, k.k as klucz, o.payload -> k.k as przed, n.payload -> k.k as po
             from (select jsonb_object_keys(case when jsonb_typeof(o.payload) = 'object' then o.payload else '{}'::jsonb end)
                   union
                   select jsonb_object_keys(case when jsonb_typeof(n.payload) = 'object' then n.payload else '{}'::jsonb end)) k (k)
            where o.payload is distinct from n.payload
              and (o.payload -> k.k) is distinct from (n.payload -> k.k)
           union all
           select 'status', 'status', to_jsonb(o.status), to_jsonb(n.status)
            where o.status is distinct from n.status
         ) x
     order by n.id, x.rodzaj, x.klucz;
  exception when others then
    raise warning 'zatrudnienie_zmiany: zapis pominięty (%)', sqlstate;
  end;
  return null;
end $$;

drop trigger if exists zz_zmiany_po_dodaniu on public.zatrudnienie_zgloszenia;
create trigger zz_zmiany_po_dodaniu after insert on public.zatrudnienie_zgloszenia
  referencing new table as zz_nowe
  for each statement execute function public.zz_zmiany_po_dodaniu();

drop trigger if exists zz_zmiany_po_zmianie on public.zatrudnienie_zgloszenia;
create trigger zz_zmiany_po_zmianie after update on public.zatrudnienie_zgloszenia
  referencing old table as zz_stare new table as zz_nowe
  for each statement execute function public.zz_zmiany_po_zmianie();

-- rows that existed before: their original is unknown (they were already edited) — said so, nothing pretended
insert into public.zatrudnienie_oryginaly (zgloszenie_id, stan, payload, status, zrodlo, kto)
select z.id, 'nieznany', null, null, 'sprzed_zapisu', 'system'
  from public.zatrudnienie_zgloszenia z
on conflict (zgloszenie_id) do nothing;

-- ---- retention ----------------------------------------------------------------------------------------------------
-- at most 36 months (a shorter period may be passed, never a longer one); and nothing of a person whose personnel
-- file was destroyed or handed over
create or replace function public.zatrudnienie_zmiany_sprzataj(p_miesiecy int default 36) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  granica timestamptz;
  a bigint := 0; b bigint := 0; c bigint := 0; d bigint := 0;
begin
  if p_miesiecy is null or p_miesiecy < 1 or p_miesiecy > 36 then
    raise exception 'zatrudnienie_zmiany_sprzataj: okres poza zakresem 1..36' using errcode = '22023';
  end if;
  granica := now() - make_interval(months => p_miesiecy);
  delete from public.zatrudnienie_zmiany where at < granica;
  get diagnostics a = row_count;
  delete from public.zatrudnienie_oryginaly where zapisano_at < granica;
  get diagnostics b = row_count;
  if to_regclass('public.akta_przechowanie') is not null then
    execute 'delete from public.zatrudnienie_zmiany z using public.akta_przechowanie p
              where p.worker_id = z.zgloszenie_id and p.stan in (''zniszczono'', ''wydano'')';
    get diagnostics c = row_count;
    execute 'delete from public.zatrudnienie_oryginaly o using public.akta_przechowanie p
              where p.worker_id = o.zgloszenie_id and p.stan in (''zniszczono'', ''wydano'')';
    get diagnostics d = row_count;
  end if;
  return jsonb_build_object('zmiany', a, 'oryginaly', b, 'zmiany_akta', c, 'oryginaly_akta', d);
end $$;

select cron.unschedule(jobname) from cron.job where jobname = 'portal-zatrudnienie-zmiany';
select cron.schedule('portal-zatrudnienie-zmiany', '30 3 * * *', $$select public.zatrudnienie_zmiany_sprzataj()$$);

-- ---- analysis (service role, read only) ---------------------------------------------------------------------------
-- per data key: how often it was changed, in how many submissions, from empty to filled / a real correction /
-- the same text in another form (case, spaces, punctuation) / cleared; by a person or by the system.
-- p_tylko_formularz: only submissions whose original from the public form is known.
create or replace function public.zatrudnienie_zmiany_statystyka(
  p_od timestamptz default null, p_do timestamptz default null, p_tylko_formularz boolean default true)
returns table (klucz text, zmian bigint, zgloszen bigint, uzupelnione bigint, poprawione bigint, kosmetyczne bigint,
               wyczyszczone bigint, przez_osoby bigint, przez_system bigint, ostatnia timestamptz)
language sql stable security invoker set search_path = '' as $$
  with z as (
    select z.klucz, z.zgloszenie_id, z.at, z.kto,
           public.zz_zmiany_pusta(z.przed) as pp, public.zz_zmiany_pusta(z.po) as pu,
           jsonb_typeof(z.przed) = 'string' and jsonb_typeof(z.po) = 'string'
             and lower(regexp_replace(z.przed #>> '{}', '[^[:alnum:]]', '', 'g'))
               = lower(regexp_replace(z.po #>> '{}', '[^[:alnum:]]', '', 'g')) as kosm
      from public.zatrudnienie_zmiany z
     where z.rodzaj = 'dane'
       and (p_od is null or z.at >= p_od) and (p_do is null or z.at < p_do)
       and (not coalesce(p_tylko_formularz, true) or exists (
             select 1 from public.zatrudnienie_oryginaly o
              where o.zgloszenie_id = z.zgloszenie_id and o.stan = 'oryginal' and o.zrodlo = 'formularz'))
  )
  select z.klucz, count(*), count(distinct z.zgloszenie_id),
         count(*) filter (where z.pp and not z.pu),
         count(*) filter (where not z.pp and not z.pu and not coalesce(z.kosm, false)),
         count(*) filter (where not z.pp and not z.pu and coalesce(z.kosm, false)),
         count(*) filter (where not z.pp and z.pu),
         count(*) filter (where z.kto <> 'system'),
         count(*) filter (where z.kto = 'system'),
         max(z.at)
    from z
   group by z.klucz
   order by 2 desc, 1
$$;

-- per submission from the public form: when it came, when it was first checked / sent / marked employed, and how many
-- data changes (and keys) people made before it was sent — the yardstick for an automatic check
create or replace function public.zatrudnienie_zmiany_przebieg(p_od timestamptz default null, p_do timestamptz default null)
returns table (zgloszenie_id uuid, wplynelo timestamptz, sprawdzone_at timestamptz, wyslane_at timestamptz,
               zatrudniony_at timestamptz, zmian_danych bigint, kluczy bigint, zmian_przed_wyslaniem bigint, kto_sprawdzil text)
language sql stable security invoker set search_path = '' as $$
  with z as (
    select z.*, min(z.at) filter (where z.rodzaj = 'status' and z.po = '"wyslane"') over (partition by z.zgloszenie_id) as wys,
           min(z.id) filter (where z.rodzaj = 'status' and z.po = '"wyslane"') over (partition by z.zgloszenie_id) as wys_id
      from public.zatrudnienie_zmiany z
  )
  select o.zgloszenie_id, o.zapisano_at,
         min(z.at) filter (where z.rodzaj = 'status' and z.po = '"sprawdzone"'),
         min(z.wys),
         min(z.at) filter (where z.rodzaj = 'status' and z.po = '"zatrudniony"'),
         count(z.id) filter (where z.rodzaj = 'dane' and z.kto <> 'system'),
         count(distinct z.klucz) filter (where z.rodzaj = 'dane' and z.kto <> 'system'),
         count(z.id) filter (where z.rodzaj = 'dane' and z.kto <> 'system' and (z.wys_id is null or z.id < z.wys_id)),
         (array_agg(z.kto order by z.id) filter (where z.rodzaj = 'status' and z.po = '"sprawdzone"'))[1]
    from public.zatrudnienie_oryginaly o
    left join z on z.zgloszenie_id = o.zgloszenie_id
   where o.stan = 'oryginal' and o.zrodlo = 'formularz'
     and (p_od is null or o.zapisano_at >= p_od) and (p_do is null or o.zapisano_at < p_do)
   group by o.zgloszenie_id, o.zapisano_at
   order by o.zapisano_at
$$;

-- ---- function rights ----------------------------------------------------------------------------------------------
revoke all on function public.zz_zmiany_po_dodaniu() from public, anon, authenticated, service_role;
revoke all on function public.zz_zmiany_po_zmianie() from public, anon, authenticated, service_role;
revoke all on function public.zz_zmiany_kto() from public, anon, authenticated, service_role;
revoke all on function public.zz_zmiany_wartosc(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.zatrudnienie_zmiany_sprzataj(int) from public, anon, authenticated, service_role;
revoke all on function public.zz_zmiany_pusta(jsonb) from public, anon, authenticated;
revoke all on function public.zatrudnienie_zmiany_rodzaj(text) from public, anon, authenticated;
revoke all on function public.zatrudnienie_zmiany_statystyka(timestamptz, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.zatrudnienie_zmiany_przebieg(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.zz_zmiany_pusta(jsonb), public.zatrudnienie_zmiany_rodzaj(text),
  public.zatrudnienie_zmiany_statystyka(timestamptz, timestamptz, boolean),
  public.zatrudnienie_zmiany_przebieg(timestamptz, timestamptz) to service_role;

commit;
