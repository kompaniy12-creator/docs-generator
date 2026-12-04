-- Windykacja: retention of windykacja_historia (RODO art. 5 ust. 1 lit. e). Additive; may be run again.
--
-- The history stays append-only for everybody, the service role included (trigger windykacja_historia_stala). The ONLY
-- way an entry leaves is windykacja_historia_sprzataj(), run by pg_cron once a day, and the trigger itself checks every
-- row it lets go: deleting is allowed only
--   (1) inside that function (a transaction-local flag it sets, and the caller is the table's owner, i.e. the
--       function's security definer — the service role behind PostgREST can neither set the flag nor be the owner), and
--   (2) for an entry that has expired by the rule below (windykacja_historia_wygasla) — even the function cannot remove
--       anything else.
-- Updates stay refused always.
--
-- THE RULE: an entry is kept while the client's case is open (windykacja_sprawy.status 'wezwanie_wyslane' or
-- 'zablokowany' — then NOTHING of that client is removed) and for WINDYKACJA_HISTORIA_MIESIECY (60) months after the
-- case closed. "Closed" for an entry = the first closing step at or after it in the same client's history
-- ('splacone' — the demand paid, 'odblokowanie' / 'odblokowanie_auto' — service resumed); a step written after the
-- last closing while the case is closed (e.g. an exception withdrawn) counts as closed at the later of its own time and
-- the case's last change (windykacja_sprawy.zmieniono_at). So every past round of a client goes 60 months after its
-- own closing, and an open round keeps the whole history of that client.
-- Why 60 months: the claims limitation of art. 118 KC (3 years for business claims, to the end of the calendar year)
-- with a margin for an interrupted limitation (art. 123 KC) and the dispute itself. A constant, not a setting: a wrong
-- setting must not shorten it (change it here, in one place).

begin;

create or replace function public.windykacja_historia_miesiecy() returns int
language sql immutable set search_path = '' as $$ select 60 $$;

-- has this entry expired (may be removed)? false for anything unknown or of an open case
create or replace function public.windykacja_historia_wygasla(p_klient text, p_at timestamptz) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(s.status, 'brak') = 'brak'
     and coalesce(
           (select min(h.at) from public.windykacja_historia h
             where h.klient = p_klient and h.at >= p_at and h.zdarzenie in ('splacone', 'odblokowanie', 'odblokowanie_auto')),
           greatest(p_at, coalesce(s.zmieniono_at, p_at))
         ) < now() - make_interval(months => public.windykacja_historia_miesiecy())
  from (select 1) x
  left join public.windykacja_sprawy s on s.klient = p_klient
$$;

-- append-only, also for the service role; the one exception is the retention above
create or replace function public.windykacja_historia_stala() returns trigger
language plpgsql set search_path to '' as $$
begin
  if tg_op = 'DELETE'
     and current_setting('windykacja.retencja', true) = 'tak'
     and current_user = (select pg_get_userbyid(c.relowner) from pg_catalog.pg_class c where c.oid = tg_relid)
     and public.windykacja_historia_wygasla(old.klient, old.at) then
    return old;
  end if;
  raise exception 'Historia windykacji jest tylko do dopisywania.' using errcode = '55000';
end $$;
-- (the trigger windykacja_historia_stala of windykacja.sql already calls this function; recreated only if missing)
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'windykacja_historia_stala' and tgrelid = 'public.windykacja_historia'::regclass) then
    create trigger windykacja_historia_stala before update or delete on public.windykacja_historia
      for each row execute function public.windykacja_historia_stala();
  end if;
end $$;

-- TRUNCATE skips row triggers: refused as well (the function above raises for it)
drop trigger if exists windykacja_historia_bez_truncate on public.windykacja_historia;
create trigger windykacja_historia_bez_truncate before truncate on public.windykacja_historia
  for each statement execute function public.windykacja_historia_stala();

-- the daily cleaning: how many entries went
create or replace function public.windykacja_historia_sprzataj() returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform set_config('windykacja.retencja', 'tak', true);
  delete from public.windykacja_historia h where public.windykacja_historia_wygasla(h.klient, h.at);
  get diagnostics n = row_count;
  perform set_config('windykacja.retencja', '', true);
  return n;
exception when others then
  perform set_config('windykacja.retencja', '', true);
  raise;
end $$;
revoke all on function public.windykacja_historia_sprzataj() from public, anon, authenticated, service_role;
revoke all on function public.windykacja_historia_wygasla(text, timestamptz) from public, anon, authenticated;
revoke all on function public.windykacja_historia_miesiecy() from public, anon, authenticated;
grant execute on function public.windykacja_historia_wygasla(text, timestamptz), public.windykacja_historia_miesiecy() to service_role;

-- every night, after the other retention jobs
select cron.unschedule(jobname) from cron.job where jobname = 'portal-windykacja-retencja';
select cron.schedule('portal-windykacja-retencja', '35 3 * * *', $$select public.windykacja_historia_sprzataj()$$);

-- ---------------------------------------------------------------- knowledge base
insert into public.portal_wiedza (id, dzial, temat, tresc, podstawa, eli, zweryfikowano, kolejnosc) values
('windykacja-retencja-historii', 'Księgowość', 'Jak długo portal przechowuje historię windykacji',
 $$Historia windykacji (wezwania, wstrzymania i wznowienia obsługi, spłaty, zadania, wyjątki — z NIP, kwotami, fakturami, powodem i osobą z biura) jest tylko do dopisywania: nikt nie może jej zmienić ani usunąć ręcznie. Dopóki sprawa klienta jest otwarta (wysłane wezwanie albo wstrzymana obsługa), portal przechowuje całą historię tego klienta. Po zamknięciu sprawy (spłata albo wznowienie obsługi) wpisy tej rundy są przechowywane przez 60 miesięcy, a potem usuwa je automatyczne nocne sprzątanie. Okres ustaliliśmy sami (zasada ograniczenia przechowywania): obejmuje 3-letni termin przedawnienia roszczeń związanych z prowadzeniem działalności gospodarczej, liczony do końca roku kalendarzowego, z zapasem na przerwanie biegu przedawnienia i ewentualny spór. Wezwania wysłane e-mailem są ponadto w rejestrze wysłanych wiadomości, z jego własnymi okresami przechowywania.$$,
 'art. 5 ust. 1 lit. e, art. 6 ust. 1 lit. f, art. 17 ust. 3 lit. e RODO (rozporządzenie (UE) 2016/679); art. 118 i art. 123 Kodeksu cywilnego', 'DU/1964/93', '2026-12-04', 610)
on conflict (id) do nothing;

commit;

-- ROLLBACK (restores the strict append-only of windykacja.sql):
--   select cron.unschedule('portal-windykacja-retencja');
--   drop trigger if exists windykacja_historia_bez_truncate on public.windykacja_historia;
--   drop function if exists public.windykacja_historia_sprzataj();
--   create or replace function public.windykacja_historia_stala() returns trigger language plpgsql set search_path to '' as $$
--   begin raise exception 'Historia windykacji jest tylko do dopisywania.' using errcode = '55000'; end $$;
--   drop function if exists public.windykacja_historia_wygasla(text, timestamptz), public.windykacja_historia_miesiecy();
--   delete from public.portal_wiedza where id = 'windykacja-retencja-historii';
