-- Pulpit właściciela: one read-only call for the owner's panels on pulpit.html (administrators only).
--
--   pulpit_wf_json(jsonb)   wfirma_data as an object: the bot stores it as a JSON string inside jsonb; bad text -> {}
--   pulpit_wlasciciel()     aggregated numbers of six areas, as one jsonb:
--     rozliczenia  HR billing netto per month (the last 6 months and the current one), per service and the top clients
--                  (this month and the whole window), month statuses, the partner's share (default 50 %, as the
--                  rozliczenia function)
--     windykacja   overdue invoices (the rules of windykacja/logic.ts: open amount, credit notes lower the debt, PLN
--                  only; the panel copy or `invoices`, as panel.ts wybierzZrodlo), demands, blocks, data freshness
--     zgloszenia   the submissions pipeline and the start dates of hires still without a ZUS registration (dates only;
--                  the page computes the deadline with zus-termin.js, holidays included)
--     rejestr      open data-quality problems of the register (counts)
--     klienci      active clients by legal form, new and ended this month
--     maile        portal mails this month by kind (maile_wyslane)
--
-- Only numbers leave the database, plus the names of the top billed clients (an administrator sees them anyway in
-- Rozliczenia kadr). "This month" is the Warsaw calendar month.
-- Purely additive: two new functions, nothing existing is altered. Safe to run twice.
-- Roll back: drop function if exists public.pulpit_wlasciciel(); drop function if exists public.pulpit_wf_json(jsonb);

create or replace function public.pulpit_wf_json(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare o jsonb;
begin
  if p is null then return '{}'::jsonb; end if;
  if jsonb_typeof(p) = 'object' then return p; end if;
  if jsonb_typeof(p) = 'string' then
    begin
      o := (p #>> '{}')::jsonb;
    exception when others then
      return '{}'::jsonb;
    end;
    return case when jsonb_typeof(o) = 'object' then o else '{}'::jsonb end;
  end if;
  return '{}'::jsonb;
end
$$;
revoke all on function public.pulpit_wf_json(jsonb) from public, anon, authenticated;

create or replace function public.pulpit_wlasciciel() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  dzis   date := (now() at time zone 'Europe/Warsaw')::date;
  m0     date := date_trunc('month', (now() at time zone 'Europe/Warsaw'))::date;   -- the current month
  mstart date := (date_trunc('month', (now() at time zone 'Europe/Warsaw')) - interval '6 months')::date;
  roz    jsonb; win jsonb; zgl jsonb; rej jsonb; kli jsonb; mai jsonb;
  inv_ost timestamptz; pan_ost timestamptz; zrodlo text; src text;
begin
  if not public.is_portal_admin() then
    raise exception 'Tylko administrator.' using errcode = '42501';
  end if;

  -- ---------------------------------------------------------------- HR billing
  with poz as (
    select p.klient, p.miesiac, p.usluga, p.netto from public.rozliczenia_pozycje p
     where p.miesiac between mstart and m0 and not p.wylaczona
  ), live as (
    select klient, miesiac, sum(netto) netto from poz group by 1, 2
  ), km as (   -- one row per client and month: the frozen total once approved, else the live lines
    select coalesce(l.klient, s.klient) klient, coalesce(l.miesiac, s.miesiac) miesiac,
           coalesce(s.status, 'draft') status,
           case when s.status in ('zatwierdzony', 'zafakturowany') and s.netto is not null then s.netto else coalesce(l.netto, 0) end netto
      from live l
      full join (select * from public.rozliczenia_miesiace where miesiac between mstart and m0) s
        on s.klient = l.klient and s.miesiac = l.miesiac
  ), kmp as (
    select km.*, round(km.netto * coalesce(rp.udzial, 50) / 100, 2) partner
      from km left join public.rozliczenia_partner rp on rp.klient = km.klient
  ), nazwy as (
    select k.klient, coalesce(b.nazwa, nullif(regexp_replace(k.klient, '^nazwa:', ''), k.klient), 'NIP ' || k.klient) nazwa
      from (select distinct klient from kmp) k
      left join public.klienci_baza b on b.id = k.klient or (b.nip = k.klient and b.id <> k.klient)
  ), nz as (select distinct on (klient) klient, nazwa from nazwy order by klient, nazwa)
  select jsonb_build_object(
    'od', to_char(mstart, 'YYYY-MM'),
    'miesiace', (select jsonb_agg(jsonb_build_object(
        'm', to_char(g.m, 'YYYY-MM'),
        'netto', coalesce((select sum(netto) from kmp where miesiac = g.m), 0),
        'klientow', (select count(*) from kmp where miesiac = g.m and netto <> 0),
        'draft', (select count(*) from kmp where miesiac = g.m and status = 'draft'),
        'zatwierdzony', (select count(*) from kmp where miesiac = g.m and status = 'zatwierdzony'),
        'zafakturowany', (select count(*) from kmp where miesiac = g.m and status = 'zafakturowany'),
        'partner', coalesce((select sum(partner) from kmp where miesiac = g.m), 0)) order by g.m)
      from generate_series(mstart, m0, interval '1 month') g(m)),
    'uslugi_mies', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('kod', u.kod, 'nazwa', u.nazwa, 'netto', sum(p.netto)) x
          from poz p join public.rozliczenia_uslugi u on u.kod = p.usluga
         where p.miesiac = m0 group by u.kod, u.nazwa order by sum(p.netto) desc) t), '[]'::jsonb),
    'uslugi_okno', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('kod', u.kod, 'nazwa', u.nazwa, 'netto', sum(p.netto)) x
          from poz p join public.rozliczenia_uslugi u on u.kod = p.usluga
         group by u.kod, u.nazwa order by sum(p.netto) desc) t), '[]'::jsonb),
    'top_mies', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('klient', k.klient, 'nazwa', nz.nazwa, 'netto', k.netto) x
          from kmp k join nz using (klient) where k.miesiac = m0 and k.netto > 0
         order by k.netto desc limit 8) t), '[]'::jsonb),
    'top_okno', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('klient', k.klient, 'nazwa', nz.nazwa, 'netto', sum(k.netto)) x
          from kmp k join nz using (klient) group by k.klient, nz.nazwa having sum(k.netto) > 0
         order by sum(k.netto) desc limit 8) t), '[]'::jsonb),
    'partner_ustawien', (select count(*) from public.rozliczenia_partner)
  ) into roz;

  -- ---------------------------------------------------------------- debts (windykacja/logic.ts and panel.ts, in SQL)
  -- The source as panel.ts wybierzZrodlo(): the panel copy windykacja_faktury when it is fresh (24 h), newer than the
  -- API sync of `invoices`, or the only one; else `invoices`. The panel table may not exist yet (windykacja_faktury.sql
  -- is applied separately), so it is read through dynamic SQL only when it is there.
  inv_ost := (select max(synced_at) from public.invoices);
  if to_regclass('public.windykacja_faktury') is not null then
    execute 'select max(synced_at) from public.windykacja_faktury' into pan_ost;
  end if;
  zrodlo := case when pan_ost is null then 'invoices'
                 when pan_ost >= now() - interval '24 hours' or inv_ost is null or pan_ost >= inv_ost then 'panel'
                 else 'invoices' end;
  -- one shape for both: due_date, waluta, synced_at, status, amount, d (wfirma_data), nip_a
  src := case when zrodlo = 'panel' then $q$
    select w.termin due_date, w.waluta, w.synced_at, w.razem amount,
           case w.stan when 'paid' then 'paid' when 'undefined' then 'undefined' when 'nieznany' then 'nieznany'
                else case when coalesce(w.typ, '') ~* 'pro[\s-]?forma|oferta' or w.numer ~* '^(PRO|PF)\s' then 'proforma' else 'unpaid' end end status,
           jsonb_build_object('remaining', w.pozostalo::text, 'alreadypaid', w.zaplacono::text, 'paymentstate', w.stan, 'contractor_nip', w.nabywca_nip) d,
           coalesce(w.nabywca_nip, '') nip_a
      from public.windykacja_faktury w $q$
  else $q$
    select i.due_date, coalesce(i.currency, 'PLN') waluta, i.synced_at, i.amount, i.status,
           public.pulpit_wf_json(i.wfirma_data) d,
           regexp_replace(coalesce(i.contractor_nip, ''), '\D', '', 'g') nip_a
      from public.invoices i $q$ end;
  execute format($q$
  with f as (
    select * from (%s) s where coalesce(s.status, '') not in ('paid', 'proforma', 'offer', 'undefined', 'nieznany')
  ), f2 as (
    select f.*,
           case when length(f.nip_a) = 10 then f.nip_a
                when length(regexp_replace(coalesce(f.d->>'contractor_nip', ''), '\D', '', 'g')) = 10
                then regexp_replace(f.d->>'contractor_nip', '\D', '', 'g') end nip,
           case when replace(replace(coalesce(f.d->>'remaining', ''), ' ', ''), ',', '.') ~ '^-?\d+(\.\d+)?$'
                then replace(replace(f.d->>'remaining', ' ', ''), ',', '.')::numeric end pozostalo,
           case when replace(replace(coalesce(f.d->>'alreadypaid', ''), ' ', ''), ',', '.') ~ '^-?\d+(\.\d+)?$'
                then replace(replace(f.d->>'alreadypaid', ' ', ''), ',', '.')::numeric end wplacono
      from f
     where coalesce(f.d->>'paymentstate', '') <> 'paid' and coalesce(f.d->>'type', '') not in ('proforma', 'offer')
  ), f3 as (   -- dz: what is still to pay (a credit note stays negative while open)
    select f2.*, case when coalesce(f2.amount, 0) >= 0
                      then greatest(0, least(coalesce(f2.pozostalo, coalesce(f2.amount, 0) - f2.wplacono, coalesce(f2.amount, 0)), coalesce(f2.amount, 0)))
                      else least(0, greatest(coalesce(f2.pozostalo, f2.amount - f2.wplacono, f2.amount), f2.amount)) end dz
      from f2
  ), wz as (   -- the overdue rows, and open credit notes that lower a client's debt
    select * from f3 where waluta = 'PLN' and nip is not null and (dz < 0 or (dz > 0 and due_date < $1))
  ), kl as (
    select nip, sum(dz) pln, count(*) filter (where dz > 0) ile, min(due_date) filter (where dz > 0) najstarszy
      from wz group by nip having sum(dz) > 0
  )
  select jsonb_build_object(
    'zalegle_pln', coalesce((select sum(pln) from kl), 0),
    'faktur', coalesce((select sum(ile) from kl), 0),
    'klientow', (select count(*) from kl),
    'najstarsza_dni', (select $1 - min(najstarszy) from kl),
    'bez_nip', (select count(*) from f3 where nip is null and dz > 0 and due_date < $1),
    'bez_nip_pln', coalesce((select sum(dz) from f3 where nip is null and dz > 0 and due_date < $1 and waluta = 'PLN'), 0),
    'inne_waluty', (select count(*) from f3 where waluta <> 'PLN' and dz > 0 and due_date < $1))
  $q$, src) into win using dzis;
  win := win || jsonb_build_object(
    'zrodlo', zrodlo,
    'ostatnia_sync', case when zrodlo = 'panel' then pan_ost else inv_ost end,
    'wezwania', (select count(*) from public.windykacja_sprawy where status = 'wezwanie_wyslane'),
    'wezwania_po_terminie', (select count(*) from public.windykacja_sprawy where status = 'wezwanie_wyslane' and termin < dzis),
    'zablokowani', (select count(*) from public.windykacja_sprawy where status = 'zablokowany'),
    'zablokowani_pln', coalesce((select sum(blokada_kwota) from public.windykacja_sprawy where status = 'zablokowany'), 0));

  -- ---------------------------------------------------------------- submissions pipeline
  select jsonb_build_object(
    'nowe', count(*) filter (where z.status = 'nowe'),
    'sprawdzone', count(*) filter (where z.status = 'sprawdzone'),
    'wyslane_czeka', count(*) filter (where z.status = 'wyslane' and coalesce(jsonb_typeof(z.payload->'skany_wplynely'), 'null') = 'null'),
    'wyslane_skany', count(*) filter (where z.status = 'wyslane' and coalesce(jsonb_typeof(z.payload->'skany_wplynely'), 'null') <> 'null'),
    'zatrudnieni_mies', (select count(distinct zm.zgloszenie_id) from public.zatrudnienie_zmiany zm
                           join public.zatrudnienie_zgloszenia z2 on z2.id = zm.zgloszenie_id and z2.status = 'zatrudniony'
                          where zm.rodzaj = 'status' and zm.po #>> '{}' = 'zatrudniony'
                            and (zm.at at time zone 'Europe/Warsaw')::date >= m0),
    -- start dates of hires (not imported) still without a ZUS registration, as kontrola.js duties()
    'zus_od', coalesce(jsonb_agg(z.payload->>'u_od' order by z.payload->>'u_od') filter (
        where z.status in ('sprawdzone', 'wyslane', 'zatrudniony') and not (z.payload ? '_import')
          and coalesce(z.payload->>'k_zus', '') = '' and coalesce(z.payload->>'u_od', '') ~ '^\d{4}-\d{2}-\d{2}$'
          and (z.payload->>'u_od') between to_char(dzis - 45, 'YYYY-MM-DD') and to_char(dzis + 14, 'YYYY-MM-DD')), '[]'::jsonb)
  ) into zgl
  from public.zatrudnienie_zgloszenia z;

  -- ---------------------------------------------------------------- register data quality
  -- The same rules as uzupelnij-reguly.js policz() (page uzupelnij.html): a card of the Rejestr is any status but
  -- 'nowe' and 'archiwum'; bez_k_zus only for starts in the billing window (from the 1st of the previous month, not
  -- before the billing go-live 2026-11, up to today); bez_nip counts FIRMS (cards grouped by "nazwa:<name>").
  with k as (
    select z.payload p,
           z.payload->>'u_od' ~ '^\d{4}-\d{2}-\d{2}$' ma_od,
           coalesce(z.payload->>'u_do', '') ~ '^\d{4}-\d{2}-\d{2}$' ma_do,
           coalesce(z.payload->>'u_bezterminowo', '') = 'true' bezterm,
           case when length(regexp_replace(coalesce(z.payload->>'z_nip', ''), '\D', '', 'g')) = 10 then null
                when btrim(coalesce(z.payload->>'z_nazwa', '')) <> ''
                then 'nazwa:' || left(btrim(regexp_replace(lower(z.payload->>'z_nazwa'), '\s+', ' ', 'g')), 200) end bez_nip_klient
      from public.zatrudnienie_zgloszenia z where z.status not in ('nowe', 'archiwum')
  )
  select jsonb_build_object(
    'pracownicy', count(*),
    'bez_daty_konca', count(*) filter (where not bezterm and not ma_do),
    'bez_obywatelstwa', count(*) filter (where btrim(coalesce(p->>'p_obywatelstwo', '')) = ''),
    'bez_k_zus', count(*) filter (where ma_od and (p->>'u_od') >= to_char(greatest((m0 - interval '1 month')::date, date '2026-11-01'), 'YYYY-MM-DD')
                                    and (p->>'u_od') <= to_char(dzis, 'YYYY-MM-DD') and not coalesce(p->>'k_zus', '') ~ '^\d{4}-\d{2}-\d{2}$'),
    'bez_nip', count(distinct bez_nip_klient)
  ) into rej
  from k;

  -- ---------------------------------------------------------------- clients
  select jsonb_build_object(
    'aktywni', count(*) filter (where b.status = 'obslugiwany'),
    'wstrzymani', count(*) filter (where b.status = 'wstrzymany'),
    'formy', coalesce((select jsonb_agg(jsonb_build_object('forma', t.forma, 'ile', t.ile) order by t.ile desc, t.forma)
                         from (select coalesce(nullif(btrim(forma), ''), '—') forma, count(*) ile from public.klienci_baza
                                where status = 'obslugiwany' and not coalesce(wewnetrzny, false) group by 1) t), '[]'::jsonb),
    'nowi_mies', count(*) filter (where coalesce(b.obsluga_od, (b.created_at at time zone 'Europe/Warsaw')::date) >= m0 and b.status <> 'zakonczony'),
    'zakonczeni_mies', count(*) filter (where b.status = 'zakonczony' and b.koniec_od >= m0 and b.koniec_od < (m0 + interval '1 month')::date)
  ) into kli
  from public.klienci_baza b where not coalesce(b.wewnetrzny, false);

  -- ---------------------------------------------------------------- mails this month
  select coalesce(jsonb_agg(jsonb_build_object('rodzaj', t.rodzaj, 'ok', t.ok, 'bledy', t.bledy) order by t.ok + t.bledy desc), '[]'::jsonb) into mai
    from (select rodzaj, count(*) filter (where wynik = 'ok') ok, count(*) filter (where wynik <> 'ok') bledy
            from public.maile_wyslane where (czas at time zone 'Europe/Warsaw')::date >= m0 group by rodzaj) t;

  return jsonb_build_object('na_dzien', now(), 'dzis', dzis, 'miesiac', to_char(m0, 'YYYY-MM'),
    'rozliczenia', roz, 'windykacja', win, 'zgloszenia', zgl, 'rejestr', rej, 'klienci', kli, 'maile', mai);
end
$$;
revoke all on function public.pulpit_wlasciciel() from public, anon;
grant execute on function public.pulpit_wlasciciel() to authenticated;

comment on function public.pulpit_wlasciciel() is 'Pulpit: liczby dla właściciela (rozliczenia kadr, windykacja, zgłoszenia, rejestr, klienci, poczta) — tylko administratorzy.';
