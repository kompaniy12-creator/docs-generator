-- Signed scans of a komplet (function zadania, skany.ts; card zatrudnienie-karta.js). Additive, safe to run twice.
-- Apply BEFORE deploying the new `zadania` and `wyslij-komplet` functions.
--
-- 1. New payload keys of zatrudnienie_zgloszenia are bookkeeping ('obieg') in the change log, not data corrections:
--      skany_wplynely       {at, wiadomosc, zalaczniki}  a reply with scans found in kadry@ (zadania)
--      przypomnienia_skany  [{at, n, do, komplet, wynik, message_id, blad?}]  reminders to the client (zadania)
--      przypomnienia_stop   {at, by}  "Wstrzymaj przypomnienia" in the card (null = resumed)
--      podpisane_sprawdzil  {at, by}  "Skany sprawdzone — podpisane, zatrudnij" in the card
--    (potw_skany / potw_rodo come with the form's insert, so they are in zatrudnienie_oryginaly, never a change.)
-- 2. One successful reminder per submission / komplet mail / reminder number: the claim the function makes before
--    it sends (portal_powiadomienia, rodzaj 'skany_klient', doc_key 'skany:<Message-ID>', prog = number).
-- 3. The switch of the reminders to clients, OFF. Switch on (owner's decision):
--      update public.portal_ustawienia set value = '{"wlaczone": true}'::jsonb, updated_at = now() where key = 'skany_przypomnienia';
--
-- Roll back: drop index if exists public.portal_powiadomienia_dedupe_skany;
--   delete from public.portal_ustawienia where key = 'skany_przypomnienia';
--   and the function below as it was (the same list without the four keys); the policy zz_insert_anon may stay.
begin;

create or replace function public.zatrudnienie_zmiany_rodzaj(p_klucz text) returns text
language sql immutable set search_path = '' as $$
  select case when left(p_klucz, 1) = '_' or p_klucz in ('wyslano', 'komplet', 'documents', 'k_zus', 'k_pup',
                                                          'skany_wplynely', 'przypomnienia_skany', 'przypomnienia_stop', 'podpisane_sprawdzil')
              then 'obieg' else 'dane' end
$$;
revoke all on function public.zatrudnienie_zmiany_rodzaj(text) from public, anon, authenticated;

create unique index if not exists portal_powiadomienia_dedupe_skany
  on public.portal_powiadomienia (worker_id, doc_key, doc_date, prog)
  where rodzaj = 'skany_klient' and status = 'ok';

insert into public.portal_ustawienia (key, value) values ('skany_przypomnienia', '{"wlaczone": false}'::jsonb)
on conflict (key) do nothing;

-- 4. The public form may not bring the four keys with its insert: a submission arriving "scans already in",
--    "reminders paused" or "signatures checked by <someone>" would fake the office's own record.
--    (The same policy as zatrudnienie_limity.sql, the list of refused keys extended.)
drop policy if exists zz_insert_anon on public.zatrudnienie_zgloszenia;
create policy zz_insert_anon on public.zatrudnienie_zgloszenia
  for insert to anon, authenticated
  with check (
    status = 'nowe' and reviewed_by is null and reviewed_at is null
    and created_at between now() - interval '10 minutes' and now() + interval '1 minute'
    and jsonb_typeof(payload) = 'object'
    and not (payload ?| array['komplet', 'wyslano', '_powiadomiono', '_import', '_archiwum', 'k_zus', 'k_pup', '_zid',
                              'skany_wplynely', 'przypomnienia_skany', 'przypomnienia_stop', 'podpisane_sprawdzil'])
    and pg_column_size(payload) < 200000
    and coalesce(array_length(doc_paths, 1), 0) <= 40
    and array_position(doc_paths, null) is null
    and not exists (select 1 from unnest(doc_paths) as s(x) where x !~ '^([0-9a-f-]{36}|[0-9]{10,16})/[a-z_]{2,20}/[0-9]{1,3}\.[^/]{1,80}$')
    and char_length(coalesce(worker_name, '')) <= 200
  );

commit;
