// "Log out everywhere" (User Account): logins made before the user's logout_before time are refused, on the
// desktop and in the staff app. The middleware runs on the edge, so it asks the database itself, and keeps the
// answer for a minute per server (so a log-out takes effect within about a minute, and no click waits).
const KEEP_MS = 60_000;
const memory = new Map<string, { at: number; before: number }>();

export async function logoutBefore(userId: string): Promise<number> {
  const hit = memory.get(userId);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.before;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let before = 0;
  if (url && key) {
    try {
      const res = await fetch(`${url}/rest/v1/app_users?select=permissions&id=eq.${encodeURIComponent(userId)}`, {
        headers: { apikey: key, Authorization: `Bearer ${key}` }, cache: 'no-store'
      });
      if (res.ok) {
        const rows = await res.json();
        const raw = rows?.[0]?.permissions;
        const perms = typeof raw === 'string' ? JSON.parse(raw) : raw;
        before = Date.parse(perms?.logout_before || '') || 0;
      }
    } catch { /* the database could not be asked: the login is let through, as before this check existed */ }
  }
  memory.set(userId, { at: Date.now(), before });
  return before;
}
