import { NextRequest, NextResponse } from 'next/server';
import { APP_COOKIE, isAppScope, readSession, SESSION_COOKIE } from '@/lib/session';
import { logoutBefore } from '@/lib/logoutEverywhere';

// Meta calls the webhook without a login; it checks its own signature.
// The staff app's login checks a username and PIN before anyone is logged in; its logout always works.
const OPEN_PATHS = ['/api/auth/login', '/api/auth/logout', '/api/webhooks/whatsapp', '/api/m/login', '/api/m/logout', '/api/warm'];
// Keep-awake for the server parts that run on their own (longer time limits): only ?warm=1, which answers
// before any login check and gives back no data
const WARM_PATHS = ['/api/bank-milan', '/api/billing'];

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (OPEN_PATHS.includes(path)) return NextResponse.next();
  if (WARM_PATHS.includes(path) && req.method === 'GET' && req.nextUrl.searchParams.get('warm') === '1' && req.nextUrl.searchParams.size === 1) return NextResponse.next();

  // The staff app's calls need the app login (username + PIN); everything else needs the desktop login.
  // So a phone with the app login reaches only the app, and the desktop login is never used by the app.
  // (/api/m/admin is the desktop's User Account screen, so it goes with the desktop login)
  if (path.startsWith('/api/m/') && path !== '/api/m/admin') {
    const app = await readSession(req.cookies.get(APP_COOKIE)?.value);
    if (app && isAppScope(app.scope) && app.issuedAt >= await logoutBefore(app.userId)) return NextResponse.next();
    return NextResponse.json({ error: 'फिर से लॉगिन करें' }, { status: 401 });
  }
  const session = await readSession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session || isAppScope(session.scope)) return NextResponse.json({ error: 'Please log in again' }, { status: 401 });
  // Logged out everywhere from User Account after this login was made
  if (session.issuedAt < await logoutBefore(session.userId)) return NextResponse.json({ error: 'Please log in again' }, { status: 401 });
  return NextResponse.next();
}

// /data holds the customer and hawker files the screens load
export const config = {
  matcher: ['/api/:path*', '/data/:path*']
};
