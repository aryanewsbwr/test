import { NextRequest, NextResponse } from 'next/server';
import { isWarmCall, warmReply } from '@/lib/warm';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { fySuffix } from '@/lib/financialYear';
import { currentUser } from '@/lib/auth';
import { refreshBalances } from '@/lib/refreshBalances';
import { bookPrefixes, manualNoOf, nextInBook, receiptProblem } from '@/lib/receiptSave';
import { oldMonth } from '@/lib/oldSoftwareExport';
import { monthCode } from '@/lib/backupTables';

export const dynamic = 'force-dynamic';

// Receipts are entered on the Receipt screen, which knows the bill month a payment is for.
// Billing uses that month for Previous Due, so a receipt without it would bill wrongly.
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  // After the Receipt screen makes, changes or deletes a receipt: later bills' Balance from the ledger
  if (body?.action === 'refresh_balance') {
    if (!(await currentUser(request))) return NextResponse.json({ error: 'Please log in again' }, { status: 401 });
    const cid = Number(body.customer_id);
    if (!cid) return NextResponse.json({ error: 'customer_id missing' }, { status: 400 });
    try {
      const changes = await refreshBalances(supabase, fySuffix(), cid, Array.isArray(body.months) ? body.months : [body.month]);
      return NextResponse.json({ ok: true, changes });
    } catch (err: any) {
      return NextResponse.json({ error: err.message || 'Balance not updated' }, { status: 500 });
    }
  }
  // The Receipt screen's Apply: checked here first, then saved with the next system receipt number
  if (body?.action === 'create') {
    const user = await currentUser(request);
    if (!user) return NextResponse.json({ error: 'Please log in again' }, { status: 401 });
    try {
      const fy = fySuffix();
      const table = `receipt${fy}`;
      const r = body.receipt || {};
      const meta = body.metadata && typeof body.metadata === 'object' ? body.metadata : {};
      const cid = Number(r.customer_id) || 0;
      const billNo = Number(r.bill_no) || 0;
      const manualNo = String(meta.manual_rep_no ?? '').trim();
      const digits = manualNo.replace(/\D/g, '');
      const [cust, bill, same] = await Promise.all([
        cid ? supabase.from('customer').select('customer_id, name_eng').eq('customer_id', cid).maybeSingle() : Promise.resolve({ data: null, error: null }),
        billNo ? supabase.from(`billno${fy}`).select('bill_id, customer_id, month, year').eq('bill_id', billNo).maybeSingle() : Promise.resolve({ data: null, error: null }),
        digits && digits !== '0' ? supabase.from(table).select('id, customer_id, month, remarks').ilike('remarks', `%${digits}%`).limit(200) : Promise.resolve({ data: [], error: null })
      ]);
      for (const x of [cust, bill, same] as any[]) if (x.error) throw new Error(x.error.message);
      const usedRows = ((same as any).data || []).filter((x: any) => manualNoOf(x.remarks) === manualNo && Number(x.customer_id) !== cid);
      let usedBy: { customer_id: any; name?: string }[] = usedRows.map((x: any) => ({ customer_id: x.customer_id }));
      if (usedBy.length) {
        const { data: names } = await supabase.from('customer').select('customer_id, name_eng').in('customer_id', usedBy.map(u => u.customer_id));
        usedBy = usedBy.map(u => ({ ...u, name: (names || []).find((n: any) => Number(n.customer_id) === Number(u.customer_id))?.name_eng }));
      }
      // Same customer, same Mal. Recp number, same month = entered twice (one slip for several months is fine)
      const twice = ((same as any).data || []).some((x: any) => manualNoOf(x.remarks) === manualNo && Number(x.customer_id) === cid && monthCode(x.month) === monthCode(r.month));
      if (twice) return NextResponse.json({ error: `Mal. Recp ${manualNo} इसी ग्राहक पर पहले से सेव है — दोबारा नहीं बनेगी` }, { status: 409 });

      const problem = receiptProblem({ ...r, manual_rep_no: manualNo }, (cust as any).data, (bill as any).data, usedBy, !!body.same_slip);
      if (problem) return NextResponse.json({ error: problem }, { status: 409 });

      const b = (bill as any).data;
      const row = {
        recp_date: String(r.recp_date || ''),
        customer_id: cid,
        bill_amt: Number(r.bill_amt) || 0,
        less_amt: Number(r.less_amt) || 0,
        mal_recp_amt: Number(r.mal_recp_amt) || 0,
        // The bill's own month and year, the old software's way (Nov, Oct, Sept)
        month: oldMonth(b.month),
        year: String(b.year || r.year || ''),
        remarks: JSON.stringify({ ...meta, bill_no: billNo, entered_by_name: user.name || user.username, entered_at: new Date().toISOString() })
      };
      // The next system receipt number; if another screen takes it at the same moment, the one after
      let saved: any = null;
      for (let attempt = 0; attempt < 3 && !saved; attempt++) {
        const { data: top, error: topError } = await supabase.from(table).select('recp_no').order('recp_no', { ascending: false }).limit(1);
        if (topError) throw new Error(topError.message);
        const recpNo = Math.max(Number(r.recp_no) || 0, (Number(top?.[0]?.recp_no) || 0) + 1);
        const { data, error } = await supabase.from(table).insert([{ ...row, recp_no: recpNo }]).select('*');
        if (!error) saved = data?.[0];
        else if (!/duplicate|unique/i.test(error.message)) throw new Error(error.message);
      }
      if (!saved) throw new Error('रसीद सेव नहीं हुई, फिर से Apply करें');
      // The customer's balance as the Receipt screen keeps it (cbal is minus when owed), in the same call
      const bal = Number(meta.balance);
      if (Number.isFinite(bal)) {
        const { error: balError } = await supabase.from('customer').update({ due_amount: bal, cbal: -bal }).eq('customer_id', cid);
        if (balError) return NextResponse.json({ ok: true, receipt: saved, note: `Cbal नहीं बदला: ${balError.message}` });
      }
      return NextResponse.json({ ok: true, receipt: saved });
    } catch (err: any) {
      return NextResponse.json({ error: `रसीद सेव नहीं हुई: ${err.message || err}` }, { status: 500 });
    }
  }
  return NextResponse.json(
    { error: 'Collections cannot be saved from the mobile page yet. Please enter this payment on the Receipt screen.' },
    { status: 400 }
  );
}

// This year's receipts from the database, for one customer or a page of all of them
export async function GET(request: NextRequest) {
  if (isWarmCall(request)) return warmReply(); // keep-awake, no data (lib/warm)
  try {
    const { searchParams } = new URL(request.url);
    const customerIdStr = searchParams.get('customer_id');
    const table = `receipt${fySuffix()}`;

    // The next unused Mal. Recp number in a receipt book: ?next_manual=36901-37200
    const book = (searchParams.get('next_manual') || '').match(/^(\d+)\s*-\s*(\d+)$/);
    if (book) {
      const from = Number(book[1]), to = Number(book[2]);
      if (!(from > 0 && to >= from && to - from <= 2000)) return NextResponse.json({ error: 'bad book range' }, { status: 400 });
      // Only receipts whose Mal. Recp number starts like this book's numbers (one pattern: "manual_rep_no": "3690..");
      // the exact number is checked after
      const pattern = `manual_rep_no": ?"(${bookPrefixes(from, to).join('|')})[0-9]"`;
      const rows: any[] = [];
      for (let start = 0; ; start += 1000) {
        const { data, error } = await supabase.from(table).select('remarks').filter('remarks', 'match', pattern).order('id').range(start, start + 999);
        if (error) throw new Error(`Could not read receipts: ${error.message}`);
        rows.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
      return NextResponse.json({ from, to, ...nextInBook(from, to, rows.map(r => manualNoOf(r.remarks))) });
    }

    // The Receipt screen's customer, in ONE call: bills, bill line amounts and receipts. Any read
    // that fails fails the whole call (a missing receipt list would show the full bills as due).
    const ledgerId = Number(searchParams.get('ledger')) || 0;
    if (ledgerId) {
      const fy = fySuffix();
      const [bills, lines, receipts] = await Promise.all([
        supabase.from(`billno${fy}`).select('*').eq('customer_id', ledgerId).order('bill_id', { ascending: true }),
        supabase.from(`bill${fy}`).select('bill_id, total_amt').eq('customer_id', ledgerId),
        supabase.from(table).select('*').eq('customer_id', ledgerId).order('id', { ascending: true })
      ]);
      for (const x of [bills, lines, receipts]) if (x.error) throw new Error(`Could not read customer #${ledgerId}: ${x.error.message}`);
      return NextResponse.json({ customer_id: ledgerId, bills: bills.data || [], lines: lines.data || [], receipts: receipts.data || [] });
    }

    if (customerIdStr) {
      const cid = parseInt(customerIdStr, 10);
      const { data, error } = await supabase.from(table).select('*').eq('customer_id', cid).order('id');
      if (error) throw new Error(`Could not read receipts: ${error.message}`);
      return NextResponse.json({ customer_id: cid, total: data.length, receipts: data });
    }

    const page = parseInt(searchParams.get('page') || '1', 10);
    const limit = Math.min(parseInt(searchParams.get('limit') || '50', 10), 1000);
    const start = (page - 1) * limit;
    const { data, count, error } = await supabase
      .from(table)
      .select('*', { count: 'exact' })
      .order('id', { ascending: false })
      .range(start, start + limit - 1);
    if (error) throw new Error(`Could not read receipts: ${error.message}`);

    return NextResponse.json({ total: count || 0, page, limit, receipts: data });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
