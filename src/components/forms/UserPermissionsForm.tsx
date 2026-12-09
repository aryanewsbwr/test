'use client';

import React, { useState, useEffect } from 'react';
import { useWindowActive } from '@/components/MdiWindow';
import { AppUser, UserPermissions } from '@/lib/auth';
import { APP_PARTS, AppAccess, AppPart, cleanAccess } from '@/lib/appAccess';
import { Hawker } from '@/lib/types';

// Master > User Account (Rahul, 5 Dec 2026: "very hard to understand", made simple). Two kinds of users:
//  📱 Staff App (phone /m, tablet /t): name, username + 4-digit PIN, the phones they are logged in on (each
//     can be logged out here), what they may Read / Write in each part of the app, their lines and receipt book.
//  🖥 Desktop: name, username + password, role and the desktop screens they may use (and, if wanted, the app too).
// One Save button saves everything on the page.

interface Props {
  isOpen?: boolean;
  onClose: () => void;
  hawkers?: Hawker[];
}

type Kind = 'app' | 'desktop';
type DesktopRole = 'admin' | 'operator' | 'billing';
interface Device { id: string; label: string; at: string; last?: string }

const DESKTOP_PERMS: { key: keyof UserPermissions; label: string }[] = [
  { key: 'can_collect', label: 'रसीद / पैसे जमा' },
  { key: 'can_view_delivery', label: 'डिलीवरी शीट' },
  { key: 'can_mark_discontinue', label: 'अखबार बंद / चालू' },
  { key: 'can_retail_sale', label: 'फुटकर बिक्री' },
  { key: 'can_access_master', label: 'मास्टर (ग्राहक, अखबार, दरें)' },
  { key: 'can_billing', label: 'बिल बनाना' },
  { key: 'can_reports', label: 'रिपोर्ट' },
  { key: 'can_manage_users', label: 'यूज़र अकाउंट' }
];
const ROLE_PERMS: Record<DesktopRole, UserPermissions> = {
  admin: { can_collect: true, can_view_delivery: true, can_mark_discontinue: true, can_retail_sale: true, can_access_master: true, can_billing: true, can_reports: true, can_manage_users: true },
  operator: { can_collect: true, can_view_delivery: true, can_mark_discontinue: true, can_retail_sale: true, can_access_master: true, can_billing: false, can_reports: true, can_manage_users: false },
  billing: { can_collect: false, can_view_delivery: true, can_mark_discontinue: false, can_retail_sale: false, can_access_master: false, can_billing: true, can_reports: true, can_manage_users: false }
};
// A staff-app user's desktop permissions are never used (an app login cannot open the desktop)
const APP_USER_PERMS: UserPermissions = { can_collect: false, can_view_delivery: false, can_mark_discontinue: false, can_retail_sale: false, can_access_master: false, can_billing: false, can_reports: false, can_manage_users: false };

const kindOf = (u: AppUser): Kind => (u.role === 'hawker' ? 'app' : 'desktop');
const when = (iso?: string) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const input = 'w-full px-2 py-1 border border-[#7F9DB9] bg-white text-black outline-none focus:border-[#0A246A]';
const Box = ({ n, title, note, children }: { n: number; title: string; note?: string; children: React.ReactNode }) => (
  <section className="bg-white border border-[#C9D3E3] rounded-md p-2.5 space-y-2">
    <div className="flex items-baseline gap-2">
      <span className="w-5 h-5 rounded-full bg-[#0A246A] text-white text-[11px] font-bold flex items-center justify-center shrink-0">{n}</span>
      <h3 className="font-bold text-[13px] text-[#0A246A]">{title}</h3>
      {note && <span className="text-[11px] text-slate-500">{note}</span>}
    </div>
    {children}
  </section>
);

export default function UserPermissionsForm({ onClose }: Props) {
  const windowActive = useWindowActive();
  const [users, setUsers] = useState<AppUser[]>([]);
  const [selected, setSelected] = useState<AppUser | null>(null);
  const [kind, setKind] = useState<Kind>('app');
  const [isNew, setIsNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  // Who they are
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [isActive, setIsActive] = useState(true);
  // Desktop
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<DesktopRole>('operator');
  const [perms, setPerms] = useState<UserPermissions>(ROLE_PERMS.operator);
  const [desktopAlsoApp, setDesktopAlsoApp] = useState(false);
  // Staff app
  const [pin, setPin] = useState('');
  const [hasPin, setHasPin] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const [access, setAccess] = useState<AppAccess>(cleanAccess({ customers: { read: true }, dues: { read: true }, bills: { read: true }, payments: { read: true, write: true } }));
  const [lines, setLines] = useState<number[]>([]);
  const [collectId, setCollectId] = useState('');
  const [regions, setRegions] = useState<{ region_id: number; region_name: string }[]>([]);
  const [agents, setAgents] = useState<{ collect_id: number; name: string }[]>([]);

  const isMainAdmin = !isNew && username === 'ananews';
  const usesApp = kind === 'app' || desktopAlsoApp || role === 'admin';
  const appAccessEditable = kind === 'app' || (desktopAlsoApp && role !== 'admin');

  const fetchUsers = async (): Promise<AppUser[]> => {
    const res = await fetch('/api/auth/users');
    const data = await res.json().catch(() => ({}));
    const list: AppUser[] = data.users || [];
    setUsers(list);
    return list;
  };

  useEffect(() => {
    fetchUsers().then(list => { if (list[0]) loadUser(list.find(u => u.role === 'hawker') || list[0]); });
    fetch('/api/regions').then(r => r.json()).then(j => setRegions((j.regions || []).map((r: any) => ({ region_id: Number(r.region_id), region_name: String(r.region_name || r.name || r.region_id) }))
      .filter((r: any) => !/^\s*z/i.test(r.region_name))
      .sort((a: any, b: any) => a.region_name.localeCompare(b.region_name, undefined, { numeric: true })))).catch(() => {});
    fetch('/api/collection-agents?active=1').then(r => r.json()).then(j => setAgents(j.agents || [])).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (windowActive.current && e.key === 'Escape') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, windowActive]);

  const resetApp = () => {
    setPin(''); setHasPin(false); setDevices([]); setLines([]); setCollectId('');
    setAccess(cleanAccess({ customers: { read: true }, dues: { read: true }, bills: { read: true }, payments: { read: true, write: true } }));
  };

  const loadAppSettings = async (userId: string) => {
    const j = await fetch(`/api/m/admin?user_id=${encodeURIComponent(userId)}`).then(r => r.json()).catch(() => ({ error: 'Could not read app settings' }));
    if (j.error) { setMsg({ text: j.error, error: true }); return null; }
    setHasPin(!!j.has_pin); setLines(j.region_ids || []); setCollectId(j.collect_id ? String(j.collect_id) : '');
    setAccess(cleanAccess(j.access)); setDevices(j.devices || []);
    return j;
  };

  const loadUser = async (u: AppUser) => {
    setSelected(u); setIsNew(false); setMsg(null);
    setKind(kindOf(u));
    setName(u.name || ''); setUsername(u.username); setIsActive(u.is_active !== false);
    setPassword('');
    const r = (u.role === 'hawker' ? 'operator' : u.role) as DesktopRole;
    setRole(r); setPerms(u.permissions || ROLE_PERMS[r]);
    resetApp();
    const j = await loadAppSettings(u.id);
    setDesktopAlsoApp(u.role !== 'hawker' && !!j?.has_pin);
  };

  const startNew = (k: Kind) => {
    setSelected(null); setIsNew(true); setKind(k); setMsg(null);
    setName(''); setUsername(''); setIsActive(true); setPassword('');
    setRole('operator'); setPerms(ROLE_PERMS.operator); setDesktopAlsoApp(false);
    resetApp();
  };

  const setPart = (part: AppPart, kindRW: 'read' | 'write', on: boolean) => setAccess(a => cleanAccess({ ...a, [part]: { ...a[part], [kindRW]: on } }));
  const forcedSearch = access.bills.read || access.payments.read || access.payments.write || access.papers.read || access.papers.write;

  const save = async () => {
    const uname = username.trim().toLowerCase();
    if (!name.trim()) { setMsg({ text: 'नाम लिखें', error: true }); return; }
    if (!/^[a-z0-9._-]{3,}$/.test(uname)) { setMsg({ text: 'यूज़र नेम कम से कम 3 अक्षर: a-z, 0-9, . _ - (बिना स्पेस)', error: true }); return; }
    if (kind === 'desktop' && isNew && !password.trim()) { setMsg({ text: 'डेस्कटॉप यूज़र के लिए पासवर्ड लिखें', error: true }); return; }
    if (pin && !/^\d{4}$/.test(pin)) { setMsg({ text: 'पिन 4 अंकों का हो', error: true }); return; }
    if (kind === 'app' && !hasPin && !pin) { setMsg({ text: 'स्टाफ ऐप यूज़र के लिए 4 अंकों का पिन लिखें', error: true }); return; }

    setBusy(true); setMsg(null);
    try {
      const res = await fetch('/api/auth/users', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: isNew ? undefined : selected?.id,
          username: uname,
          password: kind === 'desktop' && password.trim() ? password.trim() : undefined,
          name: name.trim(),
          role: kind === 'app' ? 'hawker' : role,
          hawker_id: selected?.hawker_id,
          phone: selected?.phone || '',
          is_active: isActive,
          permissions: kind === 'app' ? APP_USER_PERMS : (role === 'admin' ? ROLE_PERMS.admin : perms)
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.user) throw new Error(data.error || 'User not saved');
      const userId = data.user.id;

      if (usesApp) {
        const r2 = await fetch('/api/m/admin', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: userId, pin, region_ids: lines, collect_id: collectId ? Number(collectId) : null, access: appAccessEditable ? access : undefined })
        });
        const j2 = await r2.json().catch(() => ({}));
        if (!r2.ok) throw new Error(`यूज़र सेव हुआ, पर ऐप की सेटिंग नहीं: ${j2.error || r2.status}`);
      }

      const list = await fetchUsers();
      const saved = list.find(u => u.id === userId);
      if (saved) await loadUser(saved);
      setMsg({ text: `✓ "${name.trim()}" सेव हुआ${pin ? ' — नया पिन: इसके पुराने लॉगिन बंद, नए पिन से लॉगिन करें' : ''}` });
    } catch (err: any) {
      setMsg({ text: err.message, error: true });
    } finally {
      setBusy(false);
    }
  };

  const removeUser = async () => {
    if (!selected || isMainAdmin) return;
    if (!confirm(`"${selected.name || selected.username}" को हटाएँ? उसका लॉगिन हमेशा के लिए बंद हो जाएगा।`)) return;
    setBusy(true);
    if (kind === 'app' || hasPin) await fetch('/api/m/admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: selected.id, clear_pin: true, region_ids: [], collect_id: null }) }).catch(() => null);
    const res = await fetch(`/api/auth/users?id=${encodeURIComponent(selected.id)}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setMsg({ text: data.error || 'Not deleted', error: true }); return; }
    const list = await fetchUsers();
    if (list[0]) loadUser(list[0]); else startNew('app');
    setMsg({ text: '✓ यूज़र हटाया' });
  };

  const logout = async (deviceId?: string) => {
    if (!selected) return;
    if (!deviceId && !confirm('इस यूज़र को सब फ़ोन / टैबलेट से लॉगआउट करें?')) return;
    const res = await fetch('/api/m/admin', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(deviceId ? { user_id: selected.id, logout_device: deviceId } : { user_id: selected.id, logout_all: true })
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg({ text: j.error || 'Not logged out', error: true }); return; }
    setDevices(j.devices || []);
    setMsg({ text: deviceId ? '✓ उस फ़ोन से लॉगआउट — वहाँ फिर लॉगिन माँगेगा' : '✓ सब फ़ोन / टैबलेट से लॉगआउट' });
  };

  // Every phone / tablet and every computer where this user is logged in (this one too, for yourself)
  const logoutEverywhere = async () => {
    if (!selected) return;
    const self = selected.username === 'ananews';
    if (!confirm(`"${selected.name || selected.username}" को सब जगह से लॉगआउट करें? सब फ़ोन / टैबलेट और सब कंप्यूटर पर फिर से लॉगिन माँगेगा${self ? ' — इस कंप्यूटर पर भी (आपको फिर लॉगिन करना होगा)' : ''}। (लगभग 1 मिनट में)`)) return;
    const res = await fetch('/api/m/admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: selected.id, logout_everywhere: true }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg({ text: j.error || 'Not logged out', error: true }); return; }
    setDevices([]);
    setMsg({ text: '✓ सब जगह से लॉगआउट — लगभग 1 मिनट में हर फ़ोन और कंप्यूटर पर फिर लॉगिन माँगेगा' });
  };

  const removePin = async () => {
    if (!selected || !confirm('पिन हटाएँ? यह यूज़र ऐप नहीं खोल पाएगा और सब फ़ोन से लॉगआउट हो जाएगा।')) return;
    const res = await fetch('/api/m/admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: selected.id, clear_pin: true, region_ids: lines, collect_id: collectId ? Number(collectId) : null }) });
    if (!res.ok) { setMsg({ text: 'PIN not removed', error: true }); return; }
    setHasPin(false); setDevices([]); setMsg({ text: '✓ पिन हटाया — सब फ़ोन से लॉगआउट' });
  };

  const appUsers = users.filter(u => kindOf(u) === 'app');
  const deskUsers = users.filter(u => kindOf(u) === 'desktop');
  const listItem = (u: AppUser) => {
    const on = !isNew && selected?.id === u.id;
    return (
      <button key={u.id} onClick={() => loadUser(u)}
        className={`w-full text-left px-2 py-1.5 rounded flex items-center justify-between gap-2 ${on ? 'bg-[#0A246A] text-white' : 'hover:bg-blue-50 text-slate-800'}`}>
        <span className="min-w-0">
          <span className="block font-bold truncate">{u.name || u.username}</span>
          <span className={`block text-[10px] font-mono ${on ? 'text-blue-100' : 'text-slate-500'}`}>@{u.username}</span>
        </span>
        {u.is_active === false && <span className={`text-[10px] font-bold px-1 rounded ${on ? 'bg-white/20' : 'bg-slate-200 text-slate-600'}`}>बंद</span>}
        {u.role === 'admin' && <span className="text-[10px] font-bold px-1 rounded bg-amber-300 text-black">ADMIN</span>}
      </button>
    );
  };

  // ---------- the app part (PIN + devices, Read / Write, lines + receipt book) ----------
  const appBoxes = (start: number) => (
    <>
      <Box n={start} title="ऐप लॉगिन" note="यूज़र नेम + 4 अंकों का पिन — एक बार लॉगिन, फिर नहीं पूछेगा">
        <div className="flex items-center gap-2 flex-wrap">
          <label className="font-bold w-[70px]">पिन</label>
          <input value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric"
            placeholder={hasPin ? '•••• (बना है)' : '4 अंक'} className="w-[110px] px-2 py-1 border border-[#7F9DB9] bg-white text-black outline-none focus:border-[#0A246A] font-mono text-center" />
          <span className={hasPin ? 'text-emerald-700 font-bold' : 'text-slate-500'}>
            {hasPin ? 'पिन बना है — बदलना हो तो नया लिखें (बदलते ही सब फ़ोन से लॉगआउट)' : 'पिन नहीं बना — इसके बिना ऐप नहीं खुलेगा'}
          </span>
          {hasPin && !isNew && <button onClick={removePin} className="px-2 py-0.5 border border-red-300 text-red-800 bg-white hover:bg-red-50 rounded">पिन हटाएँ</button>}
        </div>
        {!isNew && hasPin && (
          <div>
            <div className="flex items-center justify-between">
              <span className="font-bold">किन फ़ोन / टैबलेट पर लॉगिन है ({devices.length})</span>
              {devices.length > 0 && <button onClick={() => logout()} className="px-2 py-0.5 border border-red-300 text-red-800 bg-white hover:bg-red-50 rounded">सब से लॉगआउट</button>}
            </div>
            {devices.length === 0
              ? <p className="text-slate-500 mt-1">अभी किसी फ़ोन पर लॉगिन नहीं है।</p>
              : (
                <table className="w-full mt-1 border border-slate-200">
                  <thead><tr className="bg-slate-100 text-left"><th className="px-1.5 py-0.5">फ़ोन / ब्राउज़र</th><th className="px-1.5 py-0.5">लॉगिन</th><th className="px-1.5 py-0.5">आखिरी बार</th><th /></tr></thead>
                  <tbody>
                    {devices.map(d => (
                      <tr key={d.id} className="border-t border-slate-200">
                        <td className="px-1.5 py-0.5 font-bold">{d.label}</td>
                        <td className="px-1.5 py-0.5">{when(d.at)}</td>
                        <td className="px-1.5 py-0.5">{when(d.last)}</td>
                        <td className="px-1.5 py-0.5 text-right"><button onClick={() => logout(d.id)} className="px-2 py-0.5 border border-red-300 text-red-800 bg-white hover:bg-red-50 rounded">लॉगआउट</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
          </div>
        )}
      </Box>

      {appAccessEditable ? (
        <Box n={start + 1} title="ऐप में क्या दिखे / क्या कर सके" note="Read = देख सके · Write = कर सके">
          <table className="w-full border border-slate-200">
            <thead><tr className="bg-slate-100 text-left"><th className="px-1.5 py-1 w-[34%]">भाग</th><th className="px-1.5 py-1">Read (देखना)</th><th className="px-1.5 py-1">Write (करना)</th></tr></thead>
            <tbody>
              {APP_PARTS.map(p => {
                const locked = p.key === 'customers' && forcedSearch;
                return (
                  <tr key={p.key} className="border-t border-slate-200">
                    <td className="px-1.5 py-1 font-bold">{p.label}</td>
                    <td className="px-1.5 py-1">
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={access[p.key].read} disabled={locked} onChange={e => setPart(p.key, 'read', e.target.checked)} />
                        <span>{p.read}{locked && <span className="text-slate-500"> (ज़रूरी)</span>}</span>
                      </label>
                    </td>
                    <td className="px-1.5 py-1">
                      {p.write
                        ? <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={access[p.key].write} onChange={e => setPart(p.key, 'write', e.target.checked)} /><span>{p.write}</span></label>
                        : <span className="text-slate-400">—</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Box>
      ) : (
        <p className="text-[11px] text-slate-600 px-1">एडमिन ऐप में सब कुछ देख और कर सकता है।</p>
      )}

      <Box n={start + 2} title="लाइन और रसीद बुक" note={role === 'admin' && kind === 'desktop' ? 'एडमिन: सब लाइन' : lines.length ? `${lines.length} लाइन चुनी` : 'कोई नहीं चुनी = सब लाइन दिखेंगी'}>
        <div className="flex items-center gap-2">
          <label className="font-bold w-[70px]">रसीद बुक</label>
          <select value={collectId} onChange={e => setCollectId(e.target.value)} className={`${input} max-w-[260px]`}>
            <option value="">— कोई नहीं (रसीद नं. खुद लिखें) —</option>
            {agents.map(a => <option key={a.collect_id} value={a.collect_id}>{a.name}</option>)}
          </select>
          {/* Every line ticked at once, or none */}
          {!(role === 'admin' && kind === 'desktop') && (
            <div className="ml-auto flex gap-1">
              <button type="button" onClick={() => setLines(regions.map(r => r.region_id))}
                className="px-2 py-0.5 bg-white border border-[#0A246A] text-[#0A246A] font-bold cursor-pointer hover:bg-blue-50">☑ सभी लाइन चुनें ({regions.length})</button>
              <button type="button" onClick={() => setLines([])} disabled={!lines.length}
                className="px-2 py-0.5 bg-white border border-slate-400 text-slate-700 cursor-pointer hover:bg-slate-50 disabled:opacity-40">☐ सब हटाएँ</button>
            </div>
          )}
        </div>
        <div className="grid grid-cols-4 gap-x-2 gap-y-0.5 max-h-[110px] overflow-y-auto border border-slate-200 p-1.5">
          {regions.map(r => (
            <label key={r.region_id} className={`flex items-center gap-1 cursor-pointer truncate ${lines.includes(r.region_id) ? 'font-bold text-[#0A246A]' : ''}`}>
              <input type="checkbox" checked={lines.includes(r.region_id)} disabled={role === 'admin' && kind === 'desktop'}
                onChange={() => setLines(l => (l.includes(r.region_id) ? l.filter(x => x !== r.region_id) : [...l, r.region_id]))} />
              <span className="truncate">{r.region_name}</span>
            </label>
          ))}
        </div>
      </Box>
    </>
  );

  return (
    <div className="d2-window relative w-full max-w-[960px] max-h-[calc(100vh-60px)] bg-[#ECE9D8] border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] shadow-2xl flex flex-col font-tahoma overflow-hidden text-xs my-auto shrink-0">
      <div className="d2-title shrink-0 bg-[#0A246A] text-white px-2 py-1 flex items-center justify-between font-bold">
        <span>👥 यूज़र अकाउंट — स्टाफ ऐप और डेस्कटॉप</span>
        <button onClick={onClose} className="w-5 h-4 bg-[#ECE9D8] border border-[#808080] text-black text-[10px] font-bold flex items-center justify-center hover:bg-red-600 hover:text-white">✕</button>
      </div>

      <div className="flex-1 min-h-0 flex gap-2 p-2">
        {/* Who: two lists */}
        <aside className="w-[230px] shrink-0 flex flex-col gap-2 min-h-0">
          <div className="bg-white border border-[#C9D3E3] rounded-md flex flex-col min-h-0 flex-1">
            <div className="px-2 py-1.5 border-b border-slate-200 flex items-center justify-between">
              <span className="font-bold text-[#0A246A]">📱 स्टाफ ऐप ({appUsers.length})</span>
              <button onClick={() => startNew('app')} className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold">+ नया</button>
            </div>
            <div className="p-1 overflow-y-auto min-h-0 space-y-0.5">
              {appUsers.length === 0 && <p className="p-2 text-slate-500">अभी कोई नहीं — “+ नया” से बनाएँ</p>}
              {appUsers.map(listItem)}
            </div>
          </div>
          <div className="bg-white border border-[#C9D3E3] rounded-md flex flex-col max-h-[40%] min-h-0">
            <div className="px-2 py-1.5 border-b border-slate-200 flex items-center justify-between">
              <span className="font-bold text-[#0A246A]">🖥 डेस्कटॉप ({deskUsers.length})</span>
              <button onClick={() => startNew('desktop')} className="px-2 py-0.5 rounded bg-slate-600 hover:bg-slate-700 text-white font-bold">+ नया</button>
            </div>
            <div className="p-1 overflow-y-auto min-h-0 space-y-0.5">{deskUsers.map(listItem)}</div>
          </div>
        </aside>

        {/* What: the selected or new user */}
        <main className="flex-1 min-w-0 overflow-y-auto space-y-2 pr-1">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-[15px] font-bold text-[#0A246A]">
              {isNew ? (kind === 'app' ? '📱 नया स्टाफ ऐप यूज़र' : '🖥 नया डेस्कटॉप यूज़र') : `${kind === 'app' ? '📱' : '🖥'} ${name || username}`}
            </h2>
            <span className="flex items-center gap-3">
            {!isNew && selected && (
              <button onClick={logoutEverywhere} title="सब फ़ोन / टैबलेट और सब कंप्यूटर से लॉगआउट"
                className="px-2.5 py-1 border border-red-300 text-red-800 bg-white hover:bg-red-50 rounded font-bold">🚪 सब जगह से लॉगआउट</button>
            )}
            <label className={`flex items-center gap-1.5 font-bold cursor-pointer ${isActive ? 'text-emerald-700' : 'text-red-700'}`}>
              <input type="checkbox" checked={isActive} disabled={isMainAdmin} onChange={e => setIsActive(e.target.checked)} />
              {isActive ? 'चालू (लॉगिन कर सकता है)' : 'बंद (लॉगिन नहीं कर सकता)'}
            </label>
            </span>
          </div>

          <Box n={1} title="पहचान">
            <div className="grid grid-cols-2 gap-2">
              <label className="block"><span className="block font-bold mb-0.5">नाम</span>
                <input value={name} onChange={e => setName(e.target.value)} placeholder="जैसे: रामप्रसाद" className={input} /></label>
              <label className="block"><span className="block font-bold mb-0.5">यूज़र नेम (लॉगिन के लिए)</span>
                <input value={username} onChange={e => setUsername(e.target.value)} disabled={isMainAdmin} placeholder="जैसे: ramprasad" autoCapitalize="none" className={`${input} font-mono disabled:bg-slate-100`} /></label>
              {kind === 'desktop' && (
                <>
                  <label className="block"><span className="block font-bold mb-0.5">{isNew ? 'पासवर्ड' : 'नया पासवर्ड (खाली = वही रहे)'}</span>
                    <input type="password" value={password} onChange={e => setPassword(e.target.value)} className={input} /></label>
                  <label className="block"><span className="block font-bold mb-0.5">काम</span>
                    <select value={role} disabled={isMainAdmin} onChange={e => { const r = e.target.value as DesktopRole; setRole(r); setPerms(ROLE_PERMS[r]); }} className={`${input} disabled:bg-slate-100`}>
                      <option value="operator">ऑपरेटर / कैशियर</option>
                      <option value="billing">बिलिंग</option>
                      <option value="admin">एडमिन (सब कुछ)</option>
                    </select></label>
                </>
              )}
            </div>
          </Box>

          {kind === 'app' ? appBoxes(2) : (
            <>
              <Box n={2} title="डेस्कटॉप पर क्या खोल सके" note={role === 'admin' ? 'एडमिन: सब कुछ' : undefined}>
                <div className="grid grid-cols-4 gap-1">
                  {DESKTOP_PERMS.map(p => (
                    <label key={p.key} className={`flex items-center gap-1.5 px-1.5 py-1 rounded border cursor-pointer ${perms[p.key] || role === 'admin' ? 'bg-blue-50 border-blue-200 font-bold' : 'border-slate-200 text-slate-600'}`}>
                      <input type="checkbox" checked={role === 'admin' || !!perms[p.key]} disabled={role === 'admin'} onChange={() => setPerms(x => ({ ...x, [p.key]: !x[p.key] }))} />
                      {p.label}
                    </label>
                  ))}
                </div>
              </Box>
              {role === 'admin' ? appBoxes(3) : (
                <>
                  <label className="flex items-center gap-1.5 px-1 font-bold cursor-pointer">
                    <input type="checkbox" checked={desktopAlsoApp} onChange={e => setDesktopAlsoApp(e.target.checked)} />
                    यह यूज़र स्टाफ ऐप (फ़ोन / टैबलेट) भी चलाए
                  </label>
                  {desktopAlsoApp && appBoxes(3)}
                </>
              )}
            </>
          )}
        </main>
      </div>

      {msg && <div className={`shrink-0 mx-2 mb-1 px-2 py-1 text-center font-bold border rounded ${msg.error ? 'bg-red-50 text-red-800 border-red-300' : 'bg-emerald-50 text-emerald-800 border-emerald-300'}`}>{msg.text}</div>}
      <div className="shrink-0 flex items-center justify-end gap-2 px-2 pb-2 pt-1 border-t border-[#C9D3E3]">
        {!isNew && selected && !isMainAdmin && <button onClick={removeUser} disabled={busy} className="mr-auto px-3 py-1 border border-red-300 text-red-800 bg-white hover:bg-red-50 rounded">🗑 यूज़र हटाएँ</button>}
        <button onClick={onClose} className="px-4 py-1 border border-slate-400 bg-white hover:bg-slate-50 rounded font-bold">बंद करें</button>
        <button onClick={save} disabled={busy} className="px-6 py-1 bg-[#0A246A] hover:bg-[#16348f] text-white rounded font-bold disabled:opacity-50">{busy ? 'सेव हो रहा है…' : '💾 सेव करें'}</button>
      </div>
    </div>
  );
}
