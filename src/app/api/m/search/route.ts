import { isClosedCustomer, wantsClosed } from '@/lib/closedCustomer';
import { isWarmCall, warmReply } from '@/lib/warm';
import { NextRequest, NextResponse } from 'next/server';
import { refuseApp, mobileCaller, searchList, matchCustomers } from '@/lib/mobile';

export const dynamic = 'force-dynamic';

// GET ?q=शर्मा | sharma | 5179 | 98290 -> { customers: [{ customer_id, name, name_eng, region }] }
export async function GET(req: NextRequest) {
  if (isWarmCall(req)) return warmReply(); // keep-awake, no data (lib/warm)
  const caller = await mobileCaller(req);
  if (caller instanceof NextResponse) return caller;
  const refused = refuseApp(caller, 'customers', 'read');
  if (refused) return refused;
  try {
    const q = String(req.nextUrl.searchParams.get('q') || '').slice(0, 60);
    // Closed customers (ZVijay...) only when the search asks for them (number, or starts with z)
    const closedToo = wantsClosed(q);
    const list = (await searchList()).filter(e => (!caller.regions || caller.regions.includes(e.card.region_id)) && (closedToo || !isClosedCustomer(e.card.name_eng)));
    return NextResponse.json({ customers: matchCustomers(list, q) });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Search failed' }, { status: 500 });
  }
}
