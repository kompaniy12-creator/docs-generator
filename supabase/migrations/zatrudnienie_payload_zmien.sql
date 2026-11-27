-- Rejestr pracowników: a change of a few fields of one worker's payload, atomic, without overwriting the rest.
-- Apply once against the shared TD CONSULTING GROUP project.
--
-- Before: every page read the whole payload, changed it in the browser and wrote the whole object back, so a date
-- written meanwhile (the scans' automatic dates, the "Wpisz do Rejestru" button, another person) could be lost.
-- Now the pages send only the fields the person changed, with the values they saw when the record was loaded:
--   p_zmiany      {key: new value}; a JSON null removes the key
--   p_oczekiwane  {key: value as loaded} (null = the key was missing); when any of them is different now, nothing
--                 is written and the current values come back as `konflikt` — the page asks the person
-- Answer: {ok: true, id, payload} | {ok: false, powod: 'konflikt', konflikt: {key: current value}}
--         | {ok: false, powod: 'brak'} (no such record, or not visible) | {ok: false, powod: 'odmowa'} (no right to change)
--
-- SECURITY INVOKER: the caller's row level security decides, exactly as for a direct update
-- (zz_update_portal: section kadry and portal_moze('kadry.dane.edycja')); the service role (functions) bypasses it
-- as before. Non-payload columns are not touched.

create or replace function public.zatrudnienie_payload_zmien(p_id uuid, p_zmiany jsonb, p_oczekiwane jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_teraz jsonb;
  v_nowy jsonb;
  v_konflikt jsonb;
  v_ocz jsonb := coalesce(p_oczekiwane, '{}'::jsonb);
begin
  if p_id is null or jsonb_typeof(p_zmiany) is distinct from 'object' or p_zmiany = '{}'::jsonb
     or jsonb_typeof(v_ocz) <> 'object' then
    raise exception 'zatrudnienie_payload_zmien: nieprawidłowe zmiany' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_object_keys(p_zmiany)) > 200
     or exists (select 1 from jsonb_object_keys(p_zmiany) k where k !~ '^[A-Za-z_][A-Za-z0-9_]{0,63}$') then
    raise exception 'zatrudnienie_payload_zmien: nieprawidłowe pola' using errcode = '22023';
  end if;

  -- the row is locked first: a second change of the same record waits here and then sees the committed values
  -- (FOR UPDATE needs the caller's update policy as well, so a read-only account gets no row)
  select z.payload into v_teraz from public.zatrudnienie_zgloszenia z where z.id = p_id for update;
  if not found then
    if exists (select 1 from public.zatrudnienie_zgloszenia z where z.id = p_id) then
      return jsonb_build_object('ok', false, 'powod', 'odmowa');
    end if;
    return jsonb_build_object('ok', false, 'powod', 'brak');
  end if;

  -- a missing key and a JSON null are the same; anything else must be exactly what the page loaded
  select coalesce(jsonb_object_agg(e.key, coalesce(v_teraz -> e.key, 'null'::jsonb)), '{}'::jsonb) into v_konflikt
    from jsonb_each(v_ocz) e
   where nullif(v_teraz -> e.key, 'null'::jsonb) is distinct from nullif(e.value, 'null'::jsonb);
  if v_konflikt <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'powod', 'konflikt', 'konflikt', v_konflikt);
  end if;

  update public.zatrudnienie_zgloszenia z
     set payload = (coalesce(z.payload, '{}'::jsonb) || (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(p_zmiany) e where e.value <> 'null'::jsonb))
                   - coalesce((select array_agg(e.key) from jsonb_each(p_zmiany) e where e.value = 'null'::jsonb), '{}'::text[])
   where z.id = p_id
  returning z.payload into v_nowy;
  if v_nowy is null then
    return jsonb_build_object('ok', false, 'powod', 'odmowa');
  end if;
  return jsonb_build_object('ok', true, 'id', p_id, 'payload', v_nowy);
end $$;

revoke all on function public.zatrudnienie_payload_zmien(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.zatrudnienie_payload_zmien(uuid, jsonb, jsonb) to authenticated, service_role;
