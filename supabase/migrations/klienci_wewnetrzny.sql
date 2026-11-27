-- Baza klientów: internal entities. The office's own firm (TD CONSULTING GROUP sp. z o.o., NIP 7831916366) is kept
-- in the clients base so that HR (Rejestr, Kontrola, deadlines, Akta osobowe, scans, Komplet, Import) and accounting
-- (month closing, statutory dates, VAT tools) cover it like any client — owner's decision of 2026-11-27 — while
-- everything that is "client business" leaves it out: lists and counts of clients, mailings (Rozsyłki, SMS, Telegram
-- broadcasts), the contracts generator, Telegram groups and their audit, client accounts, the contracts audit.
--   * klienci_baza.wewnetrzny: set by an administrator in the client's card (function klienci-baza, action
--     `wewnetrzny`); the sync from portal_klienci never sends this column, so it survives syncs and edits.
--   * klienci_obsluga: two columns more at the end; an internal entity counts as served in both scopes
--     (the office keeps its own books and its own staff files even if the carers' fields are left empty).
alter table public.klienci_baza add column if not exists wewnetrzny boolean not null default false;
update public.klienci_baza set wewnetrzny = true where id = '7831916366' and not wewnetrzny;

-- the view reads the new column as the portal session (security_invoker): a yes/no, no personal data
grant select (wewnetrzny) on public.klienci_baza to authenticated;

create or replace view public.klienci_obsluga with (security_invoker = true) as
  select id, nip, nazwa, status, obsluga_od, koniec_od, w_arkuszu,
         not (status = 'zakonczony' and koniec_od <= current_date) as obslugiwany,
         wewnetrzny or coalesce(btrim(opiekun), '') <> '' as zakres_ksiegowosc,
         wewnetrzny or coalesce(btrim(kadrowy), '') <> '' as zakres_kadry,
         wewnetrzny
    from public.klienci_baza;
revoke all on public.klienci_obsluga from anon, authenticated;
grant select on public.klienci_obsluga to authenticated;

-- the switch with its trace in the history of the client's data (one transaction)
create or replace function public.klienci_ustaw_wewnetrzny(p_id text, p_wartosc boolean, p_kto text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_bylo boolean;
begin
  select wewnetrzny into v_bylo from public.klienci_baza where id = p_id for update;
  if not found then raise exception 'nie ma takiego klienta'; end if;
  if v_bylo = p_wartosc then return p_wartosc; end if;
  update public.klienci_baza set wewnetrzny = p_wartosc where id = p_id;
  insert into public.klienci_zmiany (klient, kto, akcja, zmiany)
    values (p_id, p_kto, 'edycja', jsonb_build_array(jsonb_build_object('pole', 'podmiot wewnętrzny (biuro)', 'bylo', case when v_bylo then 'tak' else 'nie' end, 'jest', case when p_wartosc then 'tak' else 'nie' end)));
  return p_wartosc;
end $$;
revoke all on function public.klienci_ustaw_wewnetrzny(text, boolean, text) from public, anon, authenticated;
grant execute on function public.klienci_ustaw_wewnetrzny(text, boolean, text) to service_role;
