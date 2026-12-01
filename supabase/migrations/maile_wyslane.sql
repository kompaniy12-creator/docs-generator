-- Wysłane e-maile — the registry of every e-mail the portal sends (page maile.html, edge function `maile`).
--
--   maile_wyslane   one row per attempt (sent or failed), written by the sending functions through
--                   supabase/functions/_shared/maile.ts. The text is stored with links and secrets masked; login
--                   mails of the client profile are stored WITHOUT any text (also enforced by a check below).
--   maile_pliki     the attachments kept in the private bucket `maile-wyslane`, one entry per distinct content.
--   maile_dostep    who opened, downloaded or deleted what, and what the retention removed.
-- Mail written in the Poczta module is NOT copied: its text stays in the mailbox ("Wysłane"); maile_lista() only
-- reads the metadata that poczta_wyslane already keeps (recipients, subject, result).
--
-- dzial = the catalogue key (uprawnienia.js) a person needs, with its section, to see the row; the function keeps
-- the list of keys it accepts. null or an unknown key = administrators only.
--
-- A FILE IS NEVER DELETED WHILE A ROW USES IT. Its path is <sha256>/<8 hex>: the second part changes every time the
-- same content is stored anew. Recording first asks maile_plik(), which touches uzyto_at or opens a NEW entry;
-- cleaning first marks an entry (usuwany_at) — only when no row uses it and nobody touched it for an hour — and
-- then removes the object at that path. A marked entry is never handed out again, so a mail recorded meanwhile gets
-- its own copy. A run that dies half-way leaves marked entries, and the next run finishes them.
--
-- Service role only: RLS on, no policies, no grants, no storage policies. Additive; may be run again — then run
-- maile_przechowywanie.sql again too (newer retention, the hold "nie usuwać", newer versions of these functions).
-- The bucket is in the Storage backup (function `kopia`), with rules of its own: see maile_przechowywanie.sql.

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('maile-wyslane', 'maile-wyslane', false, 26214400, array['application/octet-stream'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.maile_wyslane (
  id                uuid primary key default gen_random_uuid(),
  czas              timestamptz not null default now(),
  funkcja           text not null check (funkcja ~ '^[a-z][a-z0-9-]{1,39}$'),   -- the edge function that sent it
  rodzaj            text not null check (rodzaj ~ '^[a-z][a-z0-9_]{1,39}$'),
  dzial             text check (dzial is null or dzial ~ '^[a-z][a-z0-9_.]{1,79}$'),
  od                text check (char_length(od) <= 300),
  do_adresy         text[] not null default '{}',
  dw                text[] not null default '{}',
  udw               text[] not null default '{}',
  temat             text check (char_length(temat) <= 300),
  tresc             text check (char_length(tresc) <= 200100),
  bez_tresci        text check (bez_tresci in ('bezpieczenstwo', 'retencja', 'sprzed_rejestru')),  -- why there is no text
  zalaczniki        jsonb not null default '[]'::jsonb check (jsonb_typeof(zalaczniki) = 'array'), -- [{nazwa, typ, rozmiar, sha256, sciezka}]; sciezka null = no copy
  klient            text check (char_length(klient) <= 300),                    -- klienci_baza.id, when known
  klient_nazwa      text check (char_length(klient_nazwa) <= 300),
  nip               text check (nip ~ '^\d{10}$'),
  zgloszenia        uuid[] not null default '{}',                               -- employment submissions (workers) it was about
  kto               text not null default 'system' check (char_length(kto) <= 254),
  wynik             text not null check (wynik in ('ok', 'blad')),
  message_id        text check (char_length(message_id) <= 300),
  blad              text check (char_length(blad) <= 60),                       -- a code (EAUTH, 550 …), never the server's text
  tresc_usunieto_at timestamptz,
  szukaj            text not null default '',                                   -- subject and client, lower case
  szukaj_adresy     text not null default '',                                   -- recipients, lower case
  constraint maile_wyslane_bez_sekretow check (funkcja not in ('klient', 'poczta') or (tresc is null and zalaczniki = '[]'::jsonb))
);
create or replace function public.maile_szukaj_trg() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.szukaj := lower(concat_ws(' ', new.temat, new.klient_nazwa, new.klient, new.nip));
  new.szukaj_adresy := lower(array_to_string(new.do_adresy || new.dw || new.udw, ' '));
  return new;
end $$;
revoke all on function public.maile_szukaj_trg() from public, anon, authenticated;
drop trigger if exists maile_szukaj on public.maile_wyslane;
create trigger maile_szukaj before insert or update of temat, klient, klient_nazwa, nip, do_adresy, dw, udw on public.maile_wyslane
  for each row execute function public.maile_szukaj_trg();

create index if not exists maile_wyslane_czas on public.maile_wyslane (czas desc, id desc);
create index if not exists maile_wyslane_dzial on public.maile_wyslane (dzial, czas desc);
create index if not exists maile_wyslane_nip on public.maile_wyslane (nip, czas desc) where nip is not null;
create index if not exists maile_wyslane_zgloszenia on public.maile_wyslane using gin (zgloszenia);
create index if not exists maile_wyslane_zalaczniki on public.maile_wyslane using gin (zalaczniki jsonb_path_ops);

create table if not exists public.maile_pliki (
  sciezka    text primary key check (sciezka ~ '^[0-9a-f]{64}/[0-9a-f]{8}$'),
  sha256     text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  rozmiar    bigint not null check (rozmiar >= 0),
  gotowy     boolean not null default false,          -- the object is in the bucket
  uzyto_at   timestamptz not null default now(),      -- last handed out for a mail
  usuwany_at timestamptz                              -- marked for deletion: never handed out again
);
create unique index if not exists maile_pliki_zywy on public.maile_pliki (sha256) where usuwany_at is null;

-- `mail` is an id of maile_wyslane or p<number> for a row of poczta_wyslane. Never an address, a subject or a text.
create table if not exists public.maile_dostep (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  kto       text not null check (char_length(kto) <= 254),
  akcja     text not null check (akcja in ('otwarcie', 'zalacznik', 'eml', 'usuniecie', 'retencja')),
  mail      text check (char_length(mail) <= 60),
  szczegoly text check (char_length(szczegoly) <= 300)
);
create index if not exists maile_dostep_at on public.maile_dostep (at desc);
create index if not exists maile_dostep_mail on public.maile_dostep (mail, at desc) where mail is not null;

alter table public.maile_wyslane enable row level security;
alter table public.maile_pliki   enable row level security;
alter table public.maile_dostep  enable row level security;
revoke all on public.maile_wyslane, public.maile_pliki, public.maile_dostep from anon, authenticated;
revoke all on sequence public.maile_dostep_id_seq from anon, authenticated;

-- ---------------------------------------------------------------- recording: the place of one attachment
create or replace function public.maile_plik(p_sha text, p_rozmiar bigint)
returns table (sciezka text, gotowy boolean)
language sql volatile security definer set search_path = '' as $$
  insert into public.maile_pliki as p (sciezka, sha256, rozmiar, uzyto_at)
  values (p_sha || '/' || left(replace(gen_random_uuid()::text, '-', ''), 8), p_sha, p_rozmiar, clock_timestamp())
  on conflict (sha256) where usuwany_at is null do update set uzyto_at = clock_timestamp()
  returning p.sciezka, p.gotowy
$$;

-- ---------------------------------------------------------------- cleaning: entries nobody uses (marked first)
create or replace function public.maile_pliki_zbedne(p_limit integer default 100)
returns setof text
language sql volatile security definer set search_path = '' as $$
  with do_usuniecia as materialized (
    select p.sciezka from public.maile_pliki p
    where (p.usuwany_at is not null or p.uzyto_at < now() - interval '1 hour')
      and not exists (select 1 from public.maile_wyslane m
                      where m.zalaczniki @> jsonb_build_array(jsonb_build_object('sciezka', p.sciezka)))
    order by p.uzyto_at
    limit least(greatest(coalesce(p_limit, 100), 1), 500)
    for update of p skip locked
  )
  update public.maile_pliki p set usuwany_at = coalesce(p.usuwany_at, now())
  from do_usuniecia d where p.sciezka = d.sciezka
  returning p.sciezka
$$;

-- Retention: after p_tresc months the text and the links to the files go (names and sizes stay), after p_zapis
-- months the row itself and the entries of the access log. One transaction; a second run finds nothing to do.
create or replace function public.maile_sprzataj(p_tresc integer, p_zapis integer)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare n_tresc integer; n_zapis integer; n_dostep integer;
begin
  if p_tresc is null or p_zapis is null or p_tresc < 1 or p_zapis > 120 or p_tresc > p_zapis then
    raise exception 'maile: okresy poza zakresem';
  end if;
  delete from public.maile_wyslane where czas < now() - make_interval(months => p_zapis);
  get diagnostics n_zapis = row_count;
  update public.maile_wyslane m set
    tresc = null,
    bez_tresci = coalesce(m.bez_tresci, 'retencja'),
    zalaczniki = coalesce((select jsonb_agg(x.v - 'sciezka' - 'sha256' order by x.n) from jsonb_array_elements(m.zalaczniki) with ordinality x(v, n)), '[]'::jsonb),
    tresc_usunieto_at = now()
  where m.czas < now() - make_interval(months => p_tresc) and m.tresc_usunieto_at is null;
  get diagnostics n_tresc = row_count;
  delete from public.maile_dostep where at < now() - make_interval(months => p_zapis);
  get diagnostics n_dostep = row_count;
  if n_tresc + n_zapis + n_dostep > 0 then
    insert into public.maile_dostep (kto, akcja, szczegoly)
    values ('system', 'retencja', format('treść: %s, zapisy: %s, wpisy dziennika: %s', n_tresc, n_zapis, n_dostep));
  end if;
  return jsonb_build_object('tresc', n_tresc, 'zapisy', n_zapis, 'dziennik', n_dostep);
end $$;

-- An administrator removes one mail: the row and the log entry together, or neither.
create or replace function public.maile_usun(p_id uuid, p_kto text)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare r record;
begin
  delete from public.maile_wyslane where id = p_id returning id, czas, rodzaj, jsonb_array_length(zalaczniki) as pliki into r;
  if not found then return false; end if;
  insert into public.maile_dostep (kto, akcja, mail, szczegoly)
  values (p_kto, 'usuniecie', r.id::text, format('%s z %s, załączniki: %s', r.rodzaj, to_char(r.czas at time zone 'Europe/Warsaw', 'YYYY-MM-DD HH24:MI'), r.pliki));
  return true;
end $$;

-- ---------------------------------------------------------------- the list: this registry + the metadata of Poczta
-- p_admin: every row; otherwise only the rows whose dzial is in p_dzialy (a null dzial never is).
-- p_bez_adresow: the dzial values whose recipients may not be searched (the caller sees them masked).
create or replace function public.maile_lista(
  p_admin boolean, p_dzialy text[], p_bez_adresow text[] default '{}', p_szukaj text[] default '{}',
  p_od timestamptz default null, p_do timestamptz default null, p_dzial text default null, p_wynik text default null,
  p_nip text default null, p_zgloszenie uuid default null, p_miesiecy integer default 36, p_limit integer default 50, p_offset integer default 0)
returns table (id text, czas timestamptz, zrodlo text, funkcja text, rodzaj text, dzial text, do_adresy text[], dw text[], udw text[],
  temat text, klient_nazwa text, nip text, kto text, wynik text, zalacznikow integer, ma_tresc boolean, bez_tresci text)
language sql stable security definer set search_path = '' as $$
  with wszystko as (
    select m.id::text as id, m.czas, 'rejestr'::text as zrodlo, m.funkcja, m.rodzaj, m.dzial, m.do_adresy, m.dw, m.udw, m.temat, m.klient_nazwa, m.nip,
      m.kto, m.wynik, jsonb_array_length(m.zalaczniki) as zalacznikow, m.tresc is not null as ma_tresc, m.bez_tresci, m.szukaj, m.szukaj_adresy, m.zgloszenia
    from public.maile_wyslane m
    union all
    select 'p' || p.id, p.at, 'poczta', 'poczta', 'poczta', 'poczta.' || p.skrzynka, p.odbiorcy_do, p.odbiorcy_dw, p.odbiorcy_udw, p.temat, null, null,
      p.kto, case p.wynik when 'wyslano' then 'ok' when 'blad' then 'blad' else 'niepewny' end, p.zalaczniki, false, 'poczta',
      lower(coalesce(p.temat, '')), lower(array_to_string(p.odbiorcy_do || p.odbiorcy_dw || p.odbiorcy_udw, ' ')), '{}'::uuid[]
    from public.poczta_wyslane p
  )
  select w.id, w.czas, w.zrodlo, w.funkcja, w.rodzaj, w.dzial, w.do_adresy, w.dw, w.udw, w.temat, w.klient_nazwa, w.nip, w.kto, w.wynik, w.zalacznikow, w.ma_tresc, w.bez_tresci
  from wszystko w
  where (p_admin is true or w.dzial = any (coalesce(p_dzialy, '{}')))
    and w.czas >= now() - make_interval(months => least(greatest(coalesce(p_miesiecy, 36), 1), 120))
    and (p_od is null or w.czas >= p_od) and (p_do is null or w.czas < p_do)
    and (p_dzial is null or (p_dzial = 'inne' and w.dzial is null) or w.dzial = p_dzial)
    and (p_wynik is null or w.wynik = p_wynik)
    and (p_nip is null or w.nip = p_nip)
    and (p_zgloszenie is null or p_zgloszenie = any (w.zgloszenia))
    and not exists (
      select 1 from unnest(coalesce(p_szukaj, '{}')) s(slowo)
      where not (strpos(w.szukaj, lower(s.slowo)) > 0
        or (strpos(w.szukaj_adresy, lower(s.slowo)) > 0 and (p_admin is true or not (w.dzial = any (coalesce(p_bez_adresow, '{}')))))))
  order by w.czas desc, w.id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200) offset least(greatest(coalesce(p_offset, 0), 0), 20000)
$$;

do $$
declare f text;
begin
  foreach f in array array['maile_plik(text, bigint)', 'maile_pliki_zbedne(integer)', 'maile_sprzataj(integer, integer)', 'maile_usun(uuid, text)',
    'maile_lista(boolean, text[], text[], text[], timestamptz, timestamptz, text, text, text, uuid, integer, integer, integer)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $$;

-- retention in months (the owner, 2026-12-01: 36 for the text, the files and the record): the office's own decision (RODO art. 5 ust. 1 lit. c, e), not a period set by a statute
insert into public.portal_ustawienia (key, value) values ('maile', '{"tresc_miesiecy": 36, "zapis_miesiecy": 36}'::jsonb) on conflict (key) do nothing;

commit;

-- schedule (UTC); the key comes from Vault through portal_cron_call (see portal_cron.sql). `maile` must be deployed before the first run (02:35).
select cron.unschedule(jobname) from cron.job where jobname = 'portal-maile-sprzataj';
select cron.schedule('portal-maile-sprzataj', '35 2 * * *', $$select public.portal_cron_call('maile', 'sprzataj')$$);
