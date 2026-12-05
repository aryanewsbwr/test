import { NextResponse } from 'next/server';
import { supabaseAdmin as db } from '@/lib/supabaseAdmin';

export const dynamic = 'force-dynamic';

// Keep-awake: the website (every 4 minutes while open) and a GitHub schedule (every 5 minutes in working
// hours) call this, so the server never has to wake up when someone starts work. It reads one tiny row
// count and gives back no data, so it needs no login.
export async function GET() {
  const t = Date.now();
  const { error } = await db.from('collect').select('Collect_id', { count: 'exact', head: true });
  return NextResponse.json({ ok: !error, ms: Date.now() - t }, { headers: { 'Cache-Control': 'no-store' } });
}
