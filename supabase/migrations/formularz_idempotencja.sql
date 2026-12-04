-- Public worker form (formularz-pracownika): a submission sent twice is stored once.
-- Apply once against the shared TD CONSULTING GROUP project. Safe to run again.
--
-- Why: when the database or the gateway does not answer (6 hours on 2026-12-04, Disk IO budget of the Nano compute),
-- the form keeps the submission in the worker's own browser (IndexedDB, formularz-kolejka.js) and sends it again
-- later — on "online", on reopening the page and every 60 s. A request that timed out may still have been stored, so
-- the same submission can arrive more than once.
--
-- The idempotency key is the row id: the browser generates it once per submission (crypto.randomUUID) and sends it
-- as `id`; the files go to the folder of the same name (<key>/<category>/<n>.<ext>). Every retry sends the same id.
--  * zatrudnienie_zgloszenia.id is the primary key, so a second row with that id cannot exist;
--  * the trigger below answers a repeated id with the unique-violation code 23505 BEFORE any other insert trigger
--    (triggers of one event fire in name order: "a_..." < "windykacja_formularz" < "zz_limit_zgloszen"), so a
--    retry of a submission that is already stored is told "already here" (HTTP 409) — not "service suspended" when
--    the client was blocked in between, and without spending the hourly submission counter;
--  * zz_zgloszenie_przyjete(id) lets the form ask, before it uploads the files again, whether the submission is
--    already stored. It says yes / no for one random 128-bit id and nothing else — no row is readable by anon.
-- The HR Telegram notice stays single: powiadom marks the row (_powiadomiono) before it sends.
--
-- Rollback:
--   drop trigger if exists a_zgl_idempotencja on public.zatrudnienie_zgloszenia;
--   drop function if exists public.zz_zgl_idempotencja();
--   drop function if exists public.zz_zgloszenie_przyjete(uuid);

create or replace function public.zz_zgl_idempotencja() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.id is not null and exists (select 1 from public.zatrudnienie_zgloszenia z where z.id = new.id) then
    raise exception 'To zgłoszenie zostało już przyjęte.'
      using errcode = '23505', hint = 'td_zgloszenie_przyjete';
  end if;
  return new;
end $$;
revoke all on function public.zz_zgl_idempotencja() from public, anon, authenticated;

drop trigger if exists a_zgl_idempotencja on public.zatrudnienie_zgloszenia;
create trigger a_zgl_idempotencja before insert on public.zatrudnienie_zgloszenia
  for each row execute function public.zz_zgl_idempotencja();

create or replace function public.zz_zgloszenie_przyjete(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.zatrudnienie_zgloszenia z where z.id = p_id)
$$;
revoke all on function public.zz_zgloszenie_przyjete(uuid) from public;
grant execute on function public.zz_zgloszenie_przyjete(uuid) to anon, authenticated;
