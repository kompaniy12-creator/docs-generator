-- Poczta — the unread counters behind the badge of the menu (portal-shell.js, every page, every 3 minutes).
--
-- Until now each call of { action: "nieprzeczytane" } logged into IMAP, mailbox after mailbox (a cache only in
-- the memory of one running instance), and wrote a "foldery" row into poczta_dostep: 829 calls a day, p50 4.9 s.
-- Now the function keeps the numbers here (supabase/functions/poczta/liczniki.ts):
--   * the scheduler calls poczta { action: "liczniki_odswiez" } every minute in office hours (block at the end);
--     both mailboxes are counted at once (STATUS INBOX: three numbers, no sender, no subject), a timeout each;
--   * "nieprzeczytane" reads this table; a row older than 5 minutes is counted again (at night: shown at once and
--     refreshed behind the answer up to 15 minutes, older live); a failed attempt is not repeated for a minute;
--   * after a person marks / moves messages (akcja_imap) the row is refreshed on the same connection.
-- Counting is not reading mail, so a counter poll writes nothing into poczta_dostep; openings, downloads and
-- changes are still logged (art. 5 ust. 2 RODO — accountability).
--
-- Written only by the function (service role). Readable by the staff who may see that mailbox — the same rule as
-- the function's own check and as poczta_wiadomosci_select: an administrator; kadry -> section kadry and key
-- poczta.kadry; ksiegowosc -> section onboarding and key poczta.ksiegowosc (portal_moze() also refuses when the
-- page key "poczta" is switched off). The error text of the last attempt is not readable from the browser.

begin;

create table if not exists public.poczta_liczniki (
  skrzynka        text primary key check (skrzynka in ('kadry', 'ksiegowosc')),
  nieprzeczytane  integer check (nieprzeczytane is null or nieprzeczytane >= 0),   -- unseen in INBOX
  wiadomosci      integer check (wiadomosci is null or wiadomosci >= 0),           -- all messages in INBOX
  uidnext         bigint  check (uidnext is null or uidnext >= 0),                 -- tells the page that something new came
  updated_at      timestamptz,                                                     -- the last successful count
  proba_at        timestamptz,                                                     -- the last attempt
  blad            text check (blad is null or char_length(blad) <= 200)            -- why the last attempt failed
);
comment on table public.poczta_liczniki is 'Poczta: liczniki nieprzeczytanych w INBOX (plakietka w menu); zapis tylko funkcja poczta (service role).';

alter table public.poczta_liczniki enable row level security;
revoke all on public.poczta_liczniki from anon, authenticated;
grant select (skrzynka, nieprzeczytane, wiadomosci, uidnext, updated_at) on public.poczta_liczniki to authenticated;

drop policy if exists poczta_liczniki_select on public.poczta_liczniki;
create policy poczta_liczniki_select on public.poczta_liczniki for select to authenticated using (
  public.is_portal_admin()
  or ((skrzynka = 'kadry') and public.has_portal_section('kadry') and public.portal_moze('poczta.kadry'))
  or ((skrzynka = 'ksiegowosc') and public.has_portal_section('onboarding') and public.portal_moze('poczta.ksiegowosc')));

commit;

-- Schedule (run once by the owner AFTER the new poczta function is deployed; every minute, Monday–Friday
-- 04:00–19:59 UTC = 05:00–20:59 in winter / 06:00–21:59 in summer in Warsaw; outside those hours the function
-- counts on demand). The key comes from Vault through portal_cron_call, as for every other job:
--   select cron.unschedule(jobname) from cron.job where jobname = 'portal-poczta-liczniki';
--   select cron.schedule('portal-poczta-liczniki', '* 4-19 * * 1-5', $$select public.portal_cron_call('poczta', 'liczniki_odswiez')$$);
-- To undo:
--   select cron.unschedule('portal-poczta-liczniki');  drop table if exists public.poczta_liczniki;
