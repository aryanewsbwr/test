import { NextRequest, NextResponse } from 'next/server';
import { isWarmCall, warmReply } from '@/lib/warm';
import { supabaseAdmin as db } from '@/lib/supabaseAdmin';
import { refuseWithout } from '@/lib/auth';
import { fySuffix, fyStartYear } from '@/lib/financialYear';
import { fetchPublications, fetchRegions } from '@/lib/publicationsData';
import { cleanOrTransliterateHindi, storedHindiName } from '@/lib/transliteration';
import { isClosedCustomer } from '@/lib/closedCustomer';
import { phonesOf } from '@/lib/mobile';
import { buildStatement } from '@/lib/statement';

export const dynamic = 'force-dynamic';

// खाता विवरण (Account Statement), Himanshu's "Statement Sender" in the website (7 Dec 2026):
//   ?list=1&region_id=&q=&due_only=1   the customers (a region and/or a name / ID search) with their बकाया
//   ?customer_id=                      one customer's statement for this year, line by line

const round = (n: number) => Math.round(n * 100) / 100;

async function allRows(table: string, columns: string, customerId: number) {
  const { data, error } = await db.from(table).select(columns).eq('customer_id', customerId).limit(5000);
  if (error) throw new Error(`Could not read ${table}: ${error.message}`);
  return data || [];
}

export async function GET(req: NextRequest) {
  if (isWarmCall(req)) return warmReply(); // keep-awake, no data (lib/warm)
  const refused = await refuseWithout(req, 'can_reports');
  if (refused) return refused;
  try {
    const p = req.nextUrl.searchParams;
    const suffix = fySuffix();
    const regions = await fetchRegions();
    const regionName = new Map<number, string>(regions.map((r: any) => [Number(r.region_id), String(r.region_name || r.name || '').trim()]));

    if (p.get('list') === '1') {
      const regionId = Number(p.get('region_id')) || 0;
      const q = String(p.get('q') || '').trim();
      if (!regionId && q.length < 2) return NextResponse.json({ customers: [], note: 'Region चुनें या नाम / ID लिखें' });
      let query = db.from('customer').select('customer_id, name_eng, name_hindi, name_hindi_unicode, region_id, phone, add1, add2, priority').limit(1000);
      if (regionId) query = query.eq('region_id', regionId);
      if (q) query = /^\d+$/.test(q) ? query.eq('customer_id', Number(q)) : query.ilike('name_eng', `%${q.replace(/[%_,()]/g, ' ')}%`);
      const [{ data: custs, error }, { data: totals, error: tErr }] = await Promise.all([query, db.rpc('due_totals', { p_suffix: suffix })]);
      if (error) throw new Error(error.message);
      if (tErr) throw new Error(`बकाया नहीं निकला (supabase/due_totals.sql चलाया है?): ${tErr.message}`);
      const due = new Map<number, number>((totals as any[] || []).map((r: any[]) => [Number(r[0]), round((Number(r[1]) || 0) + (Number(r[2]) || 0) + (Number(r[3]) || 0) - (Number(r[4]) || 0) - (Number(r[5]) || 0))]));
      const dueOnly = p.get('due_only') === '1';
      const list = (custs || [])
        .filter((c: any) => !isClosedCustomer(c.name_eng) || /^\d+$/.test(q))
        .map((c: any) => ({
          customer_id: Number(c.customer_id),
          name_eng: String(c.name_eng || ''),
          name_hindi: cleanOrTransliterateHindi(storedHindiName(c), c.name_eng),
          region: regionName.get(Number(c.region_id)) || '',
          region_id: Number(c.region_id) || 0,
          priority: Number(c.priority) || 0,
          due: due.get(Number(c.customer_id)) || 0,
          mobile: phonesOf(c)[0] || ''
        }))
        .filter(c => !dueOnly || c.due > 1)
        .sort((a, b) => a.region_id - b.region_id || a.priority - b.priority || a.customer_id - b.customer_id);
      return NextResponse.json({ customers: list });
    }

    const customerId = Number(p.get('customer_id'));
    if (!customerId) return NextResponse.json({ error: 'customer_id required' }, { status: 400 });
    const { data: c, error: cErr } = await db.from('customer').select('*').eq('customer_id', customerId).maybeSingle();
    if (cErr) throw new Error(cErr.message);
    if (!c) return NextResponse.json({ error: `ग्राहक #${customerId} नहीं मिला` }, { status: 404 });
    const [headers, lines, deliveries, receipts, pubs] = await Promise.all([
      allRows(`billno${suffix}`, 'month, due_amt, dis_amt, del_amt', customerId),
      allRows(`bill${suffix}`, 'month, publica_id, qty, rate, total_amt', customerId),
      allRows(`billdel${suffix}`, 'month, dely', customerId),
      allRows(`receipt${suffix}`, 'month, mal_recp_amt, less_amt', customerId),
      fetchPublications()
    ]);
    // The paper's English name, as on Himanshu's statement (DAINIK BHASKAR, THE TIMES OF INDIA)
    const paper = new Map<number, string>(pubs.map((x: any) => [Number(x.publica_id), String(x.public_name || x.abrv || 'Publication').trim()]));
    const startYear = fyStartYear();
    const st = buildStatement({ headers: headers as any[], lines: lines as any[], deliveries: deliveries as any[], receipts: receipts as any[], paperName: id => paper.get(id) || 'Publication', startYear });
    return NextResponse.json({
      customer: {
        customer_id: customerId,
        name_eng: String(c.name_eng || ''),
        name_hindi: cleanOrTransliterateHindi(storedHindiName(c), c.name_eng),
        address: cleanOrTransliterateHindi(c.hindi_add || '', c.add1 || ''),
        region: regionName.get(Number(c.region_id)) || '',
        mobile: phonesOf(c)[0] || ''
      },
      year: `${startYear}-${String(startYear + 1).slice(2)}`,
      ...st
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Statement not made' }, { status: 500 });
  }
}
