import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin as db } from '@/lib/supabaseAdmin';
import crypto from 'crypto';
import { getAllUsers, saveUserPermissions } from '@/lib/auth';
import { APP_COOKIE, APP_SESSION_SECONDS, setSessionCookie } from '@/lib/session';
import { MOBILE_TABLE, hashPin, isPin, staffRow, explainMissing, appScopeFor, deviceLabel, AppDevice } from '@/lib/mobile';

export const dynamic = 'force-dynamic';

const MAX_TRIES = 5;
const LOCK_MINUTES = 15;
const WRONG = 'गलत यूज़र नेम या पिन';

// POST { username, pin } -> the staff app (/m phone, /t tablet) logs in with the username and 4-digit PIN set
// in Master > User Account. The login stays until the browser's data is cleared, the user is turned off,
// or the PIN is changed. Five wrong PINs lock that username for 15 minutes.
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const username = String(body.username || '').trim().toLowerCase();
    const pin = String(body.pin || '');
    if (!username || !isPin(pin)) return NextResponse.json({ error: 'यूज़र नेम और 4 अंकों का पिन डालें' }, { status: 400 });

    const user = (await getAllUsers()).find(u => u.username.toLowerCase() === username && u.is_active !== false);
    const staff = user ? await staffRow(user.id) : null;
    // The same answer for an unknown username and a username without a PIN, so names can't be guessed
    if (!user || !staff?.pin_hash) return NextResponse.json({ error: WRONG }, { status: 401 });

    if (staff.locked_until && new Date(staff.locked_until).getTime() > Date.now()) {
      const mins = Math.ceil((new Date(staff.locked_until).getTime() - Date.now()) / 60000);
      return NextResponse.json({ error: `बहुत बार गलत पिन। ${mins} मिनट बाद फिर कोशिश करें।` }, { status: 429 });
    }

    if (hashPin(user.id, pin) !== staff.pin_hash) {
      const fails = (staff.fails || 0) + 1;
      const lock = fails >= MAX_TRIES;
      await db.from(MOBILE_TABLE).update({
        fails: lock ? 0 : fails,
        locked_until: lock ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : null
      }).eq('user_id', user.id);
      return NextResponse.json({
        error: lock ? `बहुत बार गलत पिन। ${LOCK_MINUTES} मिनट बाद फिर कोशिश करें।` : `${WRONG} (${MAX_TRIES - fails} बार और)`
      }, { status: 401 });
    }

    if (staff.fails || staff.locked_until) {
      await db.from(MOBILE_TABLE).update({ fails: 0, locked_until: null }).eq('user_id', user.id);
    }
    // This phone / tablet goes on the user's device list in User Account, where it can be logged out
    const now = new Date().toISOString();
    const device: AppDevice = { id: crypto.randomBytes(4).toString('hex'), label: deviceLabel(req.headers.get('user-agent') || ''), at: now, last: now };
    await saveUserPermissions(user.id, p => ({ ...p, app_devices: [device, ...((p.app_devices as AppDevice[]) || [])].slice(0, 10) }));
    const res = NextResponse.json({ ok: true, name: user.name });
    await setSessionCookie(res, req, user.id, { scope: appScopeFor(staff.pin_hash, device.id), seconds: APP_SESSION_SECONDS, cookie: APP_COOKIE });
    return res;
  } catch (err: any) {
    return NextResponse.json({ error: explainMissing(err.message || 'Login failed') }, { status: 500 });
  }
}
