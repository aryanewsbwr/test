'use client';

import React, { useEffect, useState } from 'react';
import { APP_PARTS, AppAccess, AppPart, cleanAccess } from '@/lib/appAccess';

// Master > User Account > a user's staff app (/m phone, /t tablet): they log in with their username and a
// 4-digit PIN, once per phone or browser (it stays logged in until the PIN is changed or the user is turned
// off); what they may Read and Write in each part of the app; the lines (regions) they see; and the
// collector whose receipt books give their receipt numbers.
export default function MobileStaffPanel({ userId, isAdmin }: { userId: string; isAdmin: boolean }) {
  const [regions, setRegions] = useState<{ region_id: number; region_name: string }[]>([]);
  const [agents, setAgents] = useState<{ collect_id: number; name: string }[]>([]);
  const [username, setUsername] = useState('');
  const [hasPin, setHasPin] = useState(false);
  const [pin, setPin] = useState('');
  const [lines, setLines] = useState<number[]>([]);
  const [collectId, setCollectId] = useState('');
  const [access, setAccess] = useState<AppAccess>(cleanAccess({}));
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/regions').then(r => r.json()).then(j => setRegions((j.regions || []).map((r: any) => ({ region_id: Number(r.region_id), region_name: String(r.region_name || r.name || r.region_id) }))
      .sort((a: any, b: any) => a.region_name.localeCompare(b.region_name, undefined, { numeric: true })))).catch(() => {});
    fetch('/api/collection-agents?active=1').then(r => r.json()).then(j => setAgents(j.agents || [])).catch(() => {});
  }, []);

  useEffect(() => {
    setPin(''); setMsg(null);
    fetch(`/api/m/admin?user_id=${encodeURIComponent(userId)}`).then(r => r.json()).then(j => {
      if (j.error) { setMsg({ text: j.error, error: true }); return; }
      setUsername(j.username || '');
      setHasPin(!!j.has_pin); setLines(j.region_ids || []); setCollectId(j.collect_id ? String(j.collect_id) : '');
      setAccess(cleanAccess(j.access));
    }).catch(() => setMsg({ text: 'Could not read app settings', error: true }));
  }, [userId]);

  const save = async (clearPin = false) => {
    if (pin && !/^\d{4}$/.test(pin)) { setMsg({ text: 'पिन 4 अंकों का हो', error: true }); return; }
    setBusy(true);
    const res = await fetch('/api/m/admin', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, pin: clearPin ? '' : pin, clear_pin: clearPin, region_ids: lines, collect_id: collectId ? Number(collectId) : null, access: isAdmin ? undefined : access })
    });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setMsg({ text: j.error || 'Not saved', error: true }); return; }
    setHasPin(clearPin ? false : hasPin || !!pin);
    setPin('');
    setMsg({ text: clearPin ? '✓ पिन हटाया — इस यूज़र के फ़ोन/टैबलेट से लॉगआउट' : pin ? '✓ सेव हुआ — नया पिन: पुराना लॉगिन बंद, नए पिन से लॉगिन करें' : '✓ ऐप की सेटिंग सेव हुई' });
  };

  const toggle = (id: number) => setLines(l => (l.includes(id) ? l.filter(x => x !== id) : [...l, id]));
  // Ticking a box shows at once what the rule makes of it (e.g. Write on receipts needs customer search)
  const setPart = (part: AppPart, kind: 'read' | 'write', on: boolean) =>
    setAccess(a => cleanAccess({ ...a, [part]: { ...a[part], [kind]: on } }));
  const forced = (part: AppPart) => part === 'customers' && access.customers.read &&
    (access.bills.read || access.payments.read || access.payments.write || access.papers.read || access.papers.write);

  return (
    <fieldset className="border border-[#808080] p-2 bg-white/60 relative space-y-1.5 text-[11px]">
      <legend className="px-1.5 font-bold text-[#000080] text-xs">📱 Staff App (/m phone, /t tablet) — लॉगिन, अनुमति, लाइन, रसीद बुक</legend>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-bold w-[92px]">Login:</span>
        <span>यूज़र नेम <b className="font-mono">{username || '—'}</b> + पिन</span>
        <span className="text-slate-600">(एक बार लॉगिन, फिर नहीं पूछेगा — पिन बदलने या यूज़र बंद करने पर फिर पूछेगा)</span>
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-bold w-[92px]">4-digit PIN:</span>
        <input value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" placeholder={hasPin ? '•••• (set)' : 'not set'}
          className="w-[90px] px-1.5 py-0.5 border border-[#808080] bg-white font-mono" />
        <span className={hasPin ? 'text-emerald-700 font-bold' : 'text-slate-500'}>{hasPin ? 'PIN is set — type a new one to change' : 'No PIN: this user cannot open the app'}</span>
        {hasPin && <button onClick={() => save(true)} disabled={busy} className="px-2 py-0.5 border border-[#808080] bg-white hover:bg-red-50 text-red-800">Remove PIN</button>}
      </div>

      <div>
        <div className="font-bold">ऐप में क्या दिखे / क्या कर सके {isAdmin && <span className="font-normal text-slate-600">(admin: सब कुछ)</span>}</div>
        <table className="w-full border border-slate-300 bg-white mt-0.5">
          <thead>
            <tr className="bg-[#ECE9D8] text-left"><th className="px-1.5 py-0.5">भाग</th><th className="px-1.5 py-0.5 w-[40%]">Read (देखना)</th><th className="px-1.5 py-0.5 w-[30%]">Write (करना)</th></tr>
          </thead>
          <tbody>
            {APP_PARTS.map(p => (
              <tr key={p.key} className="border-t border-slate-200">
                <td className="px-1.5 py-0.5 font-bold">{p.label}</td>
                <td className="px-1.5 py-0.5">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" disabled={isAdmin || !!forced(p.key)} checked={isAdmin || access[p.key].read} onChange={e => setPart(p.key, 'read', e.target.checked)} />
                    {p.read}{forced(p.key) && <span className="text-slate-500"> (बाकी भागों के लिए ज़रूरी)</span>}
                  </label>
                </td>
                <td className="px-1.5 py-0.5">
                  {p.write ? (
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input type="checkbox" disabled={isAdmin} checked={isAdmin || access[p.key].write} onChange={e => setPart(p.key, 'write', e.target.checked)} />
                      {p.write}
                    </label>
                  ) : <span className="text-slate-400">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center gap-2">
        <span className="font-bold w-[92px]">Receipt books:</span>
        <select value={collectId} onChange={e => setCollectId(e.target.value)} className="px-1 py-0.5 border border-[#808080] bg-white">
          <option value="">— none (type receipt no.) —</option>
          {agents.map(a => <option key={a.collect_id} value={a.collect_id}>{a.name}</option>)}
        </select>
      </div>
      <div>
        <div className="font-bold">Lines this user sees {isAdmin ? '(admin: every line)' : lines.length ? `(${lines.length})` : '(none ticked: every line)'}:</div>
        <div className="grid grid-cols-4 gap-1 max-h-[90px] overflow-y-auto p-1 bg-white border border-slate-200 mt-0.5">
          {regions.map(r => (
            <label key={r.region_id} className={`flex items-center gap-1 cursor-pointer ${lines.includes(r.region_id) ? 'font-bold' : ''}`}>
              <input type="checkbox" checked={lines.includes(r.region_id)} onChange={() => toggle(r.region_id)} disabled={isAdmin} />
              <span className="truncate">{r.region_name}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button onClick={() => save(false)} disabled={busy} className="px-3 py-1 border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] bg-[#ECE9D8] font-bold">Save App Settings</button>
        {msg && <span className={msg.error ? 'text-red-800 font-bold' : 'text-emerald-800 font-bold'}>{msg.text}</span>}
      </div>
    </fieldset>
  );
}
