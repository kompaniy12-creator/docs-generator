-- Akta osobowe — scans sent through an upload link by a person without a portal account, taken in by the scheduler.
--   akta_skany_linki   upload links (only the SHA-256 of the token is kept), created and revoked by an administrator
--   akta_skany         every file that arrived: quarantine -> reading -> filed automatically / waiting for HR / rejected
--   akta_skany_log     append-only trail of every decision (who: 'auto', an e-mail, or 'link')
--   akta_wymagania     which documents a file should hold, by kind of contract and citizenship (legal basis: portal_wiedza)
--   akta_braki_stan    the gaps already reported per firm, so the daily digest only speaks about new ones
-- Files wait in the private bucket akta-skany (no policies: only the `skany` function reaches it); a filed scan is
-- moved to akta-osobowe and gets its row in akta_dokumenty exactly like a scan added on the Akta page.
-- Additive and re-runnable.

create table if not exists public.akta_skany_linki (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  created_by   text not null,
  nazwa        text not null check (char_length(nazwa) between 2 and 120),   -- the person who scans
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  revoked_by   text,
  last_used_at timestamptz,
  n_plikow     int not null default 0,
  n_bajtow     bigint not null default 0
);
alter table public.akta_skany_linki enable row level security;
revoke all on public.akta_skany_linki from anon, authenticated;

create table if not exists public.akta_skany (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  link_id       uuid references public.akta_skany_linki (id),
  link_nazwa    text,
  partia        uuid,                                  -- one visit of the upload page
  firma_hint    text check (firma_hint is null or char_length(firma_hint) <= 200),
  notatka       text check (notatka is null or char_length(notatka) <= 500),
  nazwa         text not null check (char_length(nazwa) between 1 and 200),
  rozmiar       int not null check (rozmiar > 0),
  mime          text not null,
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),   -- as counted by the browser
  sha256_plik   text check (sha256_plik is null or sha256_plik ~ '^[0-9a-f]{64}$'), -- as counted from the stored file
  path          text not null unique check (path ~ '^[0-9a-f-]{36}/[A-Za-z0-9_.-]+$' and path !~ '\.\.' and path like id::text || '/%'),
  status        text not null default 'wysylanie' check (status in ('wysylanie', 'nowy', 'analiza', 'do_przypisania', 'do_podzialu',
                  'nieczytelne', 'do_konwersji', 'blad', 'przyjety', 'odrzucony', 'duplikat', 'podzielony')),
  proby         int not null default 0,
  analiza_at    timestamptz,
  odczyt        jsonb,                                 -- what the model read
  propozycja    jsonb,                                 -- firm, worker, kind, part, candidates, why it was not filed at once
  zuzycie       jsonb,                                 -- tokens of the reading
  akta_id       uuid,                                  -- akta_dokumenty.id once filed
  decyzja       text check (decyzja is null or decyzja in ('auto', 'osoba')),
  decyzja_przez text,
  decyzja_at    timestamptz,
  powod         text check (powod is null or char_length(powod) <= 500),   -- reason of a rejection
  plik_usuniety_at timestamptz,                        -- the quarantine file was removed after the retention period
  rodzic        uuid references public.akta_skany (id) -- a part cut out of this scan
);
create index if not exists akta_skany_status on public.akta_skany (status, created_at);
create index if not exists akta_skany_sha on public.akta_skany (sha256);
create index if not exists akta_skany_sha_plik on public.akta_skany (sha256_plik);
create index if not exists akta_skany_link on public.akta_skany (link_id, created_at desc);
alter table public.akta_skany enable row level security;
revoke all on public.akta_skany from anon;
revoke insert, update, delete on public.akta_skany from authenticated;
drop policy if exists akta_skany_select on public.akta_skany;
create policy akta_skany_select on public.akta_skany for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.akta.skany'));

create table if not exists public.akta_skany_log (
  id       bigint generated always as identity primary key,
  at       timestamptz not null default now(),
  skan_id  uuid,
  link_id  uuid,
  akcja    text not null,
  kto      text not null,
  info     jsonb
);
create index if not exists akta_skany_log_skan on public.akta_skany_log (skan_id, id);
alter table public.akta_skany_log enable row level security;
revoke all on public.akta_skany_log from anon;
revoke insert, update, delete on public.akta_skany_log from authenticated;
drop policy if exists akta_skany_log_select on public.akta_skany_log;
create policy akta_skany_log_select on public.akta_skany_log for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.akta.skany'));
-- the trail is append-only for everybody, the service role included
create or replace function public.akta_skany_log_stale() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'akta_skany_log: wpisów nie można zmieniać ani usuwać'; end $$;
drop trigger if exists akta_skany_log_stale on public.akta_skany_log;
create trigger akta_skany_log_stale before update or delete on public.akta_skany_log for each row execute function public.akta_skany_log_stale();

create table if not exists public.akta_wymagania (
  kod          text primary key,
  nazwa        text not null,
  czesc        text check (czesc in ('A', 'B', 'C', 'D', 'E', 'Z')),
  umowa        text[] not null,                        -- 'praca', 'zlecenie'
  cudzoziemiec boolean not null default false,          -- only for a person the rules for foreigners apply to
  po_ustaniu   boolean not null default false,          -- only once the employment has ended
  poziom       text not null check (poziom in ('wymagany', 'zalecany', 'warunkowy')),
  typy         text[] not null,                        -- kinds of documents (akta/odczyt.ts TYPY) that satisfy it
  waznosc      boolean not null default false,          -- the document has a validity date that is watched
  termin_pole  text,                                   -- the Rejestr field with that date (zatrudnienie_zgloszenia.payload)
  wiedza_id    text,                                   -- portal_wiedza.id with the legal basis
  uwaga        text,
  kolejnosc    int not null default 100
);
alter table public.akta_wymagania enable row level security;
revoke all on public.akta_wymagania from anon;
revoke insert, update, delete on public.akta_wymagania from authenticated;
drop policy if exists akta_wymagania_select on public.akta_wymagania;
create policy akta_wymagania_select on public.akta_wymagania for select to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.akta'));

create table if not exists public.akta_braki_stan (
  nip        text primary key,
  braki      jsonb not null default '[]'::jsonb,       -- keys "<worker id>:<kod>:<stan>" already put into a task
  updated_at timestamptz not null default now()
);
alter table public.akta_braki_stan enable row level security;
revoke all on public.akta_braki_stan from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('akta-skany', 'akta-skany', false, 25165824,
  array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/tiff'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- limits and switches (an administrator changes them on the Akta page); a missing key falls back to these values
insert into public.portal_ustawienia (key, value)
values ('akta_skany', '{"odbior":"on","auto":"on","zadania":"off","ai_dzien":300,"na_przebieg":5,"link_dzien":400,"wszystkie_dzien":1500,"retencja_dni":30}'::jsonb)
on conflict (key) do nothing;

select cron.unschedule(jobname) from cron.job where jobname in ('portal-skany', 'portal-skany-dzien');
-- every 5 minutes: read and file what arrived (bounded per run); 05:50 UTC: gaps digest, retention, stalled uploads
select cron.schedule('portal-skany',       '*/5 * * * *', $$select public.portal_cron_call('skany', 'przetworz')$$);
select cron.schedule('portal-skany-dzien', '50 5 * * *',  $$select public.portal_cron_call('skany', 'dzien')$$);

-- one file arrived through a link: the counters move in one statement (two uploads run side by side)
create or replace function public.akta_skany_link_uzyty(p_id uuid, p_bajty bigint) returns void
language sql security definer set search_path = '' as $$
  update public.akta_skany_linki set last_used_at = now(), n_plikow = n_plikow + 1, n_bajtow = n_bajtow + greatest(p_bajty, 0) where id = p_id
$$;
revoke all on function public.akta_skany_link_uzyty(uuid, bigint) from public, anon, authenticated;
grant execute on function public.akta_skany_link_uzyty(uuid, bigint) to service_role;

-- authenticated needs no table-level extras on the scan tables (TRUNCATE would bypass RLS and the append-only log)
revoke truncate, trigger, references on public.akta_skany, public.akta_skany_log, public.akta_wymagania from authenticated;
