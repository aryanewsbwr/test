import { compactRows } from '@/lib/compactRows';
import { isWarmCall, warmReply } from '@/lib/warm';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { cleanOrTransliterateHindi, storedHindiName } from '@/lib/transliteration';
import { nextId } from '@/lib/publicationsData';
import { currentUser, refuseWithout } from '@/lib/auth';
import { isClosedCustomer, wantsClosed } from '@/lib/closedCustomer';
import { rankCustomers } from '@/lib/customerRank';
import { fySuffix, fyStartYear } from '@/lib/financialYear';
import { refreshBalances } from '@/lib/refreshBalances';
import { balancesFor } from '@/lib/mobile';
import { normalizePhones } from '@/lib/phoneNumbers';

const round2 = (n: number) => Math.round(n * 100) / 100;
const isDues = (m: any) => String(m ?? '').trim().toLowerCase().startsWith('due');

// पिछला बकाया (Customer Master's Due Amt., 8 Dec 2026): a customer's old balance is this year's "Dues" row
// in billno, as Balance Forward writes it (the Receipt screen, bills and reports read it from there).
async function readOpeningDue(customerId: number) {
  const { data, error } = await supabase.from(`billno${fySuffix()}`).select('bill_id, month, due_amt').eq('customer_id', customerId);
  if (error) throw new Error(`Could not read the old balance: ${error.message}`);
  const rows = (data || []).filter((r: any) => isDues(r.month));
  return { rows, amount: round2(rows.reduce((s: number, r: any) => s + (Number(r.due_amt) || 0), 0)) };
}

/** Sets the customer's old balance for this year: the Dues row is changed, or added (next Dues bill no.) */
async function saveOpeningDue(customerId: number, regionId: number, amount: number): Promise<boolean> {
  const fy = fySuffix();
  const table = `billno${fy}`;
  const { rows, amount: now } = await readOpeningDue(customerId);
  if (Math.abs(now - amount) < 0.005) return false;
  if (rows.length) {
    // One Dues row carries the amount; any other Dues row of this customer goes to 0
    const [first, ...others] = rows;
    const { error } = await supabase.from(table).update({ due_amt: amount }).eq('bill_id', first.bill_id).eq('customer_id', customerId);
    if (error) throw new Error(`Old balance not saved: ${error.message}`);
    for (const o of others) await supabase.from(table).update({ due_amt: 0 }).eq('bill_id', o.bill_id).eq('customer_id', customerId);
  } else {
    // The next bill no. of this year's table (Balance Forward numbered the Dues rows 1, 2, 3 ... and the
    // monthly bills carry on after them, so the next free number is after the highest of all)
    let saved = false;
    for (let tries = 0; tries < 5 && !saved; tries++) {
      const { data: top, error: topErr } = await supabase.from(table).select('bill_id').order('bill_id', { ascending: false }).limit(1);
      if (topErr) throw new Error(topErr.message);
      const id = (Number(top?.[0]?.bill_id) || 0) + 1;
      const { error } = await supabase.from(table).insert([{ bill_id: id, customer_id: customerId, region_id: regionId, due_amt: amount, month: 'Dues', year: String(fyStartYear()) }]);
      if (!error) saved = true;
      else if (!/duplicate|unique/i.test(error.message)) throw new Error(`Old balance not saved: ${error.message}`);
    }
    if (!saved) throw new Error('पिछला बकाया सेव नहीं हुआ (बिल नंबर नहीं मिला), फिर से Save करें');
    const check = await readOpeningDue(customerId);
    if (Math.abs(check.amount - amount) >= 0.005) throw new Error('पिछला बकाया सेव नहीं हुआ, फिर से Save करें');
  }
  // Later bills' Balance from the ledger, and the customer's balance (cbal is minus when owed)
  await refreshBalances(supabase, fy, customerId, ['Dues']);
  const bal = (await balancesFor([customerId])).get(customerId) || 0;
  await supabase.from('customer').update({ due_amount: bal, cbal: -bal }).eq('customer_id', customerId);
  return true;
}

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (isWarmCall(request)) return warmReply(); // keep-awake, no data (lib/warm)
  try {
    const { searchParams } = new URL(request.url);
    // ?opening_due=<id>: this year's पिछला बकाया (the Dues row), for Customer Master's Due Amt.
    const openingFor = Number(searchParams.get('opening_due')) || 0;
    if (openingFor) {
      const o = await readOpeningDue(openingFor);
      return NextResponse.json({ customer_id: openingFor, opening_due: o.amount, has_row: o.rows.length > 0 });
    }
    const search = (searchParams.get('search') || '').trim();
    const page = parseInt(searchParams.get('page') || '1', 10);
    const limit = parseInt(searchParams.get('limit') || '50', 10);
    const regionId = searchParams.get('region_id');
    const order = (searchParams.get('order') || (search ? 'asc' : 'desc')).toLowerCase();
    const isAscending = order === 'asc';
    // Pick lists (open=1) leave closed Z customers out, unless a number or z... is typed; a few extra rows are read to make up for them
    const openOnly = searchParams.get('open') === '1' && !!search && !wantsClosed(search);

    // Every customer, for screens that search the whole list as you type. The database
    // returns 1,000 rows per request, so this reads page by page.
    if (searchParams.get('all') === 'true') {
      // Only the columns the screens use, and the pages read 8 at a time instead of one after another
      // (25 pages in a row took ~2.5 s)
      const cols = 'customer_id, name_eng, add1, add2, hindi_add, phone, priority, region_id, cbal, dueamount, due_amount, govt_supply, name_hindi, name_hindi_unicode';
      const { count, error: countError } = await supabase.from('customer').select('customer_id', { count: 'exact', head: true });
      if (countError) throw new Error(`Could not read customers: ${countError.message}`);
      const page = async (start: number) => {
        const { data, error } = await supabase.from('customer').select(cols).order('customer_id', { ascending: true }).range(start, start + 999);
        if (error) throw new Error(`Could not read customers: ${error.message}`);
        return data || [];
      };
      const starts = Array.from({ length: Math.ceil((count || 0) / 1000) }, (_, i) => i * 1000);
      const rows: any[] = [];
      for (let i = 0; i < starts.length; i += 8) for (const part of await Promise.all(starts.slice(i, i + 8).map(page))) rows.push(...part);
      // Customers added while reading land past the counted pages
      for (let start = starts.length * 1000; ; start += 1000) {
        const part = await page(start);
        rows.push(...part);
        if (part.length < 1000) break;
      }
      const customers = rows.map(c => {
        const { customer_id, name_eng, add1, add2, hindi_add, phone, priority, region_id, cbal, dueamount, due_amount, govt_supply } = c;
        return {
          customer_id, name_eng, add1, add2, hindi_add, phone, priority, region_id, cbal, dueamount, due_amount, govt_supply,
          name_hindi: cleanOrTransliterateHindi(storedHindiName(c), name_eng)
        };
      });
      // compact=1: column names once and plain rows, a much smaller download
      if (searchParams.get('compact') === '1') {
        const cols = ['customer_id', 'name_eng', 'add1', 'add2', 'hindi_add', 'phone', 'priority', 'region_id', 'cbal', 'dueamount', 'due_amount', 'govt_supply', 'name_hindi'];
        return NextResponse.json({ source: 'supabase', total: customers.length, ...compactRows(customers, cols) });
      }
      return NextResponse.json({ source: 'supabase', total: customers.length, customers });
    }

    const from = (page - 1) * limit;
    const to = from + limit - 1;
    const decode = (c: any) => ({
      ...c,
      name_hindi: cleanOrTransliterateHindi(storedHindiName(c), c.name_eng),
      hindi_add: cleanOrTransliterateHindi(c.hindi_add, c.add1 || '')
    });

    // A search (first page): names matched separately and put first, so a name holding the typed text is
    // never pushed out by phone numbers that also hold it ("202": 108 matches, most in phone numbers, cut
    // to 50 by customer number, left out "Ajay Rajput 202"). Order: the exact customer no., then names where
    // the text starts earliest, then the same Pr. no. (Pr. repeats in every region: about 40 customers have
    // Pr. 202, so they come after the names), then phone numbers.
    if (search && page === 1) {
      const numeric = /^\d+$/.test(search);
      const like = `%${search.replace(/[%_,()]/g, ' ')}%`;
      const inRegion = (q: any) => (regionId && regionId !== 'all' ? q.eq('region_id', parseInt(regionId, 10)) : q);
      const NAME_CAP = 500;
      const [exact, names, phones, samePr] = await Promise.all([
        numeric ? inRegion(supabase.from('customer').select('*').eq('customer_id', Number(search))).limit(1) : Promise.resolve({ data: [], error: null }),
        inRegion(supabase.from('customer').select('*').or(`name_eng.ilike.${like},name_hindi.ilike.${like}`)).limit(NAME_CAP),
        numeric ? inRegion(supabase.from('customer').select('*').ilike('phone', like)).limit(limit * 2) : Promise.resolve({ data: [], error: null }),
        numeric ? inRegion(supabase.from('customer').select('*').eq('priority', Number(search))).order('customer_id').limit(200) : Promise.resolve({ data: [], error: null })
      ]);
      for (const r of [exact, names, phones, samePr] as any[]) if (r.error) throw new Error(`Could not read customers: ${r.error.message}`);
      // Names are ranked by where the text starts; a name match that is also the exact customer no. is listed once
      const rankedNames = rankCustomers(((names as any).data || []).map((c: any) => ({ ...c, priority: null })), search, NAME_CAP)
        .map((c: any) => ((names as any).data || []).find((x: any) => x.customer_id === c.customer_id));
      const seen = new Set<number>();
      const merged: any[] = [];
      for (const c of [...((exact as any).data || []), ...rankedNames, ...((samePr as any).data || []), ...((phones as any).data || [])]) {
        if (seen.has(Number(c.customer_id))) continue;
        seen.add(Number(c.customer_id));
        merged.push(c);
      }
      const kept = merged.filter(c => !openOnly || !isClosedCustomer(c.name_eng));
      return NextResponse.json({
        source: 'supabase',
        total: kept.length,
        page,
        limit,
        totalPages: Math.ceil(kept.length / limit),
        customers: kept.slice(0, limit).map(decode)
      });
    }

    // 1. Try Live Supabase Query
    let query = supabase
      .from('customer')
      .select('*', { count: 'exact' });

    if (search) {
      if (/^\d+$/.test(search)) {
        query = query.or(`customer_id.eq.${search},priority.eq.${search},name_eng.ilike.%${search}%,phone.ilike.%${search}%`);
      } else {
        query = query.or(`name_eng.ilike.%${search}%,name_hindi.ilike.%${search}%`);
      }
    }

    if (regionId && regionId !== 'all') {
      query = query.eq('region_id', parseInt(regionId, 10));
    }

    query = query.order('customer_id', { ascending: isAscending }).range(from, openOnly ? to + limit : to);

    const { data, count, error } = await query;
    if (error) throw new Error(`Could not read customers: ${error.message}`);

    const decodedCustomers = (data || []).filter(c => !openOnly || !isClosedCustomer(c.name_eng)).slice(0, limit).map(decode);

    return NextResponse.json({
      source: 'supabase',
      total: count || 0,
      page,
      limit,
      totalPages: Math.ceil((count || 0) / limit),
      customers: decodedCustomers
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

// Save / Update Customer in Supabase and Local Cache
export async function POST(request: NextRequest) {
  const refused = await refuseWithout(request, 'can_access_master');
  if (refused) return refused;
  try {
    const body = await request.json();
    const { customer_id, name_eng, name_hindi, add1, hindi_add, phone: typedPhone, region_id = 1, security_deposit = 0, dueamount = 0, priority = 1, opening_due, ...rest } = body;

    if (!name_eng || !name_eng.trim()) {
      return NextResponse.json({ error: 'Customer English Name is required' }, { status: 400 });
    }

    const hindi = cleanOrTransliterateHindi(name_hindi, name_eng);
    const hindiAddress = cleanOrTransliterateHindi(hindi_add, add1 || '');

    // An existing customer is updated in place. Checking the database, not a copy, keeps an
    // edit from turning into a second customer with the same name.
    let finalId = customer_id ? parseInt(customer_id, 10) : 0;
    let oldPhone = '';
    if (finalId > 0) {
      const { data: found, error: findErr } = await supabase.from('customer').select('customer_id, phone').eq('customer_id', finalId);
      if (findErr) throw new Error(`Could not read customers: ${findErr.message}`);
      if (!found?.length) finalId = 0;
      else oldPhone = String(found[0].phone || '').trim();
    }
    const isUpdate = finalId > 0;
    if (!isUpdate) finalId = await nextId('customer', 'customer_id');

    const cleanSecDep = isNaN(Number(security_deposit)) ? 0 : Number(security_deposit);
    // Stored as 91 + 10 digits, as Mobile Numbers saves it (WhatsApp sending needs that form); a number
    // that is not a valid mobile is kept as typed
    const phone = normalizePhones(String(typedPhone ?? '')) ?? String(typedPhone ?? '').trim();

    const record = {
      customer_id: finalId,
      name_eng: name_eng.trim(),
      name_hindi: hindi,
      add1: add1 || '',
      hindi_add: hindiAddress,
      phone: phone || '',
      region_id: parseInt(region_id, 10) || 1,
      security_deposit: cleanSecDep,
      dueamount: Number(dueamount || 0),
      priority: Number(priority || 1),
      cbal: Number(dueamount || 0),
      ...rest
    };

    const supabaseCustomerRecord = {
      customer_id: finalId,
      name_eng: name_eng.trim(),
      name_hindi: hindi,
      add1: add1 || '',
      hindi_add: hindiAddress,
      phone: phone || '',
      priority: Number(priority || 1),
      region_id: parseInt(region_id, 10) || 1,
      security_deposit: cleanSecDep
    };
    const { error: sbErr } = isUpdate
      ? await supabase.from('customer').update(supabaseCustomerRecord).eq('customer_id', finalId)
      : await supabase.from('customer').insert([supabaseCustomerRecord]);
    if (sbErr) throw new Error(`Could not save customer: ${sbErr.message}`);

    // The corrected column is what bills print, so an edit must reach it. Separate from the save
    // above, so a database without this column yet still saves the customer.
    const { error: hindiErr } = await supabase.from('customer').update({ name_hindi_unicode: hindi }).eq('customer_id', finalId);
    if (hindiErr) console.warn('Corrected Hindi name not saved:', hindiErr.message);

    // A number changed here belongs in Numbers > History too. The customer is already saved,
    // so a failure here (History not set up yet) must not report the save as failed.
    if (isUpdate && (normalizePhones(oldPhone) ?? oldPhone) !== String(phone || '').trim()) {
      const user = await currentUser(request);
      const { error: historyErr } = await supabase.from('customer_phone_history').insert([{
        customer_id: finalId,
        customer_name: supabaseCustomerRecord.name_eng,
        region_id: supabaseCustomerRecord.region_id,
        old_phone: oldPhone,
        new_phone: String(phone || '').trim(),
        changed_by: user?.username || user?.id || ''
      }]);
      if (historyErr) console.warn('Number change not added to history:', historyErr.message);
    }

    // पिछला बकाया: only when the screen sends it (the customer's balance itself is never typed over here)
    let openingSaved = false;
    if (opening_due !== undefined && opening_due !== null && opening_due !== '') {
      const amount = round2(Number(opening_due));
      if (!isFinite(amount)) throw new Error('पिछला बकाया सही नहीं है');
      openingSaved = await saveOpeningDue(finalId, supabaseCustomerRecord.region_id, amount);
      record.dueamount = amount;
    }

    return NextResponse.json({
      success: true,
      opening_saved: openingSaved,
      message: `Customer #${finalId} (${name_eng}) ${isUpdate ? 'updated' : 'created'} successfully!`,
      customer: record
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const refused = await refuseWithout(request, 'can_access_master');
  if (refused) return refused;
  try {
    const { searchParams } = new URL(request.url);
    const idStr = searchParams.get('customer_id') || searchParams.get('id');
    if (!idStr) return NextResponse.json({ error: 'customer_id is required' }, { status: 400 });

    const cid = parseInt(idStr, 10);

    // Subscriptions first, so a failure never leaves subscriptions with no customer
    const { error: subErr } = await supabase.from('customer_detail').delete().eq('customer_id', cid);
    if (subErr) throw new Error(`Could not delete subscriptions: ${subErr.message}`);
    const { data: gone, error: delErr } = await supabase.from('customer').delete().eq('customer_id', cid).select('customer_id');
    if (delErr) throw new Error(`Could not delete customer: ${delErr.message}`);
    if (!gone?.length) return NextResponse.json({ error: 'Customer not found' }, { status: 404 });

    return NextResponse.json({
      success: true,
      message: `Customer #${cid} deleted successfully from database.`
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
