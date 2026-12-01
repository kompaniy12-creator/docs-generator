-- Baza klientów: one firm entered twice — once without a NIP (id "nazwa:…", kept by the office, with its
-- Telegram group) and once with its NIP (added automatically from the register). klienci_polacz() makes
-- one client of the two, under the NIP: what the office wrote stays, the register only fills in what is
-- empty, every row that pointed to the first entry points to the second. Both entries are kept whole in
-- klienci_polaczenia first, so a joining can be undone. All or nothing (one transaction).
-- klienci_email_uzupelnij(): the firm's e-mail, only when the client has none.
-- Both for the service role only. Purely additive.

create table if not exists public.klienci_polaczenia (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  kto         text not null,
  z_id        text not null,                        -- the entry that was joined in (no longer exists)
  do_id       text not null,                        -- the client that stayed (its NIP)
  przed       jsonb not null,                       -- both entries as they were, with their Telegram check
  przeniesiono jsonb not null default '{}'::jsonb   -- table -> ids of the rows that were moved
);
alter table public.klienci_polaczenia enable row level security;
revoke all on public.klienci_polaczenia from public, anon, authenticated;

create or replace function public.klienci_polacz(p_z text, p_do text, p_kto text, p_nazwa text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_z public.portal_klienci; v_do public.portal_klienci;
  b_z public.klienci_baza;   b_do public.klienci_baza;
  v_dane jsonb; v_prz jsonb := '{}'::jsonb; v_ids jsonb; v_log uuid; t text;
begin
  if coalesce(p_kto, '') = '' then raise exception 'brak osoby'; end if;
  if coalesce(p_z, '') not like 'nazwa:_%' or coalesce(p_do, '') !~ '^[0-9]{10}$' then raise exception 'nieprawidłowy identyfikator'; end if;
  select * into v_z  from public.portal_klienci where id = p_z  for update; if not found then raise exception 'nie ma wpisu bez NIP'; end if;
  select * into v_do from public.portal_klienci where id = p_do for update; if not found then raise exception 'nie ma klienta z tym NIP'; end if;
  select * into b_z  from public.klienci_baza where id = p_z  for update; if not found then raise exception 'nie ma wpisu bez NIP'; end if;
  select * into b_do from public.klienci_baza where id = p_do for update; if not found then raise exception 'nie ma klienta z tym NIP'; end if;
  if coalesce(v_z.nip, '') <> '' or b_z.status is distinct from b_do.status or b_z.wewnetrzny is distinct from b_do.wewnetrzny then raise exception 'wpisy nie nadają się do połączenia'; end if;

  insert into public.klienci_polaczenia (kto, z_id, do_id, przed) values (p_kto, p_z, p_do, jsonb_build_object(
    'z', to_jsonb(v_z), 'do', to_jsonb(v_do), 'z_baza', to_jsonb(b_z), 'do_baza', to_jsonb(b_do),
    'z_telegram', (select to_jsonb(x) from public.klienci_telegram x where klient = p_z),
    'do_telegram', (select to_jsonb(x) from public.klienci_telegram x where klient = p_do))) returning id into v_log;

  -- the office's non-empty fields over the register's; the NIP is the one that stays
  v_dane := v_do.dane || coalesce((select jsonb_object_agg(key, value) from jsonb_each(v_z.dane) where key <> 'nip' and value not in ('""'::jsonb, 'null'::jsonb)), '{}'::jsonb)
            || jsonb_build_object('nip', p_do);
  if coalesce(btrim(p_nazwa), '') <> '' then v_dane := v_dane || jsonb_build_object('nazwa', btrim(p_nazwa)); end if;

  -- the group check of the entry that has the group
  if exists (select 1 from public.klienci_telegram where klient = p_z) then delete from public.klienci_telegram where klient = p_do; end if;
  update public.klienci_telegram set klient = p_do where klient = p_z;
  foreach t in array array['klienci_rejestr', 'klienci_umowy', 'klienci_umowy_usuniete', 'klienci_status_historia', 'klienci_zmiany', 'klienci_telegram_historia',
                           'klient_zaproszenia_tg', 'klient_subskrypcje', 'klient_zgody', 'umowy_dokumenty', 'telegram_grupy', 'rozsylka_odbiorcy'] loop
    execute format('with m as (update public.%I set klient = $1 where klient = $2 returning id) select jsonb_agg(id) from m', t) into v_ids using p_do, p_z;
    if v_ids is not null then v_prz := v_prz || jsonb_build_object(t, v_ids); end if;
  end loop;
  -- one row per client: when both have one, the unique key stops the whole joining
  foreach t in array array['klient_komunikacja', 'umowy_migracja'] loop
    execute format('with m as (update public.%I set klient = $1 where klient = $2 returning 1) select jsonb_agg(true) from m', t) into v_ids using p_do, p_z;
    if v_ids is not null then v_prz := v_prz || jsonb_build_object(t, v_ids); end if;
  end loop;
  with m as (update public.poczta_wiadomosci set klient_id = p_do, klient_nip = p_do, klient_nazwa = v_dane ->> 'nazwa' where klient_id = p_z returning id)
    select jsonb_agg(id) into v_ids from m;
  if v_ids is not null then v_prz := v_prz || jsonb_build_object('poczta_wiadomosci', v_ids); end if;

  delete from public.klienci_baza where id = p_z;
  delete from public.portal_klienci where id = p_z;
  update public.portal_klienci set dane = v_dane, synced_at = now() where id = p_do;
  update public.klienci_baza set nazwa = v_dane ->> 'nazwa', forma = nullif(v_dane ->> 'forma', ''), opodatkowanie = nullif(v_dane ->> 'opodatkowanie', ''),
         adres = nullif(v_dane ->> 'adres', ''), miasto = nullif(v_dane ->> 'miasto', ''), opiekun = nullif(v_dane ->> 'opiekun', ''), kadrowy = nullif(v_dane ->> 'kadrowy', ''),
         obsluga_od = coalesce(b_z.obsluga_od, obsluga_od), koniec_od = coalesce(b_z.koniec_od, koniec_od), rachunek_zus = coalesce(rachunek_zus, b_z.rachunek_zus),
         created_at = least(created_at, b_z.created_at)
   where id = p_do;
  -- looked after by somebody: no longer "do ustalenia"
  if coalesce(v_dane ->> 'opiekun', '') <> '' then
    update public.klienci_ze_skanow set uzupelniono_at = now(), uzupelnil = p_kto where nip = p_do and uzupelniono_at is null;
  end if;
  insert into public.klienci_zmiany (klient, kto, akcja, poprzedni, zmiany)
  values (p_do, p_kto, 'zmiana_id', p_z, jsonb_build_array(jsonb_build_object('pole', 'Połączono dwa wpisy tej samej firmy', 'bylo', v_z.dane ->> 'nazwa', 'jest', v_dane ->> 'nazwa')));
  update public.klienci_polaczenia set przeniesiono = v_prz where id = v_log;
  return jsonb_build_object('id', v_log, 'klient', p_do, 'przeniesiono', v_prz);
end $$;
revoke all on function public.klienci_polacz(text, text, text, text) from public, anon, authenticated;
grant execute on function public.klienci_polacz(text, text, text, text) to service_role;

create or replace function public.klienci_email_uzupelnij(p_nip text, p_email text, p_kto text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_kto, '') = '' or coalesce(p_nip, '') !~ '^[0-9]{10}$' then return false; end if;
  if coalesce(p_email, '') !~ '^[^@[:space:],;<>]+@[^@[:space:],;<>]+[.][^@[:space:],;<>]+$' or length(p_email) > 254 then return false; end if;
  -- the condition and the write are one statement: an address already there is never replaced
  update public.portal_klienci set dane = dane || jsonb_build_object('email', p_email), synced_at = now()
   where id = p_nip and btrim(coalesce(dane ->> 'email', '')) = '';
  if not found then return false; end if;
  insert into public.klienci_zmiany (klient, kto, akcja, zmiany)
  values (p_nip, p_kto, 'edycja', jsonb_build_array(jsonb_build_object('pole', 'E-mail (ze zgłoszenia pracownika, po wysyłce dokumentów)', 'bylo', '—', 'jest', p_email)));
  return true;
end $$;
revoke all on function public.klienci_email_uzupelnij(text, text, text) from public, anon, authenticated;
grant execute on function public.klienci_email_uzupelnij(text, text, text) to service_role;
