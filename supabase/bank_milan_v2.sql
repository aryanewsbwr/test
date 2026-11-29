-- Run ONCE in the Supabase SQL Editor (Bank Milan step 2, 29 Nov 2026).
-- rejected_id: a suggested customer that was marked wrong (✗ गलत); that customer is not suggested again for this credit.
alter table public.bank_credits add column if not exists rejected_id integer;
