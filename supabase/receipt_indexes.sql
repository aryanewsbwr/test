-- Receipt screen speed (2 Dec 2026). Run once in Supabase > SQL Editor; safe to run again.
-- Picking a customer reads that customer's bills, bill lines and receipts. Without an index the database
-- reads the WHOLE year's table for each one, which gets slower every day as the year fills up.
-- An index is only a lookup list: it changes no data.

create index if not exists billno20262027_customer_idx  on public.billno20262027  (customer_id);
create index if not exists bill20262027_customer_idx    on public.bill20262027    (customer_id);
create index if not exists receipt20262027_customer_idx on public.receipt20262027 (customer_id);
-- The next system receipt number (highest Recp No) on every Apply
create index if not exists receipt20262027_recp_no_idx  on public.receipt20262027 (recp_no);

-- To see which indexes the tables have now:
-- select tablename, indexname from pg_indexes where tablename in ('billno20262027','bill20262027','receipt20262027') order by 1;
