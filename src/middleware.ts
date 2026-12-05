import { NextRequest, NextResponse } from 'next/server';
import { isAppScope, readSession, SESSION_COOKIE } from '@/lib/session';

// Meta calls the webhook without a login; it checks its own signature.
// The staff app's login checks a username and PIN before anyone is logged in.
const OPEN_PATHS = ['/api/auth/login', '/api/auth/logout', '/api/webhooks/whatsapp', '/api/m/login', '/api/warm'];
// Keep-awake for the server parts that run on their own (longer time limits): only ?warm=1, which answers
// before any login check and gives back no data
const WARM_PATHS = ['/api/bank-milan', '/api/billing'];

// A staff-app login (username + PIN) reaches only the staff app's own server calls, never the
// desktop screens' data (customers, receipts, the database pass-through, /data files)
const APP_ALLOWED = (path: string) => path.startsWith('/api/m/') || path === '/api/auth/logout';

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (OPEN_PATHS.includes(path)) return NextResponse.next();
  if (WARM_PATHS.includes(path) && req.method === 'GET' && req.nextUrl.searchParams.get('warm') === '1' && req.nextUrl.searchParams.size === 1) return NextResponse.next();

  const session = await readSession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: 'Please log in again' }, { status: 401 });
  if (isAppScope(session.scope) && !APP_ALLOWED(path)) {
    return NextResponse.json({ error: 'यह स्टाफ ऐप का लॉगिन है — यहाँ इसकी अनुमति नहीं' }, { status: 403 });
  }
  return NextResponse.next();
}

// /data holds the customer and hawker files the screens load
export const config = {
  matcher: ['/api/:path*', '/data/:path*']
};
