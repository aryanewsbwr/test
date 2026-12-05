'use client';
// While the website or the staff app is open, a tiny call every 4 minutes keeps the server awake, so nobody
// waits for it to start up (it falls asleep after a few idle minutes). Only while the page is on screen.
let started = false;
export function startKeepAwake() {
  if (started || typeof window === 'undefined') return;
  started = true;
  const ping = () => { if (document.visibilityState === 'visible') fetch('/api/warm', { cache: 'no-store' }).catch(() => { /* next time */ }); };
  window.setInterval(ping, 4 * 60_000);
  // Back on screen after a while (laptop opened, tab switched back): wake it at once
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') ping(); });
}
