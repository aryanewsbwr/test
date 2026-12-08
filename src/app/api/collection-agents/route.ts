import { NextRequest, NextResponse } from 'next/server';
import { isWarmCall, warmReply } from '@/lib/warm';
import { refuseWithout } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { fySuffix } from '@/lib/financialYear';
import { isClosedCustomer } from '@/lib/closedCustomer';

export const dynamic = 'force-dynamic';

// The collect table keeps the old software's column name Collect_id
const toAgent = (row: any) => ({
  collect_id: row.Collect_id,
  name: row.name || '',
  address: row.address || '',
  city: row.city || '',
  phone: row.phone || '',
  mobile: row.mobile || ''
});

// ?active=1: only collectors still working - the name does not start with Z (closed, like closed customers)
// and a receipt book is allotted to them this year. ?open=1: only the Z rule (for allotting a new book).
// Without either: everyone (the Collection Agent master, where closed ones can still be edited).
export async function GET(req: NextRequest) {
  if (isWarmCall(req)) return warmReply(); // keep-awake, no data (lib/warm)
  const { searchParams } = new URL(req.url);
  const { data, error } = await supabaseAdmin.from('collect').select('*').order('Collect_id', { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  let agents = (data || []).map(toAgent);
  if (searchParams.get('active') === '1' || searchParams.get('open') === '1') agents = agents.filter(a => a.name && !isClosedCustomer(a.name));
  if (searchParams.get('active') === '1') {
    const { data: books, error: bookError } = await supabaseAdmin.from(`receiptissue${fySuffix()}`).select('Collect_id').limit(10000);
    // If the books can't be read, the Z rule alone still applies
    if (!bookError) {
      const withBook = new Set((books || []).map((b: any) => Number(b.Collect_id)));
      agents = agents.filter(a => withBook.has(Number(a.collect_id)));
    }
  }
  return NextResponse.json({ agents });
}

export async function POST(req: NextRequest) {
  const refused = await refuseWithout(req, 'can_access_master');
  if (refused) return refused;
  try {
    const body = await req.json();
    const name = String(body.name || '').trim();
    if (!name) return NextResponse.json({ error: 'Collection Agent Name cannot be empty' }, { status: 400 });

    const { data: all, error: readError } = await supabaseAdmin.from('collect').select('Collect_id, name');
    if (readError) throw new Error(readError.message);

    const id = Number(body.collect_id) || 0;
    if ((all || []).some(a => a.name?.trim().toLowerCase() === name.toLowerCase() && a.Collect_id !== id)) {
      return NextResponse.json({ error: `Collection Agent "${name}" already exists` }, { status: 400 });
    }

    const row = {
      name,
      address: String(body.address || '').trim(),
      city: String(body.city || '').trim(),
      phone: String(body.phone || '').trim(),
      mobile: String(body.mobile || '').trim()
    };

    if (id) {
      const { data, error } = await supabaseAdmin.from('collect').update(row).eq('Collect_id', id).select();
      if (error) throw new Error(error.message);
      if (!data?.length) return NextResponse.json({ error: 'Collection Agent not found' }, { status: 404 });
      return NextResponse.json({ agent: toAgent(data[0]) });
    }

    const nextId = Math.max(0, ...(all || []).map(a => Number(a.Collect_id) || 0)) + 1;
    const { data, error } = await supabaseAdmin.from('collect').insert({ Collect_id: nextId, ...row }).select();
    if (error) throw new Error(error.message);
    return NextResponse.json({ agent: toAgent(data![0]) });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const refused = await refuseWithout(req, 'can_access_master');
  if (refused) return refused;
  const id = Number(req.nextUrl.searchParams.get('id'));
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

  const { data, error } = await supabaseAdmin.from('collect').delete().eq('Collect_id', id).select();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data?.length) return NextResponse.json({ error: 'Collection Agent not found' }, { status: 404 });
  return NextResponse.json({ success: true });
}
