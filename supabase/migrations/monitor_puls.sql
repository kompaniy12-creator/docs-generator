-- Heartbeat of the external monitor (GitHub Actions, .github/workflows/monitor.yml). The monitor writes it through
-- the `alarm` function every ~10 minutes while the database answers; pg_cron asks `alarm` every 30 minutes to check
-- it and to tell the owner when the monitor itself has gone silent. No personal data.
begin;
create table if not exists public.monitor_puls (
  id smallint primary key check (id = 1),
  ostatni timestamptz not null default now(),
  zgloszono timestamptz
);
alter table public.monitor_puls enable row level security;
revoke all on public.monitor_puls from anon, authenticated;
insert into public.monitor_puls (id) values (1) on conflict (id) do nothing;

do $do$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobname) from cron.job where jobname = 'portal-monitor-puls';
    perform cron.schedule('portal-monitor-puls', '13,43 * * * *', $c$select public.portal_cron_call('alarm', 'sprawdz_puls')$c$);
  end if;
end $do$;
commit;
