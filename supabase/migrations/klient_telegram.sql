-- Client profile opened from a Telegram Mini App (page /tg/, action login_tg of the `klient` function).
-- Who may open which firm: one row per Telegram user and firm. The rows are written by the notification
-- bot (td-accounting-bot) from its own subscriptions — the person pressed "Subskrybuj" in the firm's group
-- and chose a role. A subscription alone opens nothing: the role is the person's own word, so the office
-- confirms each person (`potwierdzony`) before any data of the firm is shown. The bot never sends that
-- column, so its upserts do not change a confirmation.
create table if not exists public.klient_tg_dostep (
  tg_user_id      bigint not null,
  nip             text not null check (nip ~ '^\d{10}$'),
  rola            text not null default 'employee' check (rola in ('owner', 'director', 'employee')),
  aktywny         boolean not null default true,      -- false: unsubscribed, blocked the bot or revoked
  potwierdzony    boolean not null default false,     -- the office confirmed: this person may see the firm
  potwierdzil     text,
  potwierdzono_at timestamptz,
  imie            text,
  username        text,
  jezyk           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (tg_user_id, nip)
);
create index if not exists klient_tg_dostep_nip on public.klient_tg_dostep (nip);
alter table public.klient_tg_dostep enable row level security;
revoke all on public.klient_tg_dostep from anon, authenticated;

-- an account opened from Telegram: no password, the "e-mail" is a placeholder (tg-<id>@telegram.invalid)
alter table public.klient_konta add column if not exists tg_user_id bigint unique;
-- its sessions are short (the page signs in again each time it is opened)
alter table public.klient_sesje add column if not exists tg boolean not null default false;
