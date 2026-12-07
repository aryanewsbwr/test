// Staff app (/m, /t): Read / Write per part (src/lib/appAccess.ts) and the staff-app login cookie (src/lib/session.ts)
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-only-for-this-test';
import { appAccessOf, cleanAccess } from '../src/lib/appAccess';
import { createSessionToken, readSession, readSessionToken, isAppScope, APP_SESSION_SECONDS } from '../src/lib/session';

let failed = 0;
const eq = (name: string, got: any, want: any) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) failed++;
  console.log(`${a === b ? 'ok  ' : 'FAIL'} ${name}${a === b ? '' : `: ${a} (want ${b})`}`);
};

(async () => {
  // Access rules
  eq('nothing ticked: nothing allowed', cleanAccess({}).payments, { read: false, write: false });
  eq('a read-only part never keeps Write', cleanAccess({ dues: { read: true, write: true } }).dues, { read: true, write: false });
  eq('receipts Write turns customer search on', cleanAccess({ payments: { write: true } }).customers, { read: true, write: false });
  eq('bills Read turns customer search on', cleanAccess({ bills: { read: true } }).customers.read, true);
  eq('only the dues list: customer search stays off', cleanAccess({ dues: { read: true } }).customers.read, false);
  eq('admin: everything', appAccessOf({ role: 'admin', permissions: {} }).papers, { read: true, write: true });
  eq('saved access is used', appAccessOf({ role: 'hawker', permissions: { can_collect: true, app_access: { dues: { read: true } } } }).payments, { read: false, write: false });
  eq('older user: collect switch = receipts Write', appAccessOf({ role: 'hawker', permissions: { can_collect: true, can_mark_discontinue: false } }).payments, { read: true, write: true });
  eq('older user: no start/stop switch = papers Read only', appAccessOf({ role: 'hawker', permissions: { can_collect: true, can_mark_discontinue: false } }).papers, { read: true, write: false });

  // Login cookie
  const desk = await createSessionToken('user_1');
  eq('desktop login: id read back, no scope', await readSession(desk).then(s => s && { userId: s.userId, scope: s.scope }), { userId: 'user_1', scope: '' });
  const app = await createSessionToken('user_2', { scope: 'app-abc123def456', seconds: APP_SESSION_SECONDS });
  eq('app login: id and scope read back', await readSession(app).then(s => s && { userId: s.userId, scope: s.scope }), { userId: 'user_2', scope: 'app-abc123def456' });
  eq('app login: still valid', await readSessionToken(app), 'user_2');
  eq('app login lasts about 10 years', Math.round((Number(app.split('.')[1]) * 1000 - Date.now()) / (365 * 86400000)), 10);
  eq('scope is a staff-app scope', isAppScope('app-abc123def456'), true);
  eq('no scope is not', isAppScope(''), false);
  eq('a staff-app scope with a device id', isAppScope('app-abc123def456-0a1b2c3d'), true);
  eq('a made-up scope is not', isAppScope('admin'), false);
  const [id, exp, , sig] = app.split('.');
  eq('removing the scope breaks the signature (cannot turn an app login into a desktop one)', await readSession(`${id}.${exp}.${sig}`), null);
  eq('changing the scope breaks the signature', await readSession(`${id}.${exp}.app-000000000000.${sig}`), null);
  const old = await createSessionToken('user_3', { seconds: -10 });
  eq('expired login refused', await readSession(old), null);

  if (failed) { console.log(`app access: ${failed} FAILED`); process.exit(1); }
  console.log('app access: all checks passed');
})();
