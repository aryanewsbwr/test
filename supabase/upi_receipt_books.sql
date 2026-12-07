-- Run ONCE in Supabase > SQL Editor (7 Dec 2026). Safe to run again.
-- Bank Milan UPI receipts used only the book 60001-60600 (fixed in the old make_upi_receipts), so a new
-- book allotted to "dukan" (60601-60900) was never used: "UPI रसीद बुक 60001-60600 भर गई".
-- This version takes the UPI books from the website (the books allotted to dukan in Receipt Allotment that
-- start at 60001 or higher). It takes the next unused number; when a book is full it goes on to the next
-- allotted book. Everything else is as before: one transaction, logged, undo the same day.

create or replace function public.make_upi_receipts_books(p_table text, p_rows jsonb, p_batch text, p_user text, p_today text, p_books jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb; v_manual int; v_next int; v_recp bigint; v_id bigint; v_n int; v_out jsonb := '[]'::jsonb; v_ids int[];
begin
  if p_table !~ '^receipt[0-9]{8}$' then raise exception 'bad receipt table %', p_table; end if;
  if jsonb_typeof(p_books) <> 'array' or jsonb_array_length(p_books) = 0 then
    raise exception 'dukan को कोई UPI रसीद बुक (60001 या ऊपर) नहीं दी गई — Receipt Allotment में बुक दें';
  end if;
  -- One batch at a time, and no other receipt saved while the numbers are taken
  perform pg_advisory_xact_lock(hashtext('upi_receipts'));
  execute format('lock table %I in share row exclusive mode', p_table);

  select array_agg(distinct (x->>'customer_id')::int) into v_ids from jsonb_array_elements(p_rows) x;
  execute format('insert into upi_receipt_backup (batch_id, row) select $1, to_jsonb(t) from %I t where customer_id = any($2)', p_table)
    using p_batch, v_ids;

  -- The highest number used so far inside the UPI books: in receipts and in the bank register
  execute format($q$select coalesce(max(n), 0) from (
      select substring(remarks from '"(?:manual_rep_no|mal_rep_no)"\s*:\s*"?([0-9]{4,6})')::int as n from %I where remarks like '%%rep_no%%'
      union all
      select receipt_no::int from bank_credits where receipt_no ~ '^[0-9]{4,6}$'
    ) s where exists (select 1 from jsonb_array_elements($1) b where s.n between (b->>0)::int and (b->>1)::int)$q$, p_table)
    using p_books into v_manual;
  execute format('select coalesce(max(recp_no), 0) from %I', p_table) into v_recp;

  for r in select * from jsonb_array_elements(p_rows) loop
    -- The next number after the last one used, inside one of the books (the next book when one is full)
    select min(g) into v_next from (
      select greatest((b->>0)::int, v_manual + 1) as g, (b->>1)::int as hi from jsonb_array_elements(p_books) b
    ) s where g <= hi;
    if v_next is null then raise exception 'UPI रसीद बुक भर गई (आखिरी नं. %) — dukan को नई बुक दें (Receipt Allotment)', v_manual; end if;
    v_manual := v_next;
    v_recp := v_recp + 1;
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

revoke all on function public.make_upi_receipts_books(text, jsonb, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.make_upi_receipts_books(text, jsonb, text, text, text, jsonb) to service_role;
