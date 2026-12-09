import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin as db } from '@/lib/supabaseAdmin';
import { currentUser } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Customers left out of WhatsApp "send to all" (bills and due reminders), e.g. organisations that are billed
// every 3-4 months (Rahul, 9 Dec 2026). One saved list for every computer, kept in the small settings table
// (key whatsapp_no_send, value = JSON list of customer ids). Sending to one customer by hand still works.
//   GET                                -> { ids: number[] }
//   POST { customer_id, stop: boolean } -> { ids }
const KEY = 'whatsapp_no_send';

async function readIds(): Promise<number[]> {
  const { data, error } = await db.from('bank_milan_settings').select('value').eq('key', KEY).maybeSingle();
  if (error) throw new Error(error.message);
  try { return (JSON.parse(String(data?.value || '[]')) as any[]).map(Number).filter(n => n > 0); } catch { return []; }
}

export async function GET() {
  try { return NextResponse.json({ ids: await readIds() }, { headers: { 'Cache-Control': 'no-store' } }); }
  catch (err: any) { return NextResponse.json({ error: err.message }, { status: 500 }); }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const id = Number(body.customer_id);
    if (!(id > 0)) return NextResponse.json({ error: 'customer_id required' }, { status: 400 });
    const ids = new Set(await readIds());
    if (body.stop) ids.add(id); else ids.delete(id);
    const list = Array.from(ids).sort((a, b) => a - b);
    const user = (await currentUser(req))?.username || '';
    const { error } = await db.from('bank_milan_settings').upsert({ key: KEY, value: JSON.stringify(list), set_by: user, set_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw new Error(error.message);
    return NextResponse.json({ ids: list });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
