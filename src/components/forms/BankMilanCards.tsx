'use client';

// Bank Milan correction screen: one card per bank credit (split parts under it), as in Himanshu's tool.
// Every box saves on its own when you leave it, and a save never puts back an older value over what is
// being typed (spec "Bug to avoid"): each box keeps its own text while it is dirty or its save is running,
// and the list is patched with the saved row instead of being reloaded.

import React, { useEffect, useRef, useState } from 'react';
import { CachedCustomer, searchCustomers } from '@/lib/customerCache';

const rupees = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const dmy = (iso: string) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');

type Patch = (key: string, data: Record<string, any>) => Promise<boolean>;

// A text box that saves on blur and is never overwritten while its own change is pending
function SaveOnBlur({ value, onSave, placeholder, className }: { value: string; onSave: (v: string) => Promise<boolean>; placeholder?: string; className?: string }) {
  const [text, setText] = useState(value);
  const dirty = useRef(false);
  const saving = useRef(0);
  useEffect(() => { if (!dirty.current && !saving.current) setText(value); }, [value]);
  const flush = async () => {
    const v = text.trim();
    if (v === (value || '')) { dirty.current = false; return; }
    const mine = ++saving.current;
    const ok = await onSave(v);
    // Clear only if nothing newer was typed meanwhile
    if (mine === saving.current) { saving.current = 0; if (ok && text.trim() === v) dirty.current = false; }
  };
  return (
    <input value={text} placeholder={placeholder}
      onChange={e => { dirty.current = true; setText(e.target.value); }}
      onBlur={flush}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      className={className} />
  );
}

function CustomerPicker({ all, onPick, onCancel }: { all: CachedCustomer[] | null; onPick: (c: CachedCustomer) => void; onCancel: () => void }) {
  const [q, setQ] = useState('');
  const found = all ? searchCustomers(all, q, 8) : [];
  return (
    <div className="relative mt-1">
      <input autoFocus value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } if (e.key === 'Enter' && found[0]) onPick(found[0]); }}
        placeholder="ग्राहक नं., नाम या मोबाइल..." className="w-full px-2 py-1 border-2 border-blue-500 rounded text-[13px]" />
      <div className="absolute z-30 left-0 right-0 bg-white border border-slate-400 shadow-xl max-h-64 overflow-auto rounded">
        {!all && <div className="p-2 text-slate-500">ग्राहक लिस्ट लोड हो रही है...</div>}
        {found.map(c => (
          <button key={c.customer_id} onMouseDown={e => { e.preventDefault(); onPick(c); }}
            className="block w-full text-left px-2 py-1 hover:bg-blue-100 cursor-pointer border-b border-slate-100">
            <b className="font-mono text-blue-900">#{c.customer_id}</b> {c.name_hindi || c.name_eng}
            {c.name_hindi && <span className="text-slate-500 text-[11px]"> · {c.name_eng}</span>}
            {c.region ? <span className="text-emerald-800 text-[11px]"> · {c.region}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function BankMilanCards(props: {
  rows: any[];
  loading: boolean;
  all: CachedCustomer[] | null;
  hawkerOptions: { value: string; label: string }[];
  patch: Patch;
  split: (key: string, amount: number, customerId: number | null) => Promise<boolean>;
  unsplit: (key: string) => Promise<boolean>;
  receiptsOn: boolean;
  ticked: Set<string>;
  toggleTick: (key: string, on: boolean) => void;
  regionName?: (customerId: number) => string;
}) {
  const { rows, loading, all, hawkerOptions, patch, split, unsplit, receiptsOn, ticked, toggleTick, regionName } = props;
  // 100 cards at a time: a long list is drawn in steps so the screen stays quick
  const [limit, setLimit] = useState(100);
  const [picking, setPicking] = useState<string | null>(null);
  const [splitting, setSplitting] = useState<{ key: string; amount: string; cid: CachedCustomer | null } | null>(null);
  const byId = React.useMemo(() => new Map((all || []).map(c => [c.customer_id, c])), [all]);
  const nameOf = (id: any, fallback?: string) => {
    const c = byId.get(Number(id));
    return c ? (c.name_hindi || c.name_eng) : (fallback || '');
  };

  // The customer's region, shown right after the name and #id
  const regionChip = (r: any, id: any) => {
    const name = id && regionName ? regionName(Number(id)) : '';
    if (!r.region_id && !name) return null;
    return <span className="px-1.5 rounded bg-sky-100 text-sky-900 font-bold text-[11.5px] whitespace-nowrap">Region {r.region_id || ''} {name}</span>;
  };

  // Parts go under their credit; a part whose credit is not in the list shows on its own
  const keys = new Set(rows.map(r => r.key));
  const partsOf = new Map<string, any[]>();
  for (const r of rows) if (r.parent_key && keys.has(r.parent_key)) partsOf.set(r.parent_key, [...(partsOf.get(r.parent_key) || []), r]);
  const top = rows.filter(r => !(r.parent_key && keys.has(r.parent_key)));

  if (loading) return <div className="p-4 text-center text-slate-500">लोड हो रहा है...</div>;
  if (!rows.length) return <div className="p-4 text-center text-slate-500">इन तारीखों में कोई जमा नहीं। ऊपर से PNB स्टेटमेंट डालें या दूसरी तारीख चुनें।</div>;

  const btn = 'px-2 py-0.5 rounded-full border text-[11.5px] font-bold cursor-pointer whitespace-nowrap';

  const card = (r: any, isPart = false) => {
    const done = r.status === 'ok';
    const out = r.status === 'out';
    const sug = !done && !out ? r.suggest_id : null;
    const parts = partsOf.get(r.key) || [];
    const rest = Math.round((Number(r.amount) - parts.reduce((t, p) => t + Number(p.amount), 0)) * 100) / 100;
    const border = out ? 'border-l-slate-400' : done ? 'border-l-emerald-600' : sug && r.strict ? 'border-l-emerald-400' : sug ? 'border-l-amber-500' : 'border-l-red-600';
    const display = r.phonepe_name || r.payer_name || '—';
    const incomplete = !out && (!done || !r.receipt_no);
    // A Paytm credit carries several customers: each gets only his own amount (a part), never the whole credit
    const paytm = !isPart && !done && !out && /PAYTM/i.test(`${r.payer_name || ''} ${r.narration || ''}`);
    return (
      <div key={r.key} className={`bg-white border border-slate-200 border-l-4 ${border} rounded-md shadow-sm ${isPart ? 'ml-6 mt-1' : 'mb-2'} px-3 py-2`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px]">
              {isPart && <span className="text-slate-500 mr-1">↳</span>}
              {!isPart && r.sno && <span className="inline-block min-w-[44px] mr-1.5 px-1 rounded bg-slate-100 border border-slate-300 font-mono text-[12px] text-slate-700 text-center" title="इस वित्त वर्ष में क्र. (दिन की शीट इसी से छपती है)">क्र. {r.sno}</span>}
              <b>{display}</b>
              {r.phonepe_name && r.payer_name && <span className="text-slate-500 text-[11px]"> (बैंक: {r.payer_name})</span>}
            </div>
            <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-3">
              <span>{dmy(r.credit_date)}</span>
              {r.payer_mobile && <span>📱 {r.payer_mobile}</span>}
              {r.payer_vpa && <span className="font-mono">{r.payer_vpa}</span>}
              <span>UTR {String(r.key).replace(/-\d+$/, '').slice(-6)}</span>
            </div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-[18px] font-extrabold text-slate-900">{rupees(r.amount)}</div>
            {parts.length > 0 && <div className="text-[11px] text-slate-600">इसका बाकी हिस्सा {rupees(rest)}</div>}
          </div>
        </div>

        {/* who paid */}
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px]">
          {out ? (
            <>
              <span className="text-slate-600 font-bold">डेटाबेस से बाहर{r.note ? ` — ${r.note}` : ''}</span>
              <button onClick={() => patch(r.key, { status: '' })} className={`${btn} border-slate-400 text-slate-600`}>↺ वापस</button>
            </>
          ) : done ? (
            <>
              <span className="font-bold text-emerald-800">{nameOf(r.customer_id, r.customer_name)} <span className="font-mono text-slate-500 text-[11px]">#{r.customer_id}</span></span>
              {regionChip(r, r.customer_id)}
              <span className={`${btn} border-emerald-600 text-emerald-700 bg-emerald-50 cursor-default`}>✓ पक्का</span>
              <button onClick={() => setPicking(r.key)} className={`${btn} border-blue-500 text-blue-800`}>बदलें</button>
              <button onClick={() => patch(r.key, { status: '' })} className={`${btn} border-slate-400 text-slate-600`}>↺</button>
              {!isPart && !r.receipt_no && /PAYTM/i.test(`${r.payer_name || ''} ${r.narration || ''}`) && (
                // A Paytm credit given whole to one customer: he becomes a part with only his own amount
                <button onClick={async () => {
                  const v = prompt(`Paytm जमा ₹${r.amount} में ${nameOf(r.customer_id, r.customer_name)} (#${r.customer_id}) का हिस्सा कितना है? (बाकी ₹${rest})`, String(rest));
                  const amt = Number(String(v || '').replace(/[^\d.]/g, ''));
                  if (!(amt > 0)) return;
                  const cid = Number(r.customer_id);
                  if (await patch(r.key, { status: '', customer_id: null })) await split(r.key, amt, cid);
                }} className={`${btn} border-indigo-600 text-white bg-indigo-600`}>इसे हिस्सा बनाएँ</button>
              )}
            </>
          ) : paytm ? (
            <>
              <span className="px-1.5 rounded bg-indigo-100 text-indigo-900 font-bold">Paytm जमा — कई ग्राहक</span>
              {(() => {
                // Not yet given to anyone: the credit's own rest plus parts that have no customer
                const open = Math.round((rest + parts.filter(p => !p.customer_id).reduce((t, p) => t + Number(p.amount), 0)) * 100) / 100;
                return <span className={open > 0 ? 'font-bold text-red-700' : 'font-bold text-emerald-700'}>{open > 0 ? `बिना ग्राहक: ₹${open}` : 'पूरी राशि बँट गई'}</span>;
              })()}
              {rest > 0 && <button onClick={() => setSplitting({ key: r.key, amount: '', cid: null })} className={`${btn} border-indigo-600 text-white bg-indigo-600`}>+ ग्राहक और राशि</button>}
            </>
          ) : sug ? (
            <>
              <span className="text-amber-900">सुझाव: <b>{nameOf(sug, r.suggest_name)}</b> <span className="font-mono text-slate-500 text-[11px]">#{sug}</span></span>
              {regionChip(r, sug)}
              {r.suggest_from && <span className="px-1.5 rounded bg-amber-100 text-amber-900 text-[11px] font-bold">{r.suggest_from}</span>}
              {r.strict && <span title="हिमांशु के नियम से पक्का — फिर भी ✓ दबाकर सेव करें" className="px-1.5 rounded bg-emerald-100 text-emerald-800 text-[11px] font-bold">पक्का</span>}
              <button onClick={() => patch(r.key, { customer_id: sug, status: 'ok' })} className={`${btn} border-emerald-600 text-emerald-700 hover:bg-emerald-50`}>✓ सही है</button>
              <button onClick={() => patch(r.key, { rejected_id: sug, customer_id: null })} className={`${btn} border-red-500 text-red-700 hover:bg-red-50`}>✗ गलत</button>
              <button onClick={() => setPicking(r.key)} className={`${btn} border-blue-500 text-blue-800`}>बदलें</button>
            </>
          ) : (
            <>
              <span className="font-bold text-red-700">ग्राहक नहीं चुना</span>
              <button onClick={() => setPicking(r.key)} className={`${btn} border-blue-500 text-blue-800`}>ग्राहक चुनें</button>
            </>
          )}
          {!out && !done && (
            <button onClick={() => { const note = prompt('यह जमा किसकी है? (जैसे BR, Cash Sale, Adv, Raddi, Pamphlet)'); if (note !== null) patch(r.key, { status: 'out', customer_id: null, note: note.trim() || null }); }}
              className={`${btn} border-slate-500 text-slate-700`}>डेटाबेस में नहीं</button>
          )}
          {!isPart && !out && !paytm && (
            <button onClick={() => setSplitting({ key: r.key, amount: '', cid: null })} className={`${btn} border-indigo-500 text-indigo-800`}>+ दूसरा खाता</button>
          )}
          {isPart && (
            <button onClick={() => { if (confirm('यह हिस्सा हटाएँ? इसकी राशि वापस मूल जमा में जाएगी।')) unsplit(r.key); }} className={`${btn} border-red-400 text-red-700`}>हिस्सा हटाएँ</button>
          )}
        </div>
        {!done && !out && r.evidence && <div className="text-[11.5px] text-slate-600 mt-0.5">{r.evidence}</div>}
        {!done && !out && r.warning && <div className="text-[11.5px] text-red-700 mt-0.5">⚠ {r.warning}</div>}
        {!done && !out && r.alternatives?.length > 0 && (
          <div className="text-[11.5px] text-slate-600 mt-0.5">शायद: {r.alternatives.map((a: any) => (
            <button key={a.id} onClick={() => patch(r.key, { customer_id: a.id, status: 'ok' })} className="underline text-blue-800 mr-2 cursor-pointer">#{a.id} {nameOf(a.id, a.name)}</button>
          ))}</div>
        )}
        {picking === r.key && (
          <CustomerPicker all={all} onCancel={() => setPicking(null)}
            onPick={async c => { setPicking(null); await patch(r.key, { customer_id: c.customer_id, status: 'ok' }); }} />
        )}
        {splitting?.key === r.key && (
          <div className="mt-1 p-2 bg-indigo-50 border border-indigo-200 rounded">
            <div className="flex items-center gap-2 text-[12px]">
              <b>ग्राहक का हिस्सा ₹</b>
              <input autoFocus value={splitting!.amount} onChange={e => setSplitting({ ...splitting!, amount: e.target.value.replace(/[^\d.]/g, '') })}
                className="w-20 px-1 py-0.5 border border-indigo-400 rounded text-right font-bold" />
              <span className="text-slate-600">(बाकी {rupees(rest)})</span>
              {splitting!.cid && <span className="font-bold text-emerald-800">{splitting!.cid.name_hindi || splitting!.cid.name_eng} #{splitting!.cid.customer_id}</span>}
              <button disabled={!(Number(splitting!.amount) > 0) || !splitting!.cid} title={!splitting!.cid ? 'पहले नीचे से ग्राहक चुनें' : ''} onClick={async () => { if (await split(r.key, Number(splitting!.amount), splitting!.cid?.customer_id ?? null)) setSplitting(null); }}
                className={`${btn} border-emerald-600 text-white bg-emerald-600 disabled:opacity-40`}>जोड़ें</button>
              <button onClick={() => setSplitting(null)} className={`${btn} border-slate-400 text-slate-600`}>रद्द</button>
            </div>
            {!splitting!.cid && <div className="mt-1 text-[12px] font-bold text-indigo-900">ग्राहक चुनें (ज़रूरी) — नं., नाम या मोबाइल लिखें:</div>}
            {!splitting!.cid && <CustomerPicker all={all} onCancel={() => setSplitting(null)} onPick={c => setSplitting(s => (s ? { ...s, cid: c } : s))} />}
            {splitting!.cid && <button onClick={() => setSplitting(s => (s ? { ...s, cid: null } : s))} className="mt-1 text-[12px] underline text-blue-800 cursor-pointer">ग्राहक बदलें</button>}
          </div>
        )}

        {/* receipt and hawker */}
        {!out && (
          <div className={`mt-1.5 flex flex-wrap items-center gap-3 text-[12px] ${incomplete ? '' : ''}`}>
            <label className="flex items-center gap-1 text-slate-600">रसीद नं.
              <SaveOnBlur value={r.receipt_no || ''} placeholder={r.receipt_suggest || ''} onSave={v => patch(r.key, { receipt_no: v || null })}
                className="w-24 px-1.5 py-0.5 border border-slate-300 rounded font-mono font-bold text-slate-900" />
            </label>
            <label className="flex items-center gap-1 text-slate-600">हॉकर
              <select value={r.hawker || ''} onChange={e => patch(r.key, { hawker: e.target.value || null })} className="px-1 py-0.5 border border-slate-300 rounded bg-white">
                <option value="">—</option>
                {r.hawker && !hawkerOptions.some(o => o.value === r.hawker) && <option value={r.hawker}>{r.hawker}</option>}
                {hawkerOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            {receiptsOn && (() => {
              // Who can be ticked: confirmed, not बाहर, no receipt number, not a credit that is split into parts
              const why = !done ? 'पहले ग्राहक पक्का करें (✓)' : r.receipt_no ? `रसीद नं. पहले से है (${r.receipt_no})` : parts.length ? 'बँटी हुई जमा — हिस्सों की रसीद बनाएँ' : '';
              return (
                <label title={why || 'इस जमा की UPI रसीद बनाने के लिए चुनें'} className={`flex items-center gap-1 font-bold ${why ? 'text-slate-400 cursor-not-allowed' : 'text-emerald-800 cursor-pointer'}`}>
                  <input type="checkbox" disabled={!!why} checked={!why && ticked.has(r.key)} onChange={e => toggleTick(r.key, e.target.checked)} /> रसीद बनाएँ
                </label>
              );
            })()}
          </div>
        )}
        {parts.map(p => card(p, true))}
      </div>
    );
  };

  return (
    <div className="p-2 bg-slate-50 select-text">
      {top.slice(0, limit).map(r => card(r))}
      {top.length > limit && (
        <button onClick={() => setLimit(l => l + 100)} className="w-full py-2 mb-2 border border-blue-400 rounded bg-white text-blue-800 font-bold cursor-pointer hover:bg-blue-50">
          और 100 दिखाएँ (अभी {limit} दिख रही हैं, कुल {top.length})
        </button>
      )}
    </div>
  );
}
