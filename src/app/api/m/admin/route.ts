import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin as db } from '@/lib/supabaseAdmin';
import { refuseWithout, getAllUsers, usersDb, forgetUsers } from '@/lib/auth';
import { appAccessOf, cleanAccess } from '@/lib/appAccess';
import { MOBILE_TABLE, hashPin, isPin, explainMissing } from '@/lib/mobile';

export const dynamic = 'force-dynamic';

// User Permissions screen: a user's mobile-app settings (never the PIN itself)
// GET ?user_id=x -> { username, has_pin, region_ids, collect_id, access }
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
    access: appAccessOf(user)
  });
}

// POST { user_id, pin?, clear_pin?, region_ids, collect_id, access? }
export async function POST(req: NextRequest) {
  const refused = await refuseWithout(req, 'can_manage_users');
  if (refused) return refused;
  const body = await req.json().catch(() => ({}));
  const userId = String(body.user_id || '');
  if (!userId) return NextResponse.json({ error: 'user_id required' }, { status: 400 });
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

  // What the user may read / write in each part of the app, kept with their other permissions
  if (body.access && typeof body.access === 'object') {
    const user = (await getAllUsers()).find(u => u.id === userId);
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });
    const permissions = { ...(user.permissions || {}), app_access: cleanAccess(body.access) };
    const users = await usersDb();
    const { error: permError } = await users.from('app_users').update({ permissions: JSON.stringify(permissions), updated_at: new Date().toISOString() }).eq('id', userId);
    if (permError) return NextResponse.json({ error: `App access not saved: ${permError.message}` }, { status: 500 });
    forgetUsers();
  }
  return NextResponse.json({ ok: true });
}
