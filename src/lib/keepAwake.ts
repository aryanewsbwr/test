'use client';
// While the website or the staff app is open, a tiny call every 4 minutes keeps the server awake, so nobody
// waits for it to start up (it falls asleep after a few idle minutes). Only while the page is on screen.
import { WARM_PATHS } from './warmPaths';

let started = false;
export function startKeepAwake() {
  if (started || typeof window === 'undefined') return;
  started = true;
  // Every screen's server part sleeps on its own, so each one is woken (tiny ?warm=1 calls, no data)
  const ping = () => {
    if (document.visibilityState !== 'visible') return;
    for (const path of ['/api/warm', ...WARM_PATHS.map(p => `${p}?warm=1`)]) fetch(path, { cache: 'no-store' }).catch(() => { /* next time */ });
  };
  ping(); // at once when the website opens, so the screens opened next are already awake
  window.setInterval(ping, 4 * 60_000);
  // Back on screen after a while (laptop opened, tab switched back): wake it at once
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') ping(); });
}
