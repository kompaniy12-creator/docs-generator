-- Public employment form (formularz-pracownika): what an anonymous caller may write is narrowed and counted.
--  * a submission keeps the server's own time (a forged created_at kept the "new submission" Telegram notices
--    switched off for good and reordered the staff list) and lists only paths shaped like the form's own;
--  * submissions are capped per address and for everybody together (counters of klienci_limit; hours are
--    UTC), uploaded files for everybody together. A portal session and the server itself are not counted;
--  * the bucket takes the listed picture types and PDF only (image/* let SVG through), under the form's paths.

-- The caller's address as a short hash, or null when the gateway gave none. cf-connecting-ip is written by the
-- gateway (a request that brings its own is refused); the first element of x-forwarded-for is whatever the
-- caller sent, so it is never used.
create or replace function public.zz_adres() returns text
language sql stable set search_path = '' as $$
  select left(encode(sha256(convert_to('zgl|' || ip, 'UTF8')), 'hex'), 16)
  from (select nullif(btrim(coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json ->> 'cf-connecting-ip'), '') as ip) x
  where ip is not null
$$;
revoke all on function public.zz_adres() from public, anon, authenticated;

create or replace function public.zz_limit_zgloszen() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  a text;
  g text := to_char(now() at time zone 'UTC', 'HH24');
  ok boolean := true;
begin
  if coalesce(auth.role(), '') not in ('anon', 'authenticated')
     or coalesce((auth.jwt() -> 'app_metadata' ->> 'portal') = 'true', false) then
    return new;
  end if;
  begin
    a := public.zz_adres();
    ok := (a is null or (public.klienci_limit('zgl-ip:' || a || ':' || g, 40, 1) and public.klienci_limit('zgl-ip:' || a, 150, 1)))
      and public.klienci_limit('zgl:' || g, 300, 1) and public.klienci_limit('zgl', 1500, 1);
  exception when others then ok := true;   -- a broken counter must not close the intake
  end;
  if not ok then
    raise exception 'Za dużo zgłoszeń w krótkim czasie. Spróbuj ponownie za godzinę albo napisz do nas: kadry@td-group.pl' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.zz_limit_zgloszen() from public, anon, authenticated;

drop trigger if exists zz_limit_zgloszen on public.zatrudnienie_zgloszenia;
create trigger zz_limit_zgloszen before insert on public.zatrudnienie_zgloszenia
  for each row execute function public.zz_limit_zgloszen();

drop policy if exists zz_insert_anon on public.zatrudnienie_zgloszenia;
create policy zz_insert_anon on public.zatrudnienie_zgloszenia
  for insert to anon, authenticated
  with check (
    status = 'nowe' and reviewed_by is null and reviewed_at is null
    and created_at between now() - interval '10 minutes' and now() + interval '1 minute'
    and jsonb_typeof(payload) = 'object'
    and not (payload ?| array['komplet', 'wyslano', '_powiadomiono', '_import', '_archiwum', 'k_zus', 'k_pup', '_zid'])
    and pg_column_size(payload) < 200000
    and coalesce(array_length(doc_paths, 1), 0) <= 40
    and array_position(doc_paths, null) is null
    and not exists (select 1 from unnest(doc_paths) as s(x) where x !~ '^([0-9a-f-]{36}|[0-9]{10,16})/[a-z_]{2,20}/[0-9]{1,3}\.[^/]{1,80}$')
    and char_length(coalesce(worker_name, '')) <= 200
  );

-- Uploaded files of the public form: at most p_godz an hour and p_doba a day in the whole bucket. Counted from
-- the bucket itself: the storage service tries a policy in a transaction it rolls back, so a counter written
-- from here would never be kept (and it gives the database no caller's address). A portal session is not
-- capped. Called from the policy below only: through the REST API it answers "no".
drop policy if exists zz_obj_insert_anon on storage.objects;
drop function if exists public.zz_limit_plikow();
create or replace function public.zz_limit_plikow(p_godz int default 1000, p_doba int default 5000) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  h int; d int;
begin
  if coalesce(current_setting('request.path', true), '') like '/rpc/%' then return false; end if;
  if coalesce((auth.jwt() -> 'app_metadata' ->> 'portal') = 'true', false) then return true; end if;
  select count(*) filter (where created_at > now() - interval '1 hour'), count(*) into h, d
    from storage.objects where bucket_id = 'zatrudnienie-dokumenty' and created_at > now() - interval '1 day';
  return h < p_godz and d < p_doba;
exception when others then return true;     -- a broken count must not close the intake
end $$;
revoke all on function public.zz_limit_plikow(int, int) from public;
grant execute on function public.zz_limit_plikow(int, int) to anon, authenticated;

drop policy if exists zz_obj_insert_anon on storage.objects;
create policy zz_obj_insert_anon on storage.objects
  for insert to anon, authenticated
  with check (
    case when bucket_id = 'zatrudnienie-dokumenty'
          and name ~ '^([0-9a-f-]{36}|[0-9]{10,16})/[a-z_]{2,20}/[0-9]{1,3}\.[^/]{1,80}$'
         then public.zz_limit_plikow() else false end
  );

update storage.buckets
   set allowed_mime_types = array['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif',
                                  'image/heic-sequence', 'image/heif-sequence', 'image/avif', 'image/bmp', 'image/tiff', 'application/pdf']
 where id = 'zatrudnienie-dokumenty';
