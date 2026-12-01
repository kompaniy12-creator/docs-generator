-- Independent backup of the portal's file storage (edge function `kopia`).
-- Storage objects are not part of the database backups and the buckets keep no versions, so:
--   layer 1: every new / changed object of the protected buckets is copied into the private bucket `kopie`
--            (kopie/<bucket>/<wersja>/<path>); a deleted source keeps its copy for the retention period;
--   layer 2: a puller on the office's own hosting (JDM, Poland) downloads the copies and confirms them (sha256).
-- The bucket `maile-wyslane` has rules of its own (30 days from when no mail uses the file): maile_przechowywanie.sql,
-- to be run again after this file.
-- Everything here is service role only: no policies, nothing for anon / authenticated. Purely additive.

insert into storage.buckets (id, name, public) values ('kopie', 'kopie', false) on conflict (id) do nothing;

create table if not exists public.kopie_pliki (
  id                 bigint generated always as identity primary key,
  bucket             text not null,
  sciezka            text not null,
  wersja             text not null,              -- <source updated_at, UTC>-<etag prefix>
  rozmiar            bigint,                     -- bytes of the copy (counted while hashing it)
  etag               text,                       -- of the source version
  zrodlo_updated_at  timestamptz,                -- of the source version
  kopia_sciezka      text not null,              -- path inside the bucket `kopie`
  sha256             text,                       -- of the copy, computed right after copying
  utworzono_at       timestamptz not null default now(),
  proba_at           timestamptz not null default now(),   -- last attempt (a claim: overlapping runs skip it)
  proby              integer not null default 1,
  blad               text,
  skopiowano_at      timestamptz,
  zastapiona_at      timestamptz,                -- a newer version of the same path was copied
  zrodlo_usuniete_at timestamptz,                -- the source object disappeared (the copy stays)
  zewn_at            timestamptz,                -- the external copy confirmed it
  zewn_sha256        text,
  wyczyszczono_at    timestamptz,                -- retention: the copy was removed from `kopie`
  zewn_usunieto_at   timestamptz,                -- ... and the external copy confirmed its removal too
  unique (bucket, sciezka, wersja)
);
create index if not exists kopie_pliki_czekajace on public.kopie_pliki (id)
  where skopiowano_at is not null and zewn_at is null and wyczyszczono_at is null;
create index if not exists kopie_pliki_aktywne on public.kopie_pliki (id)
  where wyczyszczono_at is null and zastapiona_at is null;
alter table public.kopie_pliki enable row level security;
revoke all on public.kopie_pliki from anon, authenticated;

-- runs that did something, restores (who, which record) and errors — counts and ids only, never paths
create table if not exists public.kopie_log (
  id    bigint generated always as identity primary key,
  at    timestamptz not null default now(),
  akcja text not null,
  ok    boolean not null default true,
  kto   text,
  info  jsonb
);
create index if not exists kopie_log_at on public.kopie_log (at desc);
alter table public.kopie_log enable row level security;
revoke all on public.kopie_log from anon, authenticated;

-- calls made with the external copy's key: one row per minute, a counter only (rate limit + trace)
create table if not exists public.kopie_limit (
  okno timestamptz primary key,
  n    integer not null default 0
);
alter table public.kopie_limit enable row level security;
revoke all on public.kopie_limit from anon, authenticated;

create or replace function public.kopie_limit_hit(p_max integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v integer;
begin
  insert into public.kopie_limit as l (okno, n) values (date_trunc('minute', now()), 1)
  on conflict (okno) do update set n = l.n + 1
  returning n into v;
  return v <= p_max;
end $$;
revoke all on function public.kopie_limit_hit(integer) from public, anon, authenticated;
grant execute on function public.kopie_limit_hit(integer) to service_role;

-- the source objects of the given buckets, a page at a time (keyset: after bucket / path)
create or replace function public.kopie_lista_zrodel(p_buckets text[], p_po_bucket text default '', p_po_sciezka text default '', p_limit integer default 1000)
returns table (bucket text, sciezka text, updated_at timestamptz, rozmiar bigint, etag text)
language sql stable security definer set search_path = '' as $$
  select o.bucket_id::text, o.name::text, coalesce(o.updated_at, o.created_at),
         nullif(o.metadata->>'size', '')::bigint, nullif(trim(both '"' from o.metadata->>'eTag'), '')
  from storage.objects o
  where o.bucket_id = any(p_buckets) and o.bucket_id <> 'kopie'
    and o.metadata is not null and o.name not like '%.emptyFolderPlaceholder'
    and (o.bucket_id collate "C", o.name collate "C") > (coalesce(p_po_bucket, '') collate "C", coalesce(p_po_sciezka, '') collate "C")
  order by o.bucket_id collate "C", o.name collate "C"
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000)
$$;
revoke all on function public.kopie_lista_zrodel(text[], text, text, integer) from public, anon, authenticated;
grant execute on function public.kopie_lista_zrodel(text[], text, text, integer) to service_role;

-- totals for the administrator's "stan" and for the daily health check (numbers and dates only)
create or replace function public.kopie_stan() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'buckety', coalesce((select jsonb_agg(x order by x->>'bucket') from (
      select jsonb_build_object(
        'bucket', bucket,
        'aktualne', count(*) filter (where skopiowano_at is not null and zastapiona_at is null and zrodlo_usuniete_at is null),
        'bajty', coalesce(sum(rozmiar) filter (where skopiowano_at is not null), 0),
        'starsze_wersje', count(*) filter (where skopiowano_at is not null and zastapiona_at is not null),
        'zrodlo_usuniete', count(*) filter (where skopiowano_at is not null and zastapiona_at is null and zrodlo_usuniete_at is not null),
        'czeka_na_kopie', count(*) filter (where skopiowano_at is null),
        'bledy', count(*) filter (where skopiowano_at is null and blad is not null),
        'czeka_zewn', count(*) filter (where skopiowano_at is not null and zewn_at is null),
        'zewn_potwierdzone', count(*) filter (where zewn_at is not null)) x
      from public.kopie_pliki where wyczyszczono_at is null group by bucket) s), '[]'::jsonb),
    'czeka_zewn', (select count(*) from public.kopie_pliki where skopiowano_at is not null and zewn_at is null and wyczyszczono_at is null),
    'najstarszy_czekajacy_at', (select min(skopiowano_at) from public.kopie_pliki where skopiowano_at is not null and zewn_at is null and wyczyszczono_at is null),
    'zewn_ostatnie_at', (select max(zewn_at) from public.kopie_pliki),
    'zewn_kontakt_at', (select max(okno) from public.kopie_limit),
    'bledy', (select count(*) from public.kopie_pliki where skopiowano_at is null and blad is not null and wyczyszczono_at is null),
    'wyczyszczone_do_potwierdzenia', (select count(*) from public.kopie_pliki where wyczyszczono_at is not null and zewn_at is not null and zewn_usunieto_at is null))
$$;
revoke all on function public.kopie_stan() from public, anon, authenticated;
grant execute on function public.kopie_stan() to service_role;

-- retention: a copy whose source was deleted (or which was replaced by a newer version) is removed after this many days
insert into public.portal_ustawienia (key, value) values ('kopie', '{"dni_po_usunieciu": 90}'::jsonb) on conflict (key) do nothing;

-- schedules (UTC); the key comes from Vault through portal_cron_call (see portal_cron.sql)
select cron.unschedule(jobname) from cron.job where jobname in ('portal-kopia', 'portal-kopia-sprzataj');
select cron.schedule('portal-kopia',           '3,18,33,48 * * * *', $$select public.portal_cron_call('kopia', 'zbierz')$$);
select cron.schedule('portal-kopia-sprzataj',  '50 2 * * *',         $$select public.portal_cron_call('kopia', 'sprzataj')$$);
