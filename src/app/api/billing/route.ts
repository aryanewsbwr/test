import { NextRequest, NextResponse } from 'next/server';
import { fetchPublications, fetchRegions } from '@/lib/publicationsData';
import { replaceMonthBills } from '@/lib/billCommit';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { refuseWithout } from '@/lib/auth';
import { calculateBilling, customerLedger, FY_MONTH_ORDER, MONTH_NAMES, parseLegacyDateToIso } from '@/lib/billingEngine';
import { ledgerPreviousDue } from '@/lib/billLedger';
import { getReliableHindiName, storedHindiName } from '@/lib/transliteration';
import { OLD_MONTH } from '@/lib/oldSoftwareExport';
import { monthCode } from '@/lib/backupTables';

export const dynamic = 'force-dynamic';
// All Regions bills every customer in one run, which needs more than the default time
export const maxDuration = 300;

// Every input below is read from the database for each run. A failed read stops the run
// instead of billing from an old copy.

// Rates, rate changes, holidays and discontinues are read fresh for every run, so an entry
// made today counts straight away. A failed read stops the run instead of billing old data.
async function getRates(): Promise<any[]> {
  const rows = await fetchEveryRow('rate', '*', 'id');
  return rows.map((r: any) => ({
    publica_id: r.publica_id,
    dayofweek: r.dayofweek,
    rate: Number(r.rate)
  }));
}

async function getRateChanges(): Promise<any[]> {
  const rows = await fetchEveryRow('ratechange', '*', 'id');
  return rows.map((r: any) => {
    const effD = (r.effective_date || '').split('T')[0];
    return {
      publica_id: r.publica_id,
      dayofweek: r.dayofweek,
      oldrate: Number(r.oldrate ?? 0),
      new_rate: Number(r.newrate ?? 0),
      dated: effD,
      effective_date: effD
    };
  });
}

async function getDiscontinues(): Promise<any[]> {
  const [mainRows, extraRows] = await Promise.all([
    fetchEveryRow('discontinue', '*', 'discontinue_id'),
    fetchEveryRow('customer_discontinue', '*', 'id')
  ]);

  // s_date ties a stop to the subscription it was entered for. Without the column every stop
  // would hit every subscription of that paper, so billing waits for it.
  if (mainRows.length > 0 && !('s_date' in mainRows[0])) {
    throw new Error('Stops have no subscription dates yet. Run supabase/move_json_to_database.sql in Supabase first.');
  }
  return [...mainRows, ...extraRows];
}

// Regions starting with Z are not billed in All Regions. Pick one directly to bill it.
async function dropHiddenRegions(custs: any[]): Promise<any[]> {
  const regions = await fetchRegions();
  const hidden = new Set(regions.filter(r => /^\s*z/i.test(String(r.region_name || r.name || ''))).map(r => Number(r.region_id)));
  return custs.filter(c => !hidden.has(Number(c.region_id || c.Region_id)));
}

async function getCustomers(regionId?: string | number): Promise<any[]> {
  if (!regionId || regionId === 'all') return fetchEveryRow('customer', '*', 'customer_id');
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabaseAdmin
      .from('customer')
      .select('*')
      .eq('region_id', parseInt(String(regionId), 10))
      .order('customer_id')
      .range(from, from + 999);
    if (error) throw new Error(`Could not read customers: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

async function getActiveCustomerIds(targetCustIds: number[], month: string, year: number | string, fySuffix: string): Promise<Set<number>> {
  const targetMonthIdx = MONTH_NAMES.findIndex(m => m.toLowerCase() === month.toLowerCase() || m.toLowerCase().startsWith(month.toLowerCase().slice(0, 3)));
  const actualMonthIdx = targetMonthIdx >= 0 ? targetMonthIdx : 9; // default October
  const actualMonthNum = actualMonthIdx + 1;
  const startYr = parseInt(String(year).slice(0, 4), 10) || 2026;
  const calYr = actualMonthIdx >= 3 ? startYr : startYr + 1;
  const daysInM = new Date(calYr, actualMonthIdx + 1, 0).getDate();
  const mStartIso = `${calYr}-${String(actualMonthNum).padStart(2, '0')}-01`;

  // Determine prior month in financial year cycle
  const priorMonthName = actualMonthIdx > 0 ? MONTH_NAMES[actualMonthIdx - 1] : 'March';
  // 3 letters: the old software writes 'Oct', 'Nov' (4 letters, 'Octo', missed them)
  const priorMonthShort = priorMonthName.slice(0, 3);
  const thisMonthName = MONTH_NAMES[actualMonthIdx];

  const activeCustSet = new Set<number>();

  // Single Region or targeted customers (chunk by 100 for reliable Supabase queries)
  const CHUNK_SIZE = 100;
  for (let i = 0; i < targetCustIds.length; i += CHUNK_SIZE) {
    const chunk = targetCustIds.slice(i, i + CHUNK_SIZE);
    const [cdRes, billRes, thisMonthRes] = await Promise.all([
      readAllFor('customer_detail', 'customer_id, s_date, c_date, sno, publica_id', chunk, ['customer_id', 'sno', 'publica_id']).then(data => ({ data, error: null as any })),
      supabaseAdmin
        .from(`billno${fySuffix}`)
        .select('customer_id, balance')
        .in('customer_id', chunk)
        .or(`month.ilike.${priorMonthName},month.ilike.${priorMonthShort}%`),
      // A customer who already has a bill for this month is always worked out again: if no bill comes
      // out now (paper closed before the month), that bill is removed, as the old software's re-run does
      supabaseAdmin
        .from(`billno${fySuffix}`)
        .select('customer_id, month')
        .in('customer_id', chunk)
        .or(`month.ilike.${thisMonthName},month.ilike.${thisMonthName.slice(0, 3)}%`)
    ]);
    // A failed read would quietly leave customers out of the bill run
    const failed = cdRes.error || billRes.error || thisMonthRes.error;
    if (failed) throw new Error(`Could not read subscriptions: ${failed.message}`);

    for (const s of cdRes.data || []) {
      const cDateIso = parseLegacyDateToIso(s.c_date);
      // C_Date is exclusive: a paper stopped on the 1st was last supplied the day before
      if (!cDateIso || cDateIso > mStartIso) {
        activeCustSet.add(Number(s.customer_id));
      }
    }

    for (const b of billRes.data || []) {
      if (b.balance !== null && Number(b.balance) !== 0) {
        activeCustSet.add(Number(b.customer_id));
      }
    }
    for (const b of thisMonthRes.data || []) {
      if (monthCode(b.month) === monthCode(thisMonthName)) activeCustSet.add(Number(b.customer_id));
    }
  }
  return activeCustSet;
}

async function getHolidays(): Promise<any[]> {
  return fetchEveryRow('holiday', '*', 'id');
}

async function getPublicationDiscontinues(): Promise<any[]> {
  return fetchEveryRow('publicationdis', '*', 'id');
}

// Supplements entered for the billed month, the old software's PublicationSup rows. The month
// names in the table vary (Aug, Sept, October), so the year is matched here and the month by
// the engine. Region 0 means every region.
async function getSupplements(month: string, year: number | string): Promise<any[]> {
  const monthIdx = MONTH_NAMES.findIndex(m => m.toLowerCase().startsWith(String(month).toLowerCase().slice(0, 3)));
  const startYr = parseInt(String(year).slice(0, 4), 10);
  const calYr = monthIdx >= 3 ? startYr : startYr + 1;
  const { data, error } = await supabaseAdmin.from('publicationsup').select('*').eq('year', String(calYr));
  if (error) throw new Error(`Could not read supplements: ${error.message}`);
  return (data || []).map((s: any) => {
    const regionId = Number(s.region_id || 0);
    return {
      ...s,
      rate: Number(s.rate || 0),
      region_id: regionId,
      region_ids: regionId ? [regionId] : [],
      all_regions: !regionId
    };
  });
}



// After month M is saved, a customer's LATER saved bills still carry the old previous due. Each one's Balance
// is worked out again with the same ledger as bill generation (Balance = -previous due, unrounded) and saved
// only where it changed. Returns the changes and each customer's latest bill Balance (for Cbal).
async function recomputeLaterBalances(fySuffix: string, month: string, headersBefore: any[]) {
  const M = FY_MONTH_ORDER[String(month).toLowerCase().trim()];
  const changes: { customer_id: number; bill_id: number; month: string; from: number; to: number }[] = [];
  const latest = new Map<number, number>();
  if (M === undefined) return { changes, latest };
  const idx = (h: any) => FY_MONTH_ORDER[String(h.month ?? h.Month ?? '').toLowerCase().trim()];
  const ids = Array.from(new Set(headersBefore.filter(h => (idx(h) ?? -1) > M).map(h => Number(h.customer_id ?? h.Customer_id))));
  if (ids.length === 0) return { changes, latest };

  // Read again after the save, so month M's new amounts are in the ledger
  const fresh = await fetchBillsAndReceipts(ids, fySuffix);
  const hasLineItems = fresh.bills.some((b: any) => b.total_amt !== undefined || b.totalamt !== undefined || b.TotalAmt !== undefined);
  const wanted = new Set(ids);
  const byCust = new Map<number, any[]>();
  for (const h of fresh.billHeaders) {
    const cid = Number(h.customer_id ?? h.Customer_id);
    if (!wanted.has(cid)) continue;
    if (!byCust.has(cid)) byCust.set(cid, []);
    byCust.get(cid)!.push(h);
  }
  for (const cid of ids) {
    const headers = byCust.get(cid) || [];
    const ledger = customerLedger(cid, headers, fresh.bills, hasLineItems, fresh.receipts, M);
    const later = headers.filter(h => (idx(h) ?? -1) > M).sort((a, b) => idx(a) - idx(b));
    for (const h of later) {
      const prev = ledgerPreviousDue(ledger.duesTotal, ledger.ledgerBills, ledger.ledgerReceipts, idx(h));
      const balance = prev !== 0 ? -prev : 0;
      const stored = Number(h.balance ?? h.Balance ?? 0);
      const billId = Number(h.bill_id ?? h.Bill_id);
      if (Math.abs(balance - stored) > 0.005) {
        const { error } = await supabaseAdmin.from(`billno${fySuffix}`).update({ balance }).eq('bill_id', billId).eq('customer_id', cid);
        if (error) throw new Error(`Bills saved, but the later ${h.month} bill of #${cid} was not updated: ${error.message}`);
        changes.push({ customer_id: cid, bill_id: billId, month: String(h.month), from: stored, to: balance });
      }
      latest.set(cid, balance);
    }
  }
  return { changes, latest };
}

async function getMaxBillId(fySuffix: string): Promise<number> {
  try {
    const { data } = await supabaseAdmin
      .from(`billno${fySuffix}`)
      .select('bill_id')
      .order('bill_id', { ascending: false })
      .limit(1);
    if (data && data.length > 0 && data[0].bill_id) {
      return Number(data[0].bill_id);
    }
  } catch (_) {}
  return 1000;
}

async function fetchSubscriptions(customerIds: number[]): Promise<any[]> {
  if (customerIds.length === 0) return [];

  const CHUNK_SIZE = 100;
  const result: any[] = [];

  // Query customer_detail directly from Supabase in safe 100-customer chunks
  for (let i = 0; i < customerIds.length; i += CHUNK_SIZE) {
    const chunk = customerIds.slice(i, i + CHUNK_SIZE);
    try {
      // Every page: one customer alone can have dozens of subscription rows over the years
      const cdSubs = await readAllFor('customer_detail', '*', chunk, ['customer_id', 'sno', 'publica_id']);
      if (cdSubs && cdSubs.length > 0) {
        result.push(...cdSubs);
      }
    } catch (err: any) {
      console.error('Error fetching customer_detail chunk:', err);
      throw new Error(`Could not read subscriptions: ${err.message}`);
    }
  }

  return result;
}

// Reads the whole table however large it grows. Sorted so pages never overlap, and a failed
// page throws because a missing receipt would silently inflate Previous Due.
async function fetchEveryRow(table: string, columns: string, orderBy: string | string[]): Promise<any[]> {
  const { count, error } = await supabaseAdmin.from(table).select('*', { count: 'exact', head: true });
  if (error) throw error;
  const ranges: number[] = [];
  for (let from = 0; from < (count || 0); from += 1000) ranges.push(from);
  const orderCols = Array.isArray(orderBy) ? orderBy : [orderBy];
  const results = await Promise.all(
    ranges.map(from => {
      let q: any = supabaseAdmin.from(table).select(columns);
      for (const col of orderCols) q = q.order(col, { ascending: true });
      return q.range(from, from + 999);
    })
  );
  const failed = results.find(r => r.error);
  if (failed) throw failed.error;
  return results.flatMap(r => r.data || []);
}

async function readAllFor(table: string, columns: string, customerIds: number[], orderCols: string[]): Promise<any[]> {
  const rows: any[] = [];
  for (let i = 0; i < customerIds.length; i += 40) {
    const chunk = customerIds.slice(i, i + 40);
    for (let from = 0; ; from += 1000) {
      let q: any = supabaseAdmin.from(table).select(columns).in('customer_id', chunk);
      for (const col of orderCols) q = q.order(col, { ascending: true });
      const { data, error } = await q.range(from, from + 999);
      if (error) throw new Error(`Could not read ${table}: ${error.message}`);
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
  }
  return rows;
}

async function fetchBillsAndReceipts(customerIds: number[], fySuffix: string) {
  if (customerIds.length === 0) return { bills: [], billHeaders: [], receipts: [] };

  // When querying all customers (> 500), load entire FY ledger in parallel ranges!
  if (customerIds.length > 500) {
    try {
      const [receipts, bills, billHeaders] = await Promise.all([
        fetchEveryRow(`receipt${fySuffix}`, 'id, customer_id, month, mal_recp_amt, less_amt, recp_no, recp_date', 'id'),
        fetchEveryRow(`bill${fySuffix}`, 'id, bill_id, customer_id, publica_id, region_id, qty, rate, d_charges, total_amt, month, year, sno', 'id'),
        fetchEveryRow(`billno${fySuffix}`, 'bill_id, customer_id, region_id, due_amt, del_amt, dis_amt, month, year, balance', ['bill_id', 'customer_id', 'month'])
      ]);

      return { receipts, bills, billHeaders };
    } catch (e) {
      console.error('Error in parallel fetchBillsAndReceipts:', e);
    }
  }

  // Every page of each table for these customers (a year of lines can pass 1,000 rows per 40 customers)
  const [billHeaders, bills, receipts] = await Promise.all([
    readAllFor(`billno${fySuffix}`, '*', customerIds, ['bill_id', 'customer_id', 'month']),
    readAllFor(`bill${fySuffix}`, '*', customerIds, ['id']),
    readAllFor(`receipt${fySuffix}`, '*', customerIds, ['id'])
  ]);
  return { bills, billHeaders, receipts };
}

async function fetchRetailSales(customerIds: number[], fySuffix: string): Promise<any[]> {
  if (customerIds.length === 0) return [];

  // 40 customers at a time keeps each read under the database's 1,000-row page
  const matchingDb: any[] = [];
  const CHUNK_SIZE = 40;
  for (let i = 0; i < customerIds.length; i += CHUNK_SIZE) {
    const chunk = customerIds.slice(i, i + CHUNK_SIZE);
    const tblData = await readAllFor(`retailsale${fySuffix}`, '*', chunk, ['retail_id']);

    matchingDb.push(...(tblData || []).map((r: any) => ({
      Retail_id: r.retail_id || r.Retail_id || r.sale_id,
      Vr_Date: r.vr_date || r.Vr_Date || r.dated || r.Dated,
      Customer_id: Number(r.customer_id || r.Customer_id),
      Publica_id: Number(r.publica_id || r.Publica_id),
      Copies: Number(r.copies || r.Copies || 1),
      Rate: Number(r.rate !== undefined && r.rate !== null ? r.rate : (r.Rate || 0)),
      Amt: r.amt !== undefined && r.amt !== null ? Number(r.amt) : (r.Amt !== undefined && r.Amt !== null ? Number(r.Amt) : (r.amount || 0)),
      Narr: r.narr || r.Narr || r.narration || ''
    })));
  }

  const seen = new Set<string>();
  const merged: any[] = [];
  for (const item of matchingDb) {
    const cid = Number(item.Customer_id || item.customer_id);
    const pid = Number(item.Publica_id || item.publica_id);
    const vDate = item.Vr_Date || item.vr_date || item.dated || item.Dated || '';
    const rate = Number(item.Rate !== undefined && item.Rate !== null ? item.Rate : (item.rate || 0));
    const amt = Number(item.Amt !== undefined && item.Amt !== null ? item.Amt : (item.amt !== undefined && item.amt !== null ? item.amt : (item.amount || 0)));
    const copies = Number(item.Copies || item.copies || 1);
    const rId = item.Retail_id || item.retail_id || item.sale_id || '';

    const key = `${cid}_${pid}_${vDate}_${copies}_${rate}_${amt}_${rId}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push({
        Retail_id: rId ? Number(rId) : undefined,
        Vr_Date: vDate,
        Customer_id: cid,
        Publica_id: pid,
        Copies: copies,
        Rate: rate,
        Amt: amt,
        Narr: item.Narr || item.narr || item.narration || ''
      });
    }
  }
  return merged;
}

export async function GET(request: NextRequest) {
  // Keep-awake call (see /api/warm): answers at once, no data
  if (request.nextUrl.searchParams.get('warm') === '1') return NextResponse.json({ ok: true });
  try {
    const { searchParams } = new URL(request.url);
    const month = searchParams.get('month') || 'August';
    const year = searchParams.get('year') || '2026';
    const regionId = searchParams.get('region_id') || 'all';
    const customerIdStr = searchParams.get('customer_id');
    const search = (searchParams.get('search') || '').trim().toLowerCase();
    const page = parseInt(searchParams.get('page') || '1', 10);
    const limit = parseInt(searchParams.get('limit') || '200', 10);

    // Fetch core reference datasets directly from Supabase
    const [rates, ratechanges, pubs, discontinues, regions] = await Promise.all([
      getRates(),
      getRateChanges(),
      fetchPublications(),
      getDiscontinues(),
      fetchRegions()
    ]);

    // Determine fiscal year suffix (e.g. 20252026)
    let fySuffix = '20252026';
    const yStr = String(year);
    if (yStr.length === 8) {
      fySuffix = yStr;
    } else {
      const startY = parseInt(yStr, 10) || 2025;
      fySuffix = `${startY}${startY + 1}`;
    }

    // If single customer queried (for Breakup / Slip): Instant calculation
    if (customerIdStr) {
      const cid = parseInt(customerIdStr, 10);
      const { data: dbCust, error: custErr } = await supabaseAdmin.from('customer').select('*').eq('customer_id', cid);
      if (custErr) throw new Error(`Could not read customer: ${custErr.message}`);
      const targetCusts = dbCust || [];

      const [custSubs, { bills: liveCustBills, billHeaders: liveCustBillHeaders, receipts: liveCustReceipts }, pubDis, liveRetail, maxBillId, liveHolidays, liveSupps] = await Promise.all([
        fetchSubscriptions([cid]),
        fetchBillsAndReceipts([cid], fySuffix),
        getPublicationDiscontinues(),
        fetchRetailSales([cid], fySuffix),
        getMaxBillId(fySuffix),
        getHolidays(),
        getSupplements(month, year)
      ]);

      const singleResult = calculateBilling({
        monthName: month,
        year: year,
        regionId: 'all',
        customers: targetCusts,
        subscriptions: custSubs,
        rates: rates,
        ratechanges: ratechanges,
        publications: pubs,
        holidays: liveHolidays,
        discontinues: discontinues,
        publicationDiscontinues: pubDis,
        bills: liveCustBills,
        billHeaders: liveCustBillHeaders,
        receipts: liveCustReceipts,
        regions: regions,
        retailSales: liveRetail,
        supplements: liveSupps,
        startBillId: maxBillId + 1
      });

      const singleBill = singleResult.bills[0] || null;
      if (singleBill) {
        singleBill.customer_hindi = getReliableHindiName(singleBill.customer_hindi, singleBill.name_eng);
      }
      const singleBreakup = (singleResult.breakup_lines || []).map(bl => ({
        ...bl,
        customer_hindi: getReliableHindiName(bl.customer_hindi || '', bl.name_eng)
      }));

      return NextResponse.json({
        customer_id: cid,
        bill: singleBill,
        breakup: singleBreakup
      });
    }

    let targetCusts = await getCustomers(regionId);

    // Filter by region
    if (regionId && regionId !== 'all') {
      const rId = parseInt(regionId, 10);
      targetCusts = targetCusts.filter(c => (c.region_id || c.Region_id) === rId);
    } else {
      targetCusts = await dropHiddenRegions(targetCusts);
      const pickedParam = searchParams.get('region_ids');
      if (pickedParam) {
        const picked = new Set(pickedParam.split(',').map(Number).filter(Boolean));
        targetCusts = targetCusts.filter(c => picked.has(Number(c.region_id || c.Region_id)));
      }
    }

    // Filter by search text
    if (search) {
      targetCusts = targetCusts.filter(c => 
        String(c.name_eng || c.Name_eng || '').toLowerCase().includes(search) ||
        storedHindiName(c).toLowerCase().includes(search) ||
        String(c.customer_id || c.Customer_id || '') === search ||
        String(c.customer_id || c.Customer_id || '').includes(search) ||
        String(c.phone || '').includes(search) ||
        String(c.add1 || '').toLowerCase().includes(search) ||
        String(c.hindi_add || '').toLowerCase().includes(search)
      );
    } else {
      // In FoxPro monthly delivery billing, only active delivery customers receive bills.
      // Filter out discontinued / closed customers with 0 current deliveries.
      const candidateIds = targetCusts.map(c => Number(c.customer_id || c.Customer_id));
      const activeCustSet = await getActiveCustomerIds(candidateIds, month, year, fySuffix);
      targetCusts = targetCusts.filter(c => activeCustSet.has(Number(c.customer_id || c.Customer_id)));
    }

    // Sort target customers strictly by customer_id ascending
    targetCusts.sort((a, b) => {
      const idA = Number(a.customer_id || a.Customer_id || 0);
      const idB = Number(b.customer_id || b.Customer_id || 0);
      return idA - idB;
    });

    const totalCustCount = targetCusts.length;
    // Paginate target customers for instant response
    const paginatedCusts = targetCusts.slice((page - 1) * limit, page * limit);
    const paginatedCustIds = paginatedCusts.map(c => c.customer_id || c.Customer_id);

    const [paginatedSubs, { bills: liveCustBills, billHeaders: liveCustBillHeaders, receipts: liveCustReceipts }, pubDis, dbBatchRetail, maxBillId, liveHolidays, liveSupps] = await Promise.all([
      fetchSubscriptions(paginatedCustIds),
      fetchBillsAndReceipts(paginatedCustIds, fySuffix),
      getPublicationDiscontinues(),
      fetchRetailSales(paginatedCustIds, fySuffix),
      getMaxBillId(fySuffix),
      getHolidays(),
      getSupplements(month, year)
    ]);

    const result = calculateBilling({
      monthName: month,
      year: year,
      regionId: regionId,
      customers: paginatedCusts,
      subscriptions: paginatedSubs,
      rates: rates,
      ratechanges: ratechanges,
      publications: pubs,
      holidays: liveHolidays,
      discontinues: discontinues,
      publicationDiscontinues: pubDis,
      bills: liveCustBills,
      billHeaders: liveCustBillHeaders,
      receipts: liveCustReceipts,
      regions: regions,
      retailSales: dbBatchRetail,
      supplements: liveSupps,
      startBillId: maxBillId + 1 + (page - 1) * limit
    });

    // Strip heavy breakup arrays from list view for maximum speed
    const lightweightBills = result.bills.map(b => ({
      bill_no: b.bill_no,
      customer_id: b.customer_id,
      name_eng: b.name_eng,
      customer_hindi: getReliableHindiName(b.customer_hindi, b.name_eng),
      region_name: b.region_name,
      previous_due: b.previous_due,
      paper_amount: b.paper_amount,
      delivery_amount: b.delivery_amount,
      discount_amount: b.discount_amount,
      paid_this_month: b.paid_this_month,
      total_payable: b.total_payable,
      month: b.month,
      year: b.year
    }));

    return NextResponse.json({
      month: month,
      year: year,
      page: page,
      limit: limit,
      total_customers: totalCustCount,
      total_bills: lightweightBills.length,
      grand_total: result.grand_total,
      bills: lightweightBills
    });
  } catch (error: any) {
    console.error('Bill route failed:', error);
    return NextResponse.json({ error: error?.message || 'Bill generation failed.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const refused = await refuseWithout(request, 'can_billing');
  if (refused) return refused;

  try {
    const body = await request.json();
    const { month = 'August', year = '2026', region_id = 'all', commitToDb = false, customer_id } = body;
    // One customer's bill, from Bill Generation. Everyone else's saved bills stay as they are.
    const singleId = parseInt(customer_id, 10) || 0;

    let targetCusts: any[];
    if (singleId) {
      const { data, error } = await supabaseAdmin.from('customer').select('*').eq('customer_id', singleId);
      if (error) throw new Error(`Could not read customer: ${error.message}`);
      if (!data?.length) return NextResponse.json({ error: `Customer #${singleId} was not found.` }, { status: 404 });
      targetCusts = data;
    } else {
      targetCusts = await getCustomers(region_id);
      if (region_id && region_id !== 'all') {
        const rId = parseInt(region_id, 10);
        targetCusts = targetCusts.filter(c => (c.region_id || c.Region_id) === rId);
      } else {
        targetCusts = await dropHiddenRegions(targetCusts);
        // All Regions with some regions unticked: only the ticked ones are billed
        if (Array.isArray(body.region_ids)) {
          const picked = new Set(body.region_ids.map(Number));
          if (picked.size === 0) return NextResponse.json({ error: 'Tick at least one region to bill.' }, { status: 400 });
          targetCusts = targetCusts.filter(c => picked.has(Number(c.region_id || c.Region_id)));
        }
      }
    }

    // Determine fiscal year suffix (e.g. 20252026)
    let fySuffix = '20252026';
    const yStr = String(year);
    if (yStr.length === 8) {
      fySuffix = yStr;
    } else {
      const startY = parseInt(yStr, 10) || 2025;
      fySuffix = `${startY}${startY + 1}`;
    }
    // In FoxPro monthly delivery billing, only active delivery customers receive bills.
    // Filter out discontinued / closed customers with 0 current deliveries.
    if (!singleId) {
      const candidateIds = targetCusts.map(c => Number(c.customer_id || c.Customer_id));
      const activeCustSet = await getActiveCustomerIds(candidateIds, month, year, fySuffix);
      targetCusts = targetCusts.filter(c => activeCustSet.has(Number(c.customer_id || c.Customer_id)));
    }

    // Sort target customers strictly by customer_id ascending
    targetCusts.sort((a, b) => {
      const idA = Number(a.customer_id || a.Customer_id || 0);
      const idB = Number(b.customer_id || b.Customer_id || 0);
      return idA - idB;
    });

    const targetCustIds = targetCusts.map(c => c.customer_id || c.Customer_id);

    const [targetSubs, { bills: liveCustBills, billHeaders: liveCustBillHeaders, receipts: liveCustReceipts }, pubDis, dbBatchRetail, maxBillId, liveHolidays, rates, ratechanges, pubs, discontinues, regions, liveSupps] = await Promise.all([
      fetchSubscriptions(targetCustIds),
      fetchBillsAndReceipts(targetCustIds, fySuffix),
      getPublicationDiscontinues(),
      fetchRetailSales(targetCustIds, fySuffix),
      getMaxBillId(fySuffix),
      getHolidays(),
      getRates(),
      getRateChanges(),
      fetchPublications(),
      getDiscontinues(),
      fetchRegions(),
      getSupplements(month, year)
    ]);

    const result = calculateBilling({
      monthName: month,
      year: year,
      regionId: region_id,
      customers: targetCusts,
      subscriptions: targetSubs,
      rates: rates,
      ratechanges: ratechanges,
      publications: pubs,
      holidays: liveHolidays,
      discontinues: discontinues,
      publicationDiscontinues: pubDis,
      bills: liveCustBills,
      billHeaders: liveCustBillHeaders,
      receipts: liveCustReceipts,
      regions: regions,
      retailSales: dbBatchRetail,
      supplements: liveSupps,
      startBillId: maxBillId + 1
    });

    // Nothing to bill and nothing saved for the month: say so. A bill saved earlier goes on to be removed below.
    const savedThisMonth = (liveCustBillHeaders || []).some((h: any) => monthCode(h.month ?? h.Month) === monthCode(month));
    if (singleId && result.bills.length === 0 && !savedThisMonth) {
      return NextResponse.json({ error: `Nothing to bill for customer #${singleId} in ${month}.` }, { status: 400 });
    }


    // If commit to live Supabase DB is requested:
    let savedToSupabase = false;
    // Later months already saved are brought up to date after the save (recomputeLaterBalances)
    let balanceWarning = '';
    let laterNote = '';
    // A receipt whose Month is not a month name (or Dues) is not hidden: it is reported so it gets corrected
    const oddReceipts = (liveCustReceipts || []).filter((r: any) => !(monthCode(r.month ?? r.Month) in OLD_MONTH));
    if (oddReceipts.length > 0) {
      const list = oddReceipts.slice(0, 10).map((r: any) => `#${r.customer_id ?? r.Customer_id} (${r.recp_no ?? '-'}: "${r.month ?? r.Month ?? ''}")`).join(', ');
      balanceWarning = `${balanceWarning ? balanceWarning + ' ' : ''}${oddReceipts.length} receipt(s) have a Month that is not a month name and must be corrected: ${list}`;
    }
    let savedBillnoCount = 0;
    let savedBillItemsCount = 0;

    // Compare mode: work the month out WITHOUT saving and list every difference from the bills already
    // saved for it (after a restore these are the old software's own bills). Goal: 0 differences, so a
    // month generated here is the same as the old software's, bill for bill and line for line.
    if (body.compare) {
      const code = monthCode(month);
      const num = (v: any) => (v === null || v === undefined || v === '' ? null : Math.round(Number(v) * 100) / 100);
      const pick = (row: any, ...keys: string[]) => { for (const k of keys) if (row && row[k] !== undefined) return row[k]; return undefined; };
      const lineKey = (l: any) => [
        num(pick(l, 'publica_id', 'Publica_id')), num(pick(l, 'qty', 'Qty')), num(pick(l, 'rate', 'Rate')),
        num(pick(l, 'total_amt', 'TotalAmt', 'totalamt')), num(pick(l, 'sno'))
      ].join('|');
      const savedHeaders = new Map<number, any>();
      for (const h of liveCustBillHeaders || []) if (monthCode(pick(h, 'month', 'Month')) === code) savedHeaders.set(Number(pick(h, 'customer_id', 'Customer_id')), h);
      const savedLines = new Map<number, string[]>();
      for (const h of Array.from(savedHeaders.values())) {
        const cid = Number(pick(h, 'customer_id', 'Customer_id')), bid = Number(pick(h, 'bill_id', 'Bill_id'));
        savedLines.set(cid, (liveCustBills || []).filter((l: any) => Number(pick(l, 'bill_id', 'Bill_id')) === bid && Number(pick(l, 'customer_id', 'Customer_id')) === cid).map(lineKey).sort());
      }
      const made = new Map<number, any>(result.bills.map((b: any) => [Number(b.customer_id), b]));
      const out: Record<string, { count: number; examples: any[] }> = {};
      const note = (kind: string, example: any) => {
        const o = (out[kind] ||= { count: 0, examples: [] });
        o.count++;
        if (o.examples.length < Math.min(Number(body.examples) || 15, 500)) o.examples.push(example);
      };
      for (const [cid, h] of Array.from(savedHeaders)) {
        const b = made.get(cid);
        if (!b) { note('saved bill, not made now', { customer_id: cid, bill_id: pick(h, 'bill_id', 'Bill_id'), balance: num(pick(h, 'balance', 'Balance')) }); continue; }
        const g = b.db_billno_item || {};
        for (const [field, a, c] of [
          ['Balance', num(pick(h, 'balance', 'Balance')) ?? 0, num(g.Balance) ?? 0],
          ['Del_Amt', num(pick(h, 'del_amt', 'Del_Amt')), num(g.Del_Amt)],
          ['Dis_Amt', num(pick(h, 'dis_amt', 'Dis_Amt')), num(g.Dis_Amt)],
          ['Due_Amt', num(pick(h, 'due_amt', 'Due_Amt')), num(g.Due_Amt)],
          ['Region_id', num(pick(h, 'region_id', 'Region_id')), num(g.Region_id)]
        ] as [string, any, any][]) {
          if (a !== c) note(`${field} differs`, { customer_id: cid, saved: a, now: c });
        }
        const now = (b.db_bill_items || []).map(lineKey).sort();
        const was = savedLines.get(cid) || [];
        if (now.join(';') !== was.join(';')) {
          const amount = (rows: string[]) => Math.round(rows.reduce((s, r) => s + Number(r.split('|')[3] || 0), 0) * 100) / 100;
          note(amount(now) === amount(was) ? 'lines differ, same total' : 'lines differ, different total',
            { customer_id: cid, saved: was, now, saved_total: amount(was), now_total: amount(now) });
        }
      }
      for (const [cid, b] of Array.from(made)) {
        if (!savedHeaders.has(cid)) note('made now, no saved bill', { customer_id: cid, lines: (b.db_bill_items || []).length, balance: num(b.db_billno_item?.Balance) });
      }
      return NextResponse.json({ month, region_id, saved_bills: savedHeaders.size, made_bills: made.size, differences: out });
    }

    if (commitToDb && supabaseAdmin) {
      // Bills are written the old software's way, so a later restore or export finds them unchanged:
      // a customer who already has a bill for this month keeps its bill number and month text, a new
      // bill takes the next number, and the month is the old software's name (Nov, Oct, Sept).
      const code = monthCode(month);
      const kept = new Map<number, { id: number; month: string }>();
      for (const h of liveCustBillHeaders || []) {
        if (monthCode(h.month ?? h.Month) !== code) continue;
        kept.set(Number(h.customer_id ?? h.Customer_id), { id: Number(h.bill_id ?? h.Bill_id), month: String(h.month ?? h.Month) });
      }
      let nextId = maxBillId + 1;
      for (const b of result.bills) {
        const old = kept.get(Number(b.customer_id));
        const id = old ? old.id : nextId++;
        // Always the old software's month text, even if an earlier website run wrote 'November'
        const text = OLD_MONTH[code] || (old ? old.month : month);
        const setRow = (row: any) => {
          if (!row) return;
          for (const k of ['bill_id', 'Bill_id']) if (k in row) row[k] = id;
          for (const k of ['month', 'Month']) if (k in row) row[k] = text;
        };
        setRow(b.db_billno_item);
        (b.db_bill_items || []).forEach(setRow);
        (b.db_billdel_items || []).forEach(setRow);
        (b as any).bill_no = id;
      }

      const billnoTable = `billno${fySuffix}`;
      const billTable = `bill${fySuffix}`;
      const billdelTable = `billdel${fySuffix}`;

      // Extract all DB rows normalized to lowercase column names for PostgreSQL
      const billnoRows = result.bills.map(b => {
        const item = b.db_billno_item;
        if (!item) return null;
        return {
          bill_id: item.bill_id ?? item.Bill_id,
          customer_id: item.customer_id ?? item.Customer_id,
          region_id: item.region_id ?? item.Region_id,
          due_amt: item.due_amt ?? item.Due_Amt,
          del_amt: item.del_amt ?? item.Del_Amt,
          dis_amt: item.dis_amt ?? item.Dis_Amt,
          month: item.month ?? item.Month,
          year: String(item.year ?? item.Year ?? '2026'),
          balance: item.balance ?? item.Balance ?? 0
        };
      }).filter(Boolean);

      const billRows = result.bills.flatMap(b => b.db_bill_items || []).map((item: any) => {
        if (!item) return null;
        return {
          bill_id: item.bill_id ?? item.Bill_id,
          customer_id: item.customer_id ?? item.Customer_id,
          publica_id: item.publica_id ?? item.Publica_id,
          region_id: item.region_id ?? item.Region_id,
          qty: item.qty ?? item.Qty,
          rate: item.rate ?? item.Rate,
          d_charges: item.d_charges ?? item.D_Charges,
          total_amt: item.total_amt ?? item.TotalAmt,
          month: item.month ?? item.Month,
          year: String(item.year ?? item.Year ?? '2026'),
          sno: item.sno ?? item.Sno
        };
      }).filter(Boolean);

      const billdelRows = result.bills.flatMap(b => b.db_billdel_items || []).map((item: any) => {
        if (!item) return null;
        return {
          customer_id: item.customer_id ?? item.Customer_id,
          region_id: item.region_id ?? item.Region_id,
          publica_id: item.publica_id ?? item.Publica_id,
          month: item.month ?? item.Month,
          year: String(item.year ?? item.Year ?? '2026'),
          dely: item.dely ?? item.Dely,
          sno: item.sno ?? item.Sno
        };
      }).filter(Boolean);

      // Customers who had a bill for this month and get none now (paper closed before the month): removed
      const madeFor = new Set(result.bills.map(b => Number(b.customer_id)));
      const removedBills = Array.from(kept.entries()).filter(([cid]) => !madeFor.has(cid)).map(([cid, k]) => `#${cid} (${k.id})`);
      await replaceMonthBills(
        supabaseAdmin,
        { billno: billnoTable, bill: billTable, billdel: billdelTable },
        month,
        targetCustIds.map(Number),
        { headers: billnoRows, lines: billRows, deliveries: billdelRows },
        removedBills.length > 0
      );
      if (removedBills.length > 0) {
        laterNote = `${removedBills.length} bill(s) removed for ${month} (no paper running that month): ${removedBills.slice(0, 10).join(', ')}${removedBills.length > 10 ? ' ...' : ''}`;
      }

      // A back-dated month: every later saved bill of these customers gets its Balance worked out again
      // (same ledger), so its previous due includes this month's new amount.
      let latestBalance = new Map<number, number>();
      try {
        const later = await recomputeLaterBalances(fySuffix, month, liveCustBillHeaders || []);
        latestBalance = later.latest;
        if (later.changes.length > 0) {
          const shown = later.changes.slice(0, 10).map(c => `#${c.customer_id} ${c.month} ${c.from} -> ${c.to}`).join(', ');
          laterNote = `${laterNote ? laterNote + '. ' : ''}Previous due of ${later.changes.length} later bill(s) updated: ${shown}${later.changes.length > 10 ? ' ...' : ''}`;
        }
      } catch (err: any) {
        balanceWarning = `${balanceWarning ? balanceWarning + ' ' : ''}${err?.message || err}`;
      }

      // Each customer's balance after their LATEST bill (minus meaning owed), for the dues reports.
      // The bills are already saved, so a failure here is reported instead of undoing them.
      for (let i = 0; i < result.bills.length; i += 1000) {
        const balances = result.bills.slice(i, i + 1000).map(b => ({
          customer_id: b.customer_id,
          cbal: latestBalance.has(Number(b.customer_id))
            ? latestBalance.get(Number(b.customer_id))!
            : Number(b.db_billno_item?.Balance ?? b.db_billno_item?.balance ?? 0)
        }));
        const { error } = await supabaseAdmin.from('customer').upsert(balances, { onConflict: 'customer_id' });
        if (error) balanceWarning = `Bills saved, but customer balances were not updated: ${error.message}`;
      }

      savedToSupabase = true;
      savedBillnoCount = billnoRows.length;
      savedBillItemsCount = billRows.length;
    }

    return NextResponse.json({
      success: true,
      month: result.month,
      year: result.year,
      total_customers: targetCusts.length,
      total_bills_generated: result.bills.length,
      grand_total: result.grand_total,
      saved_to_supabase: savedToSupabase,
      saved_billno_count: savedBillnoCount,
      saved_bill_items_count: savedBillItemsCount,
      ...(balanceWarning ? { warning: balanceWarning } : {}),
      ...(laterNote ? { later_bills_updated: laterNote } : {})
    });
  } catch (error: any) {
    console.error('Bill route failed:', error);
    return NextResponse.json({ error: error?.message || 'Bill generation failed.' }, { status: 500 });
  }
}
