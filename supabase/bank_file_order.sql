-- Bank Milan क्र. in the PNB file's own order (7 Dec 2026). Run once in the Supabase SQL Editor.
-- Every PNB CSV upload writes each credit's place in the file here; क्र. counts in that order.
alter table public.bank_credits add column if not exists file_pos integer;

create or replace function public.set_bank_file_pos(p jsonb) returns integer
language sql as $$
  with x as (select e->>'key' as k, (e->>'pos')::int as pos from jsonb_array_elements(p) e),
  u as (update public.bank_credits b set file_pos = x.pos from x where b.key = x.k and b.file_pos is distinct from x.pos returning 1)
  select count(*)::int from u;
$$;
revoke all on function public.set_bank_file_pos(jsonb) from public, anon, authenticated;
