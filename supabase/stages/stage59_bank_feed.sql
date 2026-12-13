-- Stage 59: bank feed. Card purchases from the business Bank of America account come in through Stripe
-- Financial Connections (read-only: Stripe shares the transactions, nothing can be moved or paid with this).
--
-- bank_accounts:     each account linked in Foreman (Expenses > Bank feed > Connect).
-- bank_transactions: money going out of those accounts. A charge that matches a rule becomes an expense on its own;
--                    everything else waits on the Expenses page to be added, linked to an expense already typed in,
--                    or ignored.
-- bank_rules:        "anything with SITEONE in it = SiteOne, Supplies" (or "always ignore"). Foreman learns these
--                    when someone ticks "Always do this" while adding or ignoring a charge.
-- business.bank_auto: switch for recording rule matches on their own (on by default).
-- business.bank_customer: the Stripe customer that holds the business's own linked accounts.
-- Safe to run more than once.

create table if not exists public.bank_accounts (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  stripe_account text unique not null,           -- fca_...
  institution    text not null default '',
  name           text not null default '',
  last4          text not null default '',
  subcategory    text not null default '',       -- checking, credit_card, savings...
  status         text not null default 'active' check (status in ('active','removed')),
  import_from    date not null default ((now() at time zone 'America/New_York')::date),
  last_sync_at   timestamptz,
  last_error     text not null default ''
);

create table if not exists public.bank_transactions (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  stripe_txn  text unique not null,              -- fctxn_...
  account_id  uuid not null references public.bank_accounts(id) on delete cascade,
  txn_date    date not null,
  amount      numeric(12,2) not null,            -- money OUT, in dollars (always positive here)
  description text not null default '',
  bank_status text not null default 'posted' check (bank_status in ('pending','posted','void')),
  status      text not null default 'review' check (status in ('review','recorded','linked','ignored')),
  expense_id  uuid references public.expenses(id) on delete set null,
  rule_id     uuid,
  reason      text not null default ''
);
create index if not exists bank_transactions_status_idx on public.bank_transactions (status, txn_date desc);

create table if not exists public.bank_rules (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  match      text not null,                      -- lower-case words looked for in the bank description
  action     text not null default 'record' check (action in ('record','ignore')),
  vendor     text not null default '',
  category   text not null default '',
  note       text not null default '',
  created_by text not null default ''
);

alter table public.business add column if not exists bank_auto boolean not null default true;
alter table public.business add column if not exists bank_customer text;

alter table public.bank_accounts enable row level security;
alter table public.bank_transactions enable row level security;
alter table public.bank_rules enable row level security;
drop policy if exists "staff all bank_accounts" on public.bank_accounts;
create policy "staff all bank_accounts" on public.bank_accounts for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff all bank_transactions" on public.bank_transactions;
create policy "staff all bank_transactions" on public.bank_transactions for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff all bank_rules" on public.bank_rules;
create policy "staff all bank_rules" on public.bank_rules for all to authenticated using (public.is_staff()) with check (public.is_staff());

comment on table public.bank_accounts is 'CRM › Expenses: bank accounts linked through Stripe for the bank feed.';
comment on table public.bank_transactions is 'CRM › Expenses: card purchases and other money out from the bank feed, waiting or recorded as expenses.';
comment on table public.bank_rules is 'CRM › Expenses: bank feed rules (vendor and category for a description, or always ignore).';
notify pgrst, 'reload schema';
