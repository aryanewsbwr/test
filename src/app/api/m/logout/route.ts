import { NextRequest, NextResponse } from 'next/server';
import { saveUserPermissions } from '@/lib/auth';
import { APP_COOKIE, clearSessionCookie, isAppScope, readSession } from '@/lib/session';
import { AppDevice } from '@/lib/mobile';

export const dynamic = 'force-dynamic';

// The staff app's own logout: this phone comes off the user's device list, and its login cookie is cleared
export async function POST(req: NextRequest) {
  const session = await readSession(req.cookies.get(APP_COOKIE)?.value);
  if (session && isAppScope(session.scope)) {
    const deviceId = String(session.scope.split('-')[2] || '');
    await saveUserPermissions(session.userId, p => ({ ...p, app_devices: ((p.app_devices as AppDevice[]) || []).filter(d => d.id !== deviceId) })).catch(() => null);
  }
  const res = NextResponse.json({ ok: true });
  clearSessionCookie(res, APP_COOKIE);
  return res;
}
