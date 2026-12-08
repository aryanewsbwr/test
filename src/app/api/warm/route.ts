import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin as db } from '@/lib/supabaseAdmin';
import { WARM_PATHS } from '@/lib/warmPaths';

export const dynamic = 'force-dynamic';

// Keep-awake: the website (every 4 minutes while open) and an outside timer call this, so the server never
// has to wake up when someone starts work. It reads one tiny row count and gives back no data, so it needs
// no login. ?all=1 also wakes every screen's own server part (each sleeps on its own): one address for a timer.
export async function GET(req: NextRequest) {
  const t = Date.now();
  const all = req.nextUrl.searchParams.get('all') === '1';
  const [{ error }, parts] = await Promise.all([
    db.from('collect').select('Collect_id', { count: 'exact', head: true }),
    all
      ? Promise.all(WARM_PATHS.map(async p => {
          const s = Date.now();
          const r = await fetch(`${req.nextUrl.origin}${p}?warm=1`, { cache: 'no-store' }).catch(() => null);
          return [p, r?.ok ? Date.now() - s : -1] as const;
        }))
      : Promise.resolve([] as (readonly [string, number])[])
  ]);
  return NextResponse.json({ ok: !error, ms: Date.now() - t, ...(all ? { parts: Object.fromEntries(parts) } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
}
