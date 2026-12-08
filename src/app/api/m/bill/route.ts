import { NextRequest, NextResponse } from 'next/server';
import { isWarmCall, warmReply } from '@/lib/warm';
import { supabaseAdmin as db } from '@/lib/supabaseAdmin';
import { refuseApp, mobileCaller, canSeeRegion, latestBill } from '@/lib/mobile';
import { GET as reportsGET } from '@/app/api/reports/route';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET ?id=5179 -> the customer's latest saved bill, exactly as the office prints it (58mm thermal),
// built by the same bill code as Reports. Staff only get customers of their own lines.
export async function GET(req: NextRequest) {
  if (isWarmCall(req)) return warmReply(); // keep-awake, no data (lib/warm)
  const caller = await mobileCaller(req);
  if (caller instanceof NextResponse) return caller;
  const refused = refuseApp(caller, 'bills', 'read');
  if (refused) return refused;
  try {
    const id = Number(req.nextUrl.searchParams.get('id'));
    if (!id) return NextResponse.json({ error: 'ग्राहक नं. नहीं मिला' }, { status: 400 });
    const { data: cust, error } = await db.from('customer').select('customer_id, region_id').eq('customer_id', id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!cust) return NextResponse.json({ error: 'ग्राहक नहीं मिला' }, { status: 404 });
    if (!canSeeRegion(caller, cust.region_id)) return NextResponse.json({ error: 'यह ग्राहक आपकी लाइन का नहीं है' }, { status: 403 });

    const last = await latestBill(id);
    if (!last || last.month === 'Dues') return NextResponse.json({ error: 'इस ग्राहक का कोई बिल नहीं बना' }, { status: 404 });
    // The report wants the financial year's first year: January to March belong to the year before
    const lateMonths = ['January', 'February', 'March'];
    const fyStart = lateMonths.includes(last.month) ? Number(last.year) - 1 : Number(last.year);
    const url = new URL('/api/reports', req.nextUrl.origin);
    for (const [k, v] of Object.entries({ type: 'bill_print_single', region_id: 'all', hawker_id: 'all', publica_id: 'all', month: last.month, year: String(fyStart), page: '1', limit: '5', search: String(id) })) url.searchParams.set(k, v);
    const res = await reportsGET(new NextRequest(url, { headers: req.headers }));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'बिल नहीं मिला');
    const bill = (data.rows || []).find((r: any) => Number(r.customer_id) === id);
    if (!bill) return NextResponse.json({ error: `${last.month} का बिल नहीं मिला` }, { status: 404 });
    return NextResponse.json({ bill });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'बिल नहीं मिला' }, { status: 500 });
  }
}
