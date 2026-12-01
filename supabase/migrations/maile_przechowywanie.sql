-- Wysłane e-maile — retention 84/84/36 months, the hold "nie usuwać — spór", the bucket in the Storage backup.
-- After maile_wyslane.sql and kopie.sql. Additive; may be run again — and MUST be run again after either of them
-- (they bring back their older versions of the functions below).
--
--   retention         text and record 84 months, the copies of attachments 36 (names and sizes stay with the record),
--                     the send log of Poczta (poczta_wyslane) as long as the record; the mailbox is never touched.
--                     The office's own decision (RODO art. 5 ust. 1 lit. e), not periods set by a statute.
--   maile_wstrzymane  one row = one mail that may not be deleted now. Set and lifted by administrators only (function
--                     `maile`). The reason is kept only here and goes when the hold is lifted; maile_dostep says who
--                     set and lifted it, and when — never why.
--
-- A HOLD CANNOT LOSE A RACE. Setting, lifting, cleaning and deleting take the same transaction lock first and look at
-- the holds afterwards, in a new statement — so only under READ COMMITTED, anything else is refused (an older
-- snapshot would not see a hold set meanwhile). The triggers do the same for any other way of deleting (an older
-- function, SQL by hand, TRUNCATE): the whole statement is refused with PT409 (HTTP 409).
--
-- BACKUP of `maile-wyslane`: a copy leaves `kopie` only when the source is gone AND for 30 days nothing has used the
-- path (no mail, no live entry of maile_pliki). The days run from kopie_pliki.bez_odwolan_at, never from
-- zrodlo_usuniete_at; a file lost by accident keeps its copy as long as a mail uses it. A path nothing uses can never
-- come into use again, so what kopie_maile_do_usuniecia() returns may be removed afterwards without a lock.
--
-- Service role only: RLS on, no policies; it may read the holds, and changes them only through the functions here
-- (the grant is written out, not left to the project's default privileges). No new sequences (the key of maile_wstrzymane is the mail's id).

begin;

alter table public.maile_wyslane add column if not exists zalaczniki_usunieto_at timestamptz;

alter table public.maile_dostep drop constraint if exists maile_dostep_akcja_check;
alter table public.maile_dostep add constraint maile_dostep_akcja_check
  check (akcja in ('otwarcie', 'zalacznik', 'eml', 'usuniecie', 'retencja', 'wstrzymanie', 'zwolnienie'));

-- `mail` as in maile_dostep: an id of maile_wyslane or p<number> for a row of poczta_wyslane
create table if not exists public.maile_wstrzymane (
  mail  text primary key check (mail ~ '^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|p[1-9][0-9]{0,15})$'),
  powod text not null check (char_length(powod) <= 300 and char_length(btrim(powod)) >= 3),
  kto   text not null check (char_length(kto) <= 254),
  at    timestamptz not null default now()
);
alter table public.maile_wstrzymane enable row level security;
revoke all on public.maile_wstrzymane from anon, authenticated, service_role;
grant select on public.maile_wstrzymane to service_role;

-- ---------------------------------------------------------------- the hold
create or replace function public.maile_blokada() returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if current_setting('transaction_isolation') <> 'read committed' then raise exception 'maile: tylko READ COMMITTED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('maile_przechowywanie', 0));
end $$;

-- Arguments: what stands before the id, and the column with the id.
create or replace function public.maile_wstrzymane_trg() returns trigger
language plpgsql volatile security definer set search_path = '' as $$
begin
  if tg_op = 'TRUNCATE' then
    perform public.maile_blokada();
    if exists (select 1 from public.maile_wstrzymane) then
      raise exception using errcode = 'PT409', message = 'maile: są wiadomości wstrzymane (nie usuwać)';
    end if;
    return null;
  end if;
  -- a change that loses neither text nor a copy of a file (the recording adds the copies later) is fine
  if tg_op = 'UPDATE' then
    if new.id = old.id and new.tresc is not distinct from old.tresc and not exists (
      select 1 from jsonb_array_elements(old.zalaczniki) z
      where z ->> 'sciezka' is not null and not new.zalaczniki @> jsonb_build_array(jsonb_build_object('sciezka', z -> 'sciezka'))) then
      return new;
    end if;
  end if;
  perform public.maile_blokada();
  if exists (select 1 from public.maile_wstrzymane w where w.mail = tg_argv[0] || (to_jsonb(old) ->> tg_argv[1])) then
    raise exception using errcode = 'PT409', message = 'maile: wiadomość jest wstrzymana (nie usuwać)';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists maile_wstrzymane on public.maile_wyslane;
create trigger maile_wstrzymane before delete or update of id, tresc, zalaczniki on public.maile_wyslane
  for each row execute function public.maile_wstrzymane_trg('', 'id');
drop trigger if exists maile_wstrzymane on public.poczta_wyslane;
create trigger maile_wstrzymane before delete on public.poczta_wyslane
  for each row execute function public.maile_wstrzymane_trg('p', 'id');
drop trigger if exists maile_wstrzymane on public.maile_dostep;
create trigger maile_wstrzymane before delete on public.maile_dostep
  for each row execute function public.maile_wstrzymane_trg('', 'mail');
do $$
declare t text;
begin
  foreach t in array array['maile_wyslane', 'poczta_wyslane', 'maile_dostep'] loop
    execute format('drop trigger if exists maile_wstrzymane_truncate on public.%I', t);
    execute format('create trigger maile_wstrzymane_truncate before truncate on public.%I for each statement execute function public.maile_wstrzymane_trg()', t);
  end loop;
end $$;

-- 'ok'; 'jest' = held already (its reason stays as it was); 'brak' = no such mail (any more)
create or replace function public.maile_wstrzymaj(p_mail text, p_powod text, p_kto text)
returns text
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.maile_blokada();
  if not exists (select 1 from public.maile_wyslane m where m.id::text = p_mail)
    and not exists (select 1 from public.poczta_wyslane p where 'p' || p.id = p_mail) then return 'brak'; end if;
  insert into public.maile_wstrzymane (mail, powod, kto) values (p_mail, p_powod, p_kto) on conflict (mail) do nothing;
  if not found then return 'jest'; end if;
  insert into public.maile_dostep (kto, akcja, mail) values (p_kto, 'wstrzymanie', p_mail);
  return 'ok';
end $$;

-- The reason goes with the hold; the mail is back under the retention from the next cleaning.
create or replace function public.maile_zwolnij(p_mail text, p_kto text)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.maile_blokada();
  delete from public.maile_wstrzymane where mail = p_mail;
  if not found then return false; end if;
  insert into public.maile_dostep (kto, akcja, mail) values (p_kto, 'zwolnienie', p_mail);
  return true;
end $$;

-- ---------------------------------------------------------------- retention and deleting
-- The old version knew nothing of holds and removed the files together with the text. It is dropped, not kept: until
-- the new `maile` is deployed, the old one gets 404 from the nightly call and deletes no record.
drop function if exists public.maile_sprzataj(integer, integer);

-- One transaction; held mails are passed over, with their log entries; a second run finds nothing to do.
create or replace function public.maile_sprzataj(p_tresc integer, p_zapis integer, p_zalaczniki integer)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare n_tresc integer; n_zalaczniki integer; n_zapis integer; n_poczta integer; n_dostep integer;
begin
  if p_tresc is null or p_zapis is null or p_zalaczniki is null or p_tresc < 1 or p_zalaczniki < 1
    or p_zapis > 120 or p_tresc > p_zapis or p_zalaczniki > p_zapis then
    raise exception 'maile: okresy poza zakresem';
  end if;
  perform public.maile_blokada();
  delete from public.maile_wyslane m where m.czas < now() - make_interval(months => p_zapis)
    and not exists (select 1 from public.maile_wstrzymane w where w.mail = m.id::text);
  get diagnostics n_zapis = row_count;
  delete from public.poczta_wyslane p where p.at < now() - make_interval(months => p_zapis)
    and not exists (select 1 from public.maile_wstrzymane w where w.mail = 'p' || p.id);
  get diagnostics n_poczta = row_count;
  update public.maile_wyslane m set tresc = null, bez_tresci = coalesce(m.bez_tresci, 'retencja'), tresc_usunieto_at = now()
  where m.czas < now() - make_interval(months => p_tresc) and m.tresc_usunieto_at is null
    and not exists (select 1 from public.maile_wstrzymane w where w.mail = m.id::text);
  get diagnostics n_tresc = row_count;
  update public.maile_wyslane m set
    zalaczniki = (select jsonb_agg(x.v - 'sciezka' - 'sha256' order by x.n) from jsonb_array_elements(m.zalaczniki) with ordinality x(v, n)),
    zalaczniki_usunieto_at = now()
  where m.czas < now() - make_interval(months => p_zalaczniki) and m.zalaczniki_usunieto_at is null and m.zalaczniki <> '[]'::jsonb
    and not exists (select 1 from public.maile_wstrzymane w where w.mail = m.id::text);
  get diagnostics n_zalaczniki = row_count;
  delete from public.maile_dostep d where d.at < now() - make_interval(months => p_zapis)
    and not exists (select 1 from public.maile_wstrzymane w where w.mail = d.mail);
  get diagnostics n_dostep = row_count;
  if n_tresc + n_zalaczniki + n_zapis + n_poczta + n_dostep > 0 then
    insert into public.maile_dostep (kto, akcja, szczegoly)
    values ('system', 'retencja', format('treść: %s, załączniki: %s, zapisy: %s, dziennik Poczty: %s, wpisy dziennika: %s', n_tresc, n_zalaczniki, n_zapis, n_poczta, n_dostep));
  end if;
  return jsonb_build_object('tresc', n_tresc, 'zalaczniki', n_zalaczniki, 'zapisy', n_zapis, 'poczta', n_poczta, 'dziennik', n_dostep);
end $$;

-- An administrator removes one mail: the row and the log entry together, or neither. A held one: PT409 (the trigger).
create or replace function public.maile_usun(p_id uuid, p_kto text)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare r record;
begin
  perform public.maile_blokada();
  delete from public.maile_wyslane where id = p_id returning id, czas, rodzaj, jsonb_array_length(zalaczniki) as pliki into r;
  if not found then return false; end if;
  insert into public.maile_dostep (kto, akcja, mail, szczegoly)
  values (p_kto, 'usuniecie', r.id::text, format('%s z %s, załączniki: %s', r.rodzaj, to_char(r.czas at time zone 'Europe/Warsaw', 'YYYY-MM-DD HH24:MI'), r.pliki));
  return true;
end $$;

-- ---------------------------------------------------------------- the list, with the held mails
-- As in maile_wyslane.sql, and: past the period a held mail stays for administrators only (anybody else would learn
-- of the hold from it); p_wstrzymane = only the held ones, again only for an administrator. The old version goes
-- first: with two of them a call that leaves out p_wstrzymane would fit both. (The old `maile` fits this one.)
drop function if exists public.maile_lista(boolean, text[], text[], text[], timestamptz, timestamptz, text, text, text, uuid, integer, integer, integer);
create or replace function public.maile_lista(
  p_admin boolean, p_dzialy text[], p_bez_adresow text[] default '{}', p_szukaj text[] default '{}',
  p_od timestamptz default null, p_do timestamptz default null, p_dzial text default null, p_wynik text default null,
  p_nip text default null, p_zgloszenie uuid default null, p_miesiecy integer default 84, p_limit integer default 50, p_offset integer default 0,
  p_wstrzymane boolean default false)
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
    and (w.czas >= now() - make_interval(months => least(greatest(coalesce(p_miesiecy, 84), 1), 120))
      or (p_admin is true and exists (select 1 from public.maile_wstrzymane h where h.mail = w.id)))
    and (p_wstrzymane is not true or (p_admin is true and exists (select 1 from public.maile_wstrzymane h where h.mail = w.id)))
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

-- ---------------------------------------------------------------- the Storage backup of `maile-wyslane`
alter table public.kopie_pliki add column if not exists bez_odwolan_at timestamptz;  -- only `maile-wyslane`: since when nothing has used the path

-- As in kopie.sql, but a file marked for deletion is not a source any more: it is not copied
-- (an existing copy counts as one whose source is gone).
create or replace function public.kopie_lista_zrodel(p_buckets text[], p_po_bucket text default '', p_po_sciezka text default '', p_limit integer default 1000)
returns table (bucket text, sciezka text, updated_at timestamptz, rozmiar bigint, etag text)
language sql stable security definer set search_path = '' as $$
  select o.bucket_id::text, o.name::text, coalesce(o.updated_at, o.created_at),
         nullif(o.metadata->>'size', '')::bigint, nullif(trim(both '"' from o.metadata->>'eTag'), '')
  from storage.objects o
  where o.bucket_id = any(p_buckets) and o.bucket_id <> 'kopie'
    and o.metadata is not null and o.name not like '%.emptyFolderPlaceholder'
    and (o.bucket_id <> 'maile-wyslane' or not exists (select 1 from public.maile_pliki p where p.sciezka = o.name and p.usuwany_at is not null))
    and (o.bucket_id collate "C", o.name collate "C") > (coalesce(p_po_bucket, '') collate "C", coalesce(p_po_sciezka, '') collate "C")
  order by o.bucket_id collate "C", o.name collate "C"
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000)
$$;

-- Notes since when each path has not been used (and forgets it when it is used), then returns the copies to remove.
create or replace function public.kopie_maile_do_usuniecia(p_dni integer, p_limit integer default 300)
returns table (id bigint, kopia_sciezka text)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if p_dni is null or p_dni < 7 or p_dni > 365 then raise exception 'kopie: okres poza zakresem'; end if;
  update public.kopie_pliki k set bez_odwolan_at = case when s.uzywany then null else now() end
  from (
    select x.id, exists (select 1 from public.maile_wyslane m where m.zalaczniki @> jsonb_build_array(jsonb_build_object('sciezka', x.sciezka)))
      or exists (select 1 from public.maile_pliki p where p.sciezka = x.sciezka and p.usuwany_at is null) as uzywany
    from public.kopie_pliki x where x.bucket = 'maile-wyslane' and x.wyczyszczono_at is null
  ) s
  where k.id = s.id and s.uzywany = (k.bez_odwolan_at is not null);
  return query
    select k.id, k.kopia_sciezka from public.kopie_pliki k
    where k.bucket = 'maile-wyslane' and k.wyczyszczono_at is null
      and (k.zrodlo_usuniete_at is not null or k.zastapiona_at is not null)
      and k.bez_odwolan_at <= now() - make_interval(days => p_dni)
    order by k.id limit least(greatest(coalesce(p_limit, 300), 1), 1000);
end $$;

-- May this file be restored? Only when a mail uses exactly this path and its entry is live. Saying yes touches the
-- entry, like recording a mail does: the cleaning leaves the path alone for an hour, so the file cannot be orphaned.
create or replace function public.kopie_maile_przywroc(p_sciezka text)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.maile_pliki p set uzyto_at = clock_timestamp()
  where p.sciezka = p_sciezka and p.usuwany_at is null
    and exists (select 1 from public.maile_wyslane m where m.zalaczniki @> jsonb_build_array(jsonb_build_object('sciezka', p_sciezka)));
  return found;
end $$;

do $$
declare f text;
begin
  execute 'revoke all on function public.maile_wstrzymane_trg() from public, anon, authenticated';
  foreach f in array array['maile_blokada()', 'maile_wstrzymaj(text, text, text)', 'maile_zwolnij(text, text)',
    'maile_sprzataj(integer, integer, integer)', 'maile_usun(uuid, text)',
    'maile_lista(boolean, text[], text[], text[], timestamptz, timestamptz, text, text, text, uuid, integer, integer, integer, boolean)',
    'kopie_lista_zrodel(text[], text, text, integer)', 'kopie_maile_do_usuniecia(integer, integer)', 'kopie_maile_przywroc(text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $$;

-- only the setting of 2026-12-01, untouched; anything else was somebody's decision. (Any other value without
-- zalaczniki_miesiecy counts as wrong in the new `maile`: nothing is deleted and the page says so.)
update public.portal_ustawienia set value = '{"tresc_miesiecy": 84, "zapis_miesiecy": 84, "zalaczniki_miesiecy": 36}'::jsonb, updated_at = now()
where key = 'maile' and value = '{"tresc_miesiecy": 36, "zapis_miesiecy": 36}'::jsonb;

commit;
