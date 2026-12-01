-- OPTIONAL, run once by hand when the owner wants it (after maile_wyslane.sql): e-mails sent BEFORE the registry,
-- from the logs the portal already had. Only what those logs really say — when, to whom, by whom, the result.
-- Their subject, text and files were never kept, so they stay empty (bez_tresci = 'sprzed_rejestru').
--
--   portal_powiadomienia        reminders: one mail = one insert = one created_at for the firm (several workers)
--   zatrudnienie_zgloszenia     payload.wyslano: sets of documents (successful sends only; the payload can be edited
--                               by Kadry, so this is the portal's note of a send, not evidence of it)
--   rozsylka_odbiorcy           broadcasts: e-mails marked as sent
-- Not taken: login mails (klient_log) and the site's form (strona_zgloszenia) — those logs do not say to which
-- address the mail really went. Mail of the module Poczta is in the list already.
--
-- Nothing is recorded twice: an entry is taken only when it is older than the function's first real record, the
-- ids are computed from the source, and a second run inserts nothing. Entries past the retention are left out.
-- To undo:  delete from public.maile_wyslane where bez_tresci = 'sprzed_rejestru';
begin;

with start as (
  select funkcja, min(czas) as od from public.maile_wyslane where bez_tresci is distinct from 'sprzed_rejestru' group by funkcja
), granica as (
  select now() - make_interval(months => coalesce((select (value ->> 'zapis_miesiecy')::int from public.portal_ustawienia where key = 'maile'), 36)) as od
), zrodla as (
  select md5('termin|' || p.nip || '|' || p.adresat || '|' || extract(epoch from p.created_at) || '|' || p.status)::uuid as id, p.created_at as czas, 'terminy' as funkcja, 'termin' as rodzaj,
    'kadry.kontrola' as dzial, p.adresat as adres, null::text as klient, null::text as klient_nazwa, p.nip,
    array_agg(distinct p.worker_id) filter (where p.worker_id is not null) as zgloszenia,
    case when coalesce(max(p.wyslal), 'auto') = 'auto' then 'system' else lower(max(p.wyslal)) end as kto,
    case when p.status = 'ok' then 'ok' else 'blad' end as wynik, null::text as message_id
  from public.portal_powiadomienia p
  where p.rodzaj = 'termin_klient' and p.kanal = 'mail' and p.adresat <> ''
  group by p.nip, p.adresat, p.created_at, p.status
  union all
  select md5('komplet|' || z.id || '|' || (w ->> 'at') || '|' || (w ->> 'email'))::uuid, (w ->> 'at')::timestamptz, 'wyslij-komplet', 'komplet',
    'kadry.zgloszenia', w ->> 'email', null, left(z.payload ->> 'z_nazwa', 300), regexp_replace(coalesce(z.payload ->> 'z_nip', ''), '\D', '', 'g'),
    array[z.id], coalesce(nullif(lower(w ->> 'by'), ''), 'system'), 'ok', null
  from public.zatrudnienie_zgloszenia z
  cross join lateral jsonb_array_elements(case when jsonb_typeof(z.payload -> 'wyslano') = 'array' then z.payload -> 'wyslano' else '[]'::jsonb end) w
  where coalesce(w ->> 'email', '') <> '' and (w ->> 'at') ~ '^20\d\d-(0[1-9]|1[0-2])-([01]\d|2[0-8])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?Z$'
  union all
  select md5('rozsylka|' || o.id)::uuid, o.wyslano_at, 'komunikacja', 'rozsylka', 'klienci.rozsylki.dziennik', o.adres, left(o.klient, 300), left(o.nazwa, 300), o.nip,
    '{}'::uuid[], lower(r.autor), 'ok', case when o.ref ~ '^<[^<>\s]{1,118}>$' then o.ref end
  from public.rozsylka_odbiorcy o join public.rozsylki r on r.id = o.rozsylka
  where o.kanal = 'mail' and o.status = 'wyslano' and o.wyslano_at is not null and o.adres <> ''
)
insert into public.maile_wyslane (id, czas, funkcja, rodzaj, dzial, do_adresy, klient, klient_nazwa, nip, zgloszenia, kto, wynik, message_id, bez_tresci)
select z.id, z.czas, z.funkcja, z.rodzaj, z.dzial, array[left(z.adres, 254)], z.klient, z.klient_nazwa,
  case when z.nip ~ '^\d{10}$' then z.nip end, coalesce(z.zgloszenia, '{}'), left(z.kto, 254), z.wynik, z.message_id, 'sprzed_rejestru'
from zrodla z left join start s on s.funkcja = z.funkcja cross join granica g
where z.czas < coalesce(s.od, now()) and z.czas >= g.od
on conflict (id) do nothing;

commit;
