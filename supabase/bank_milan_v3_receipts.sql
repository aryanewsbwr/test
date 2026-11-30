-- Run ONCE in the Supabase SQL Editor (Bank Milan auto receipts, spec v2, 30 Nov 2026).
-- Makes nothing by itself: UPI receipts stay with Himanshu (setting 'claude') until it is switched to 'app'.

-- Every receipt made by the website, so each one can be traced and a batch undone the same day
create table if not exists public.upi_receipt_log (
  id             bigserial primary key,
  batch_id       text not null,
  bank_key       text not null,
  customer_id    integer not null,
  amount         numeric(12,2) not null,
  manual_rep_no  text not null,
  recp_no        bigint not null,
  receipt_row_id bigint,
  bill_id        integer,
  month          text,
  made_by        text,
  made_at        timestamptz not null default now(),
  undone_at      timestamptz,
  undone_by      text
);
create index if not exists upi_receipt_log_batch on public.upi_receipt_log (batch_id);

-- Before each batch: a copy of the receipts of the customers in it
create table if not exists public.upi_receipt_backup (
  id        bigserial primary key,
  batch_id  text not null,
  made_at   timestamptz not null default now(),
  row       jsonb not null
);

-- Who makes UPI receipts: 'claude' (Himanshu, as now) or 'app' (the website). Only one side, ever.
create table if not exists public.bank_milan_settings (
  key     text primary key,
  value   text not null,
  set_by  text,
  set_at  timestamptz not null default now()
);
insert into public.bank_milan_settings (key, value, set_by) values ('upi_receipts', 'claude', 'setup') on conflict (key) do nothing;

alter table public.upi_receipt_log enable row level security;
alter table public.upi_receipt_backup enable row level security;
alter table public.bank_milan_settings enable row level security;
revoke all on public.upi_receipt_log, public.upi_receipt_backup, public.bank_milan_settings from anon, authenticated;

-- Makes all the receipts of one batch in ONE transaction: any error and nothing is saved.
-- p_rows: [{ key, customer_id, amount, bill_id, month, year, remarks }] already checked by the website.
create or replace function public.make_upi_receipts(p_table text, p_rows jsonb, p_batch text, p_user text, p_today text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb; v_manual int; v_recp bigint; v_id bigint; v_n int; v_out jsonb := '[]'::jsonb; v_ids int[];
begin
  if p_table !~ '^receipt[0-9]{8}$' then raise exception 'bad receipt table %', p_table; end if;
  -- One batch at a time, and no other receipt saved while the numbers are taken
  perform pg_advisory_xact_lock(hashtext('upi_receipts'));
  execute format('lock table %I in share row exclusive mode', p_table);

  select array_agg(distinct (x->>'customer_id')::int) into v_ids from jsonb_array_elements(p_rows) x;
  execute format('insert into upi_receipt_backup (batch_id, row) select $1, to_jsonb(t) from %I t where customer_id = any($2)', p_table)
    using p_batch, v_ids;

  -- The highest number of the UPI book 60001-60600 used so far: in receipts and in the bank register
  execute format($q$select coalesce(max(n), 60000) from (
      select substring(remarks from '"(?:manual_rep_no|mal_rep_no)"\s*:\s*"?(6[0-9]{4})')::int as n from %I where remarks like '%%6____%%'
      union all
      select receipt_no::int from bank_credits where receipt_no ~ '^6[0-9]{4}$'
    ) s where n between 60001 and 60600$q$, p_table) into v_manual;
  execute format('select coalesce(max(recp_no), 0) from %I', p_table) into v_recp;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_manual := v_manual + 1;
    v_recp := v_recp + 1;
    if v_manual > 60600 then raise exception 'UPI रसीद बुक 60001-60600 भर गई — नई बुक चाहिए'; end if;
    execute format('insert into %I (recp_no, recp_date, customer_id, bill_amt, less_amt, mal_recp_amt, month, year, remarks)
                    values ($1, $2, $3, $4, 0, $4, $5, $6, $7) returning id', p_table)
      into v_id
      using v_recp, p_today, (r->>'customer_id')::int, (r->>'amount')::numeric, r->>'month', r->>'year',
            ((r->'remarks') || jsonb_build_object('manual_rep_no', v_manual::text, 'batch', p_batch))::text;
    update bank_credits set receipt_no = v_manual::text, hawker = 'duka', updated_at = now(), updated_by = p_user
      where key = r->>'key' and receipt_no is null and status = 'ok';
    get diagnostics v_n = row_count;
    if v_n <> 1 then raise exception 'जमा % बदल गई (रसीद नं. पहले से है या पक्की नहीं) — कोई रसीद नहीं बनी', r->>'key'; end if;
    insert into upi_receipt_log (batch_id, bank_key, customer_id, amount, manual_rep_no, recp_no, receipt_row_id, bill_id, month, made_by)
      values (p_batch, r->>'key', (r->>'customer_id')::int, (r->>'amount')::numeric, v_manual::text, v_recp, v_id,
              nullif(r->>'bill_id', '')::int, r->>'month', p_user);
    v_out := v_out || jsonb_build_object('key', r->>'key', 'customer_id', (r->>'customer_id')::int, 'amount', (r->>'amount')::numeric,
                                         'receipt_no', v_manual::text, 'recp_no', v_recp, 'month', r->>'month');
  end loop;
  return v_out;
end $$;

-- Undo a batch, the same day only: its receipts are deleted and the bank rows get their receipt box back
create or replace function public.undo_upi_batch(p_table text, p_batch text, p_user text)
returns integer language plpgsql security definer set search_path = public as $$
declare l record; v_n int := 0;
begin
  if p_table !~ '^receipt[0-9]{8}$' then raise exception 'bad receipt table %', p_table; end if;
  perform pg_advisory_xact_lock(hashtext('upi_receipts'));
  for l in select * from upi_receipt_log where batch_id = p_batch and undone_at is null loop
    if (l.made_at at time zone 'Asia/Kolkata')::date <> (now() at time zone 'Asia/Kolkata')::date then
      raise exception 'यह बैच आज का नहीं है — सिर्फ़ उसी दिन वापस हो सकता है';
    end if;
    execute format('delete from %I where id = $1 and customer_id = $2', p_table) using l.receipt_row_id, l.customer_id;
    update bank_credits set receipt_no = null, updated_at = now(), updated_by = p_user where key = l.bank_key and receipt_no = l.manual_rep_no;
    update upi_receipt_log set undone_at = now(), undone_by = p_user where id = l.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

revoke all on function public.make_upi_receipts(text, jsonb, text, text, text) from public, anon, authenticated;
revoke all on function public.undo_upi_batch(text, text, text) from public, anon, authenticated;
