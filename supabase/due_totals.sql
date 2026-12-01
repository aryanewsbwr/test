-- Due list speed-up (1 Dec 2026). Run once in Supabase > SQL Editor.
-- A READ-ONLY calculator: it adds up each customer's year (opening dues, bill lines minus discount,
-- delivery, receipts, less) at the moment it is asked. It stores nothing and changes nothing, so it
-- can never go out of date. The year is an input, so it keeps working after Balance Forward.
-- If it is missing or fails, the website goes back to adding up by itself (the old, slower way).

create or replace function public.due_totals(p_suffix text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if p_suffix !~ '^[0-9]{8}$' then raise exception 'bad year %', p_suffix; end if;
  execute format($q$
    select coalesce(jsonb_agg(jsonb_build_array(customer_id, dues, bill, delivery, receipt, less) order by customer_id), '[]'::jsonb)
    from (
      select x.customer_id::bigint as customer_id,
             sum(x.dues)::float8 as dues, sum(x.bill)::float8 as bill, sum(x.delivery)::float8 as delivery,
             sum(x.receipt)::float8 as receipt, sum(x.less)::float8 as less
      from (
        -- the Dues row is the opening due; every other month's Dis_Amt comes off the bills
        select customer_id,
               case when lower(left(btrim(coalesce(month::text, '')), 3)) = 'due' then coalesce(due_amt, 0)::numeric else 0 end as dues,
               case when lower(left(btrim(coalesce(month::text, '')), 3)) = 'due' then 0 else -coalesce(dis_amt, 0)::numeric end as bill,
               0::numeric as delivery, 0::numeric as receipt, 0::numeric as less
          from %1$I
        union all select customer_id, 0, coalesce(total_amt, 0)::numeric, 0, 0, 0 from %2$I
        union all select customer_id, 0, 0, coalesce(dely, 0)::numeric, 0, 0 from %3$I
        union all select customer_id, 0, 0, 0, coalesce(mal_recp_amt, 0)::numeric, coalesce(less_amt, 0)::numeric from %4$I
      ) x
      where x.customer_id is not null
      group by x.customer_id
    ) t
  $q$, 'billno' || p_suffix, 'bill' || p_suffix, 'billdel' || p_suffix, 'receipt' || p_suffix) into v;
  return v;
end $$;

revoke all on function public.due_totals(text) from public, anon, authenticated;
grant execute on function public.due_totals(text) to service_role;
