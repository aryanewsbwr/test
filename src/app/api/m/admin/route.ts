import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin as db } from '@/lib/supabaseAdmin';
import { refuseWithout, getAllUsers, saveUserPermissions } from '@/lib/auth';
import { appAccessOf, cleanAccess } from '@/lib/appAccess';
import { MOBILE_TABLE, hashPin, isPin, explainMissing, appDevicesOf, AppDevice } from '@/lib/mobile';

export const dynamic = 'force-dynamic';

// User Account screen: a user's staff-app settings (never the PIN itself)
// GET ?user_id=x -> { username, has_pin, region_ids, collect_id, access, devices }
export async function GET(req: NextRequest) {
  const refused = await refuseWithout(req, 'can_manage_users');
  if (refused) return refused;
  const userId = String(req.nextUrl.searchParams.get('user_id') || '');
  if (!userId) return NextResponse.json({ error: 'user_id required' }, { status: 400 });
  const { data, error } = await db.from(MOBILE_TABLE).select('pin_hash, region_ids, collect_id').eq('user_id', userId).maybeSingle();
  if (error) return NextResponse.json({ error: explainMissing(error.message) }, { status: 500 });
  const user = (await getAllUsers()).find(u => u.id === userId);
  return NextResponse.json({
    username: user?.username || '', has_pin: !!data?.pin_hash, region_ids: data?.region_ids || [], collect_id: data?.collect_id ?? null,
    access: appAccessOf(user),
    // A PIN change logs every device out, so with no PIN no device is logged in
    devices: data?.pin_hash ? appDevicesOf(user) : []
  });
}

// POST { user_id, pin?, clear_pin?, region_ids, collect_id, access? }   save the settings
// POST { user_id, logout_device: id } | { user_id, logout_all: true }  log a phone / all phones out
// POST { user_id, logout_everywhere: true }  every phone and every desktop login
export async function POST(req: NextRequest) {
  const refused = await refuseWithout(req, 'can_manage_users');
  if (refused) return refused;
  const body = await req.json().catch(() => ({}));
  const userId = String(body.user_id || '');
  if (!userId) return NextResponse.json({ error: 'user_id required' }, { status: 400 });

  try {
    // Everywhere: every phone / tablet and every desktop login made before now (within about a minute)
    if (body.logout_everywhere) {
      await saveUserPermissions(userId, p => ({ ...p, app_devices: [], logout_before: new Date().toISOString() }));
      return NextResponse.json({ ok: true, devices: [] });
    }
    if (body.logout_device || body.logout_all) {
      const left = await saveUserPermissions(userId, p => ({
        ...p, app_devices: body.logout_all ? [] : ((p.app_devices as AppDevice[]) || []).filter(d => d.id !== String(body.logout_device))
      }));
      return NextResponse.json({ ok: true, devices: left.app_devices });
    }

    const pin = String(body.pin ?? '').trim();
    if (pin && !isPin(pin)) return NextResponse.json({ error: 'पिन 4 अंकों का हो' }, { status: 400 });
    const row: any = {
      user_id: userId,
      region_ids: (Array.isArray(body.region_ids) ? body.region_ids : []).map(Number).filter((n: number) => n > 0),
      collect_id: Number(body.collect_id) || null,
      updated_at: new Date().toISOString()
    };
    if (pin) Object.assign(row, { pin_hash: hashPin(userId, pin), fails: 0, locked_until: null });
    if (body.clear_pin) Object.assign(row, { pin_hash: null });
    const { error } = await db.from(MOBILE_TABLE).upsert(row, { onConflict: 'user_id' });
    if (error) return NextResponse.json({ error: explainMissing(error.message) }, { status: 500 });

    // The Read / Write per part; a new or removed PIN also empties the device list (those logins have ended)
    const pinChanged = !!pin || !!body.clear_pin;
    const hasAccess = body.access && typeof body.access === 'object';
    if (hasAccess || pinChanged) {
      await saveUserPermissions(userId, p => ({
        ...p,
        ...(hasAccess ? { app_access: cleanAccess(body.access) } : {}),
        ...(pinChanged ? { app_devices: [] } : {})
      }));
    }
    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Not saved' }, { status: 500 });
  }
}
