-- Próbki maili — "Wyślij próbki maili do mnie" (page maile.html, edge function `maile`, action "probki").
--
--   maile_probki            one row per administrator: when he last asked for the samples.
--   maile_probki_zajmij()   claims the right to send now: true at most once per 10 minutes per address, atomically
--                           (two clicks at the same moment: one wins). Called by the function BEFORE anything is sent.
--
-- The samples themselves are recorded in maile_wyslane like every portal mail (funkcja 'maile', rodzaj 'probka_…',
-- dzial null = administrators only); the rodzaj check of that table already admits them, nothing changes there.
-- Service role only: RLS on, no policies, no grants. Additive; may be run again.

begin;

create table if not exists public.maile_probki (
  kto  text primary key check (kto = lower(kto) and char_length(kto) between 3 and 254),
  at   timestamptz not null default now()
);
alter table public.maile_probki enable row level security;
revoke all on public.maile_probki from public, anon, authenticated;

create or replace function public.maile_probki_zajmij(p_kto text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare ok boolean := false;
begin
  if p_kto is null or char_length(p_kto) not between 3 and 254 then return false; end if;
  insert into public.maile_probki as p (kto, at) values (lower(p_kto), now())
  on conflict (kto) do update set at = now() where p.at <= now() - interval '10 minutes'
  returning true into ok;
  return coalesce(ok, false);
end $$;
revoke all on function public.maile_probki_zajmij(text) from public, anon, authenticated;
grant execute on function public.maile_probki_zajmij(text) to service_role;

commit;
