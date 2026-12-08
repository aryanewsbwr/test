import { NextRequest, NextResponse } from 'next/server';

// Keep-awake (8 Dec 2026): every screen's server part sleeps on its own after a few idle minutes, and the
// first call after that takes about 3 s. A call with only ?warm=1 wakes that part: it answers at once,
// before any login check, and gives back no data. The website (while open) and an outside timer call these.
export { WARM_PATHS } from './warmPaths';

export const isWarmCall = (req: NextRequest) =>
  req.method === 'GET' && req.nextUrl.searchParams.get('warm') === '1' && req.nextUrl.searchParams.size === 1;

export const warmReply = () => NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
