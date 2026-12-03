-- Wzory klienta: a client firm's own templates for the komplet generator (umowa-zlecenie.html), keyed by NIP.
-- Several named contracts per contract type ("Kierowca", "Kucharz" — picked from the worker's position) and
-- attachments added to every komplet of the firm or ticked by hand ("Załącznik nr 2 – Klauzula RODO").
-- Text markup and checks: klient-wzory.js. Additive: umowa_szablony stays as it is (its rows are copied below as
-- each firm's default contract; the generator reads klient_wzory only from this version on).
--
-- Who: portal staff with the Kadry section read; writing needs the key kadry.komplet.szablony as well (the same
-- rule as umowa_szablony since portal_uprawnienia_rls.sql). No anonymous access.
-- Client uploads (later, client profile /klient/): clients are not auth users — the `klient` edge function will
-- insert with the service role zrodlo = 'klient', status = 'do_przygotowania', klient_konto_id and the DOCX in the
-- bucket; staff then insert the {{fields}} in the generator and save, which makes the row 'aktywny'.
--
-- Rollout: run this file (supabase db query --linked -f supabase/migrations/klient_wzory.sql), publish the pages,
-- then run the copy at the end once more (idempotent) for templates saved in umowa_szablony in between.

create table if not exists public.klient_wzory (
  id              uuid primary key default gen_random_uuid(),
  nip             text not null check (nip ~ '^[0-9]{10}$'),
  typ             text not null check (typ in ('zlecenie', 'praca')),
  rodzaj          text not null default 'umowa' check (rodzaj in ('umowa', 'zalacznik')),
  nazwa           text not null check (length(btrim(nazwa)) between 1 and 120),
  -- other names of the position the contract is picked for ("kierowca kat. B", "dostawca")
  slowa           text[] not null default '{}',
  tresc           text not null default '' check (length(tresc) <= 200000),
  -- umowa: used when the position matches no name; zalacznik: ticked in the komplet by default
  domyslny        boolean not null default false,
  zaznaczony      boolean not null default true,
  -- standard documents of the komplet this attachment replaces (keys of umowa-zlecenie.js DOC_ORDER)
  zastepuje       text[] not null default '{}' check (zastepuje <@ array['rodo', 'zwiazki', 'zakres']::text[]),
  -- the wage written in the template ('31,40', 'minimalna'): the generator warns when the submission says otherwise
  stawka          text check (stawka is null or length(stawka) <= 20),
  kolejnosc       integer not null default 0,
  zrodlo          text not null default 'biuro' check (zrodlo in ('biuro', 'klient')),
  status          text not null default 'aktywny' check (status in ('do_przygotowania', 'aktywny', 'archiwalny')),
  -- the original file in the private bucket klient-wzory: <nip>/<id>.docx
  plik_path       text check (plik_path is null or plik_path ~ '^[0-9]{10}/[0-9a-f-]{36}\.(docx|doc|pdf)$'),
  plik_nazwa      text check (plik_nazwa is null or length(plik_nazwa) <= 200),
  klient_konto_id uuid references public.klient_konta (id) on delete set null,
  uwagi           text check (uwagi is null or length(uwagi) <= 2000),
  created_at      timestamptz not null default now(),
  created_by      uuid default auth.uid(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid default auth.uid(),
  check (status <> 'aktywny' or length(btrim(tresc)) > 0),
  check (not domyslny or rodzaj = 'umowa')
);
comment on table public.klient_wzory is 'Wzory dokumentów firm-klientów (umowy wg stanowiska, załączniki) do generatora kompletu; treść w znacznikach klient-wzory.js.';
-- names are unique per firm, type and kind among the templates in use; one default contract per firm and type
create unique index if not exists klient_wzory_nazwa_uq on public.klient_wzory (nip, typ, rodzaj, lower(btrim(nazwa))) where status <> 'archiwalny';
create unique index if not exists klient_wzory_domyslny_uq on public.klient_wzory (nip, typ) where domyslny and status = 'aktywny';
create index if not exists klient_wzory_nip on public.klient_wzory (nip, typ, status);

-- who changed it and when: set by the database, not by the page
create or replace function public.klient_wzory_zmiana() returns trigger
language plpgsql set search_path to '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.created_by := coalesce(auth.uid(), new.created_by);
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    new.updated_at := now();
  end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  -- a client's upload (the klient function, service role: no auth.uid()) never comes into use by itself: a new or
  -- changed client template waits until staff save it in the generator
  if auth.uid() is null and new.zrodlo = 'klient' and new.status = 'aktywny'
     and (tg_op = 'INSERT' or old.status <> 'aktywny' or new.tresc is distinct from old.tresc) then
    new.status := 'do_przygotowania';
  end if;
  return new;
end $$;
drop trigger if exists klient_wzory_zmiana on public.klient_wzory;
create trigger klient_wzory_zmiana before insert or update on public.klient_wzory
  for each row execute function public.klient_wzory_zmiana();

alter table public.klient_wzory enable row level security;
drop policy if exists kw_select_portal on public.klient_wzory;
create policy kw_select_portal on public.klient_wzory for select to authenticated
  using (public.has_portal_section('kadry'));
drop policy if exists kw_insert_portal on public.klient_wzory;
create policy kw_insert_portal on public.klient_wzory for insert to authenticated
  with check (public.has_portal_section('kadry') and public.portal_moze('kadry.komplet.szablony'));
drop policy if exists kw_update_portal on public.klient_wzory;
create policy kw_update_portal on public.klient_wzory for update to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.komplet.szablony'))
  with check (public.has_portal_section('kadry') and public.portal_moze('kadry.komplet.szablony'));
drop policy if exists kw_delete_portal on public.klient_wzory;
create policy kw_delete_portal on public.klient_wzory for delete to authenticated
  using (public.has_portal_section('kadry') and public.portal_moze('kadry.komplet.szablony'));
-- the project's default privileges give every new table ALL (TRUNCATE, REFERENCES, TRIGGER too, which RLS does not
-- govern) to anon and authenticated: only what the policies above allow is granted (as noc_bezpieczenstwo.sql)
revoke all on public.klient_wzory from anon, authenticated;
grant select, insert, update, delete on public.klient_wzory to authenticated;

-- the client's original files (DOCX), private
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('klient-wzory', 'klient-wzory', false, 10485760, array[
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists kw_obj_select on storage.objects;
create policy kw_obj_select on storage.objects for select to authenticated
  using (bucket_id = 'klient-wzory' and public.has_portal_section('kadry'));
drop policy if exists kw_obj_insert on storage.objects;
create policy kw_obj_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'klient-wzory' and public.has_portal_section('kadry') and public.portal_moze('kadry.komplet.szablony'));
drop policy if exists kw_obj_update on storage.objects;
create policy kw_obj_update on storage.objects for update to authenticated
  using (bucket_id = 'klient-wzory' and public.has_portal_section('kadry') and public.portal_moze('kadry.komplet.szablony'))
  with check (bucket_id = 'klient-wzory' and public.has_portal_section('kadry') and public.portal_moze('kadry.komplet.szablony'));
drop policy if exists kw_obj_delete on storage.objects;
create policy kw_obj_delete on storage.objects for delete to authenticated
  using (bucket_id = 'klient-wzory' and public.has_portal_section('kadry') and public.portal_moze('kadry.komplet.szablony'));

-- every (nip, typ) template of umowa_szablony becomes the firm's default contract "Wzór firmy" (once)
insert into public.klient_wzory (nip, typ, rodzaj, nazwa, tresc, domyslny, created_at, created_by, updated_at, updated_by)
select u.nip, u.typ, 'umowa', 'Wzór firmy', u.tresc, true, u.updated_at, u.updated_by, u.updated_at, u.updated_by
from public.umowa_szablony u
where u.nip ~ '^[0-9]{10}$' and length(btrim(u.tresc)) > 0
  -- skipped once the firm has a default contract or this copy in any state (archived = removed on purpose)
  and not exists (select 1 from public.klient_wzory k where k.nip = u.nip and k.typ = u.typ and k.rodzaj = 'umowa'
                  and ((k.domyslny and k.status = 'aktywny') or lower(btrim(k.nazwa)) = 'wzór firmy'));
