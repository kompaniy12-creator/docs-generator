-- RODO: wFirma lists (names and contract dates) are kept at most 63 days even if no new list is loaded;
-- differences go with them (on delete cascade).
select cron.unschedule(jobname) from cron.job where jobname = 'portal-wfirma-retencja';
select cron.schedule('portal-wfirma-retencja', '20 3 * * *',
  $$delete from public.wfirma_migawki where wczytano_at < now() - interval '63 days'$$);
