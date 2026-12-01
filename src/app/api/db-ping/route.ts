import { NextRequest, NextResponse } from 'next/server';
import { lookup } from 'dns/promises';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { refuseWithout } from '@/lib/auth';

export const dynamic = 'force-dynamic';

// Admin only: how long one database read takes from the server, and where the database is (for speed work)
export async function GET(req: NextRequest) {
  const refused = await refuseWithout(req, 'can_manage_users');
  if (refused) return refused;
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t = Date.now();
    await supabaseAdmin.from('region').select('region_id').limit(1);
    times.push(Date.now() - t);
  }
  const host = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://x').hostname;
  const ip = await lookup(host).then(r => r.address).catch(() => '');
  const res = await fetch(`https://${host}/rest/v1/`, { method: 'HEAD' }).catch(() => null);
  return NextResponse.json({
    server_region: process.env.VERCEL_REGION || '', read_ms: times, db_ip: ip,
    db_edge: res?.headers.get('cf-ray') || '', db_region_header: res?.headers.get('x-region') || res?.headers.get('sb-project-region') || ''
  });
}
