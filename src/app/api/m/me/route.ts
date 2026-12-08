import { NextRequest, NextResponse } from 'next/server';
import { isWarmCall, warmReply } from '@/lib/warm';
import { supabaseAdmin as db } from '@/lib/supabaseAdmin';
import { fySuffix } from '@/lib/financialYear';
import { mobileCaller, todayIndia, regionNames, appDevicesOf, AppDevice } from '@/lib/mobile';
import { saveUserPermissions } from '@/lib/auth';

export const dynamic = 'force-dynamic';

// Who is using the app, what they may do, their lines, and what they collected today
export async function GET(req: NextRequest) {
  if (isWarmCall(req)) return warmReply(); // keep-awake, no data (lib/warm)
  const caller = await mobileCaller(req);
  if (caller instanceof NextResponse) return caller;
  const { user } = caller;
  // When this phone was last used, for its line in User Account (written at most once an hour)
  const mineNow = appDevicesOf(user).find(d => d.id === caller.deviceId);
  if (mineNow && (!mineNow.last || Date.now() - Date.parse(mineNow.last) > 3600_000)) {
    const now = new Date().toISOString();
    saveUserPermissions(user.id, p => ({ ...p, app_devices: ((p.app_devices as AppDevice[]) || []).map(d => (d.id === caller.deviceId ? { ...d, last: now } : d)) })).catch(() => null);
  }
  const today = todayIndia();

  const { data: mine } = await db.from(`receipt${fySuffix()}`).select('mal_recp_amt, remarks')
    .eq('recp_date', today.ddmmyyyy).ilike('remarks', `%"entered_by":"${user.id.replace(/[%_"]/g, '')}"%`);
  const amount = (mine || []).reduce((s: number, r: any) => s + Number(r.mal_recp_amt || 0), 0);

  const names = await regionNames();
  const lines = Array.from(names.entries())
    .filter(([id]) => !caller.regions || caller.regions.includes(id))
    .map(([id, name]) => ({ region_id: id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  return NextResponse.json({
    id: user.id,
    name: user.name || user.username,
    // What this user may read / write in each part of the app (Master > User Account)
    access: caller.access,
    can_collect: caller.access.payments.write,
    can_stop: caller.access.papers.write,
    lines,
    today: { amount: Math.round(amount * 100) / 100, count: (mine || []).length }
  });
}
