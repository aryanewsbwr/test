import type { NextRequest, NextResponse } from 'next/server';

// Signed login cookie. Middleware runs on the edge runtime, so this file uses Web Crypto only.
export const SESSION_COOKIE = 'ana_session';
// The staff app (/m, /t) has its own login cookie: logging into the app never logs the desktop out (or the
// other way round), and a phone with only the app login has no desktop login at all
export const APP_COOKIE = 'ana_app';

const SESSION_SECONDS = 7 * 24 * 60 * 60;
// A staff-app login (username + PIN on a phone or tablet) does not run out: it lasts until that browser's
// data is cleared, the user is turned off, or their PIN is changed in Master > User Account
export const APP_SESSION_SECONDS = 10 * 365 * 24 * 60 * 60;
// The scope of a staff-app login: "app-" + the start of the PIN's hash (a new PIN ends old logins) + "-" + the
// device's id (that device can be logged out from User Account)
export const isAppScope = (scope: string | null | undefined) => /^app-[0-9a-f]+(-[0-9a-f]+)?$/.test(String(scope || ''));

async function signingKey(): Promise<CryptoKey> {
  const secret = process.env.SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error('SESSION_SECRET or SUPABASE_SERVICE_ROLE_KEY must be set');
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string) {
  return Uint8Array.from((hex.match(/../g) || []).map(pair => parseInt(pair, 16)));
}

export interface SessionOptions { scope?: string; seconds?: number; cookie?: string }

// id.expires.signature, or id.expires.scope.signature for a staff-app login (the scope is signed too)
export async function createSessionToken(userId: string, opts: SessionOptions = {}): Promise<string> {
  const expires = Math.floor(Date.now() / 1000) + (opts.seconds || SESSION_SECONDS);
  const scope = opts.scope && /^[a-z0-9-]+$/.test(opts.scope) ? opts.scope : '';
  const body = `${encodeURIComponent(userId)}.${expires}${scope ? `.${scope}` : ''}`;
  const signature = await crypto.subtle.sign('HMAC', await signingKey(), new TextEncoder().encode(body));
  return `${body}.${toHex(signature)}`;
}

// The user id and scope inside a valid, unexpired token, otherwise null
export async function readSession(token: string | undefined): Promise<{ userId: string; scope: string; issuedAt: number } | null> {
  const parts = (token || '').split('.');
  if (parts.length !== 3 && parts.length !== 4) return null;
  const signature = parts[parts.length - 1];
  const [encodedId, expires] = parts;
  const scope = parts.length === 4 ? parts[2] : '';
  if (!encodedId || !expires || !/^[0-9a-f]{64}$/.test(signature || '')) return null;
  if (Number(expires) * 1000 <= Date.now()) return null;

  try {
    const valid = await crypto.subtle.verify(
      'HMAC',
      await signingKey(),
      fromHex(signature),
      new TextEncoder().encode(parts.slice(0, -1).join('.'))
    );
    // When the login was made (ms): its end minus how long that kind of login lasts
    const issuedAt = (Number(expires) - (isAppScope(scope) ? APP_SESSION_SECONDS : SESSION_SECONDS)) * 1000;
    return valid ? { userId: decodeURIComponent(encodedId), scope, issuedAt } : null;
  } catch {
    return null;
  }
}

// The user id inside a valid, unexpired token, otherwise null
export async function readSessionToken(token: string | undefined): Promise<string | null> {
  return (await readSession(token))?.userId ?? null;
}

function isHttps(req: NextRequest): boolean {
  const forwarded = req.headers.get('x-forwarded-proto')?.split(',')[0].trim();
  return (forwarded || req.nextUrl.protocol.replace(':', '')) === 'https';
}

export async function setSessionCookie(res: NextResponse, req: NextRequest, userId: string, opts: SessionOptions = {}) {
  res.cookies.set(opts.cookie || SESSION_COOKIE, await createSessionToken(userId, opts), {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps(req),
    path: '/',
    maxAge: opts.seconds || SESSION_SECONDS
  });
}

export function clearSessionCookie(res: NextResponse, cookie: string = SESSION_COOKIE) {
  res.cookies.set(cookie, '', { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 0 });
}
