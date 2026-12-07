'use client';

import React, { useEffect, useRef, useState } from 'react';
import { toBlob } from 'html-to-image';
import type { StatementRow } from '@/lib/statement';

// Reports > खाता विवरण (Statement): Himanshu's "Statement Sender" inside the website (7 Dec 2026). Pick a region
// or search a name / ID; each customer has 1️⃣ Msg (WhatsApp text with the बकाया) and 2️⃣ Statement (the full
// statement as a picture, shared to WhatsApp on a phone, or saved on a computer and the chat opened).

interface Cust { customer_id: number; name_eng: string; name_hindi: string; region: string; region_id: number; due: number; mobile: string }
interface Statement {
  customer: { customer_id: number; name_eng: string; name_hindi: string; address: string; region: string; mobile: string };
  year: string; rows: StatementRow[]; totalBill: number; totalReceipt: number; balance: number;
}

const money = (n: number | undefined) => (n === undefined || n === null ? '' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const today = () => { const d = new Date(); return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`; };
const waNumber = (m: string) => { const d = String(m || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? `91${d}` : ''; };
const sentKey = () => `stmt_sent_${new Date().toISOString().slice(0, 10)}`;
const loadSent = (): number[] => { try { return JSON.parse(localStorage.getItem(sentKey()) || '[]'); } catch { return []; } };

function StatementCard({ s, cardRef }: { s: Statement; cardRef: React.Ref<HTMLDivElement> }) {
  return (
    <div ref={cardRef} className="bg-white text-black p-4 w-full max-w-[560px] font-sans" style={{ fontFamily: "'Noto Sans', 'Noto Sans Devanagari', Arial, sans-serif" }}>
      <div className="text-center">
        <div className="text-[24px] font-extrabold text-[#9b1c1c]">आर्यन न्यूज़ एजेंसी</div>
        <div className="text-[12px] text-slate-600">ब्यावर (राजस्थान) · www.aryannewsagency.com</div>
      </div>
      <div className="border-t-2 border-[#9b1c1c] mt-2 pt-2 text-center font-bold text-[14px]">खाता विवरण (Account Statement) — वर्ष {s.year}</div>
      <div className="flex justify-between mt-3 text-[13px]">
        <div>
          <div><b>{s.customer.name_hindi || s.customer.name_eng}</b> (ID: {s.customer.customer_id})</div>
          {s.customer.address && <div className="text-slate-700">{s.customer.address}</div>}
        </div>
        <div className="shrink-0">दिनांक: {today()}</div>
      </div>
      <table className="w-full mt-3 text-[12.5px] border-collapse">
        <thead>
          <tr className="text-slate-500 border-b border-slate-300">
            <th className="text-left font-normal py-1">विवरण</th><th className="text-right font-normal w-[68px]">बिल (₹)</th><th className="text-right font-normal w-[68px]">जमा (₹)</th><th className="text-right font-normal w-[72px]">बकाया (₹)</th>
          </tr>
        </thead>
        <tbody>
          {s.rows.map((r, i) => r.kind === 'head'
            ? <tr key={i} className="bg-slate-50"><td colSpan={4} className="py-1 font-bold border-b border-slate-200">{r.text}</td></tr>
            : (
              <tr key={i} className={`border-b border-slate-100 ${r.style === 'bold' ? 'font-bold' : ''} ${r.style === 'green' ? 'text-emerald-700' : ''}`}>
                <td className={`py-1 ${r.style === 'plain' ? 'pl-3' : ''}`}>{r.text}</td>
                <td className="text-right">{money(r.bill)}</td>
                <td className="text-right">{money(r.receipt)}</td>
                <td className="text-right">{money(r.balance)}</td>
              </tr>
            ))}
          <tr className="border-t-2 border-black font-extrabold">
            <td className="py-1.5">कुल</td><td className="text-right">{money(s.totalBill)}</td><td className="text-right">{money(s.totalReceipt)}</td><td className="text-right">{money(s.balance)}</td>
          </tr>
        </tbody>
      </table>
      <div className="mt-3 text-right text-[16px] font-extrabold text-[#9b1c1c]">
        {s.balance > 0 ? `शेष बकाया: ₹ ${money(s.balance)}` : s.balance < 0 ? `एडवांस जमा: ₹ ${money(-s.balance)}` : 'कोई बकाया नहीं'}
      </div>
      <div className="mt-2 text-center text-[11.5px] text-slate-600">कृपया बकाया राशि जल्द जमा कराएँ। किसी त्रुटि के लिए एजेंसी से संपर्क करें। धन्यवाद।</div>
    </div>
  );
}

export default function StatementForm({ onClose }: { onClose: () => void }) {
  const [regions, setRegions] = useState<{ region_id: number; name: string }[]>([]);
  const [regionId, setRegionId] = useState('');
  const [q, setQ] = useState('');
  const [dueOnly, setDueOnly] = useState(true);
  const [list, setList] = useState<Cust[]>([]);
  const [note, setNote] = useState('Region चुनें या नाम / ID लिखें');
  const [busy, setBusy] = useState(false);
  const [statement, setStatement] = useState<Statement | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [sent, setSent] = useState<number[]>([]);
  const [mobiles, setMobiles] = useState<Record<number, string>>({});
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSent(loadSent());
    fetch('/api/regions').then(r => r.json()).then(j => setRegions((j.regions || [])
      .map((r: any) => ({ region_id: Number(r.region_id), name: String(r.region_name || r.name || r.region_id) }))
      .filter((r: any) => !/^\s*z/i.test(r.name))
      .sort((a: any, b: any) => a.name.localeCompare(b.name, undefined, { numeric: true })))).catch(() => {});
  }, []);

  // The list, again whenever the region, the search or the tick changes (a short pause while typing)
  useEffect(() => {
    if (!regionId && q.trim().length < 2) { setList([]); setNote('Region चुनें या नाम / ID लिखें'); return; }
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        const params = new URLSearchParams({ list: '1', region_id: regionId, q: q.trim(), due_only: dueOnly ? '1' : '' });
        const j = await fetch(`/api/reports/statement?${params}`).then(r => r.json());
        if (j.error) throw new Error(j.error);
        setList(j.customers || []);
        setNote(j.note || (j.customers?.length ? '' : 'कोई ग्राहक नहीं मिला'));
      } catch (e: any) { setMsg({ text: e.message, error: true }); }
      finally { setBusy(false); }
    }, 350);
    return () => clearTimeout(t);
  }, [regionId, q, dueOnly]);

  const open = async (c: Cust): Promise<Statement | null> => {
    setMsg(null);
    try {
      const j = await fetch(`/api/reports/statement?customer_id=${c.customer_id}`).then(r => r.json());
      if (j.error) throw new Error(j.error);
      setStatement(j);
      return j;
    } catch (e: any) { setMsg({ text: e.message, error: true }); return null; }
  };

  const markSent = (id: number) => {
    const next = Array.from(new Set([...sent, id]));
    setSent(next);
    try { localStorage.setItem(sentKey(), JSON.stringify(next)); } catch { /* private mode */ }
  };
  const numberOf = (c: Cust) => mobiles[c.customer_id] ?? c.mobile;

  // 1️⃣ Msg: WhatsApp opens with the बकाया message for this customer
  const sendMsg = (c: Cust) => {
    const n = waNumber(numberOf(c));
    if (!n) { setMsg({ text: `#${c.customer_id} का मोबाइल नंबर नहीं है — लिखें`, error: true }); return; }
    const text = `नमस्ते ${c.name_hindi || c.name_eng} जी,\nआर्यन न्यूज़ एजेंसी, ब्यावर\nखाता नं. ${c.customer_id}\n${c.due > 0 ? `आपका शेष बकाया: ₹ ${money(c.due)}` : c.due < 0 ? `आपकी एडवांस जमा: ₹ ${money(-c.due)}` : 'आपका कोई बकाया नहीं है'}\nपूरा खाता विवरण अगले मैसेज में भेजा जा रहा है।\nकृपया बकाया राशि जल्द जमा कराएँ। धन्यवाद।`;
    window.open(`https://wa.me/${n}?text=${encodeURIComponent(text)}`, '_blank');
  };

  // 2️⃣ Statement: the statement as a picture - shared straight to WhatsApp on a phone; on a computer saved
  // (to attach) and the customer's chat opened
  const sendStatement = async (c: Cust) => {
    const s = statement?.customer.customer_id === c.customer_id ? statement : await open(c);
    if (!s) return;
    await new Promise(r => setTimeout(r, 250));
    if (!cardRef.current) return;
    setMsg({ text: 'चित्र बन रहा है...' });
    try {
      const blob = await toBlob(cardRef.current, { pixelRatio: 2, backgroundColor: '#ffffff', skipFonts: true });
      if (!blob) throw new Error('चित्र नहीं बना');
      const file = new File([blob], `Statement_${c.customer_id}.png`, { type: 'image/png' });
      const nav: any = navigator;
      if (nav.canShare && nav.canShare({ files: [file] })) {
        await nav.share({ files: [file], title: `खाता विवरण ${c.customer_id}` });
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
        const n = waNumber(numberOf(c));
        if (n) window.open(`https://wa.me/${n}`, '_blank');
        setMsg({ text: `चित्र "${file.name}" Downloads में सेव हुआ — WhatsApp चैट में जोड़कर भेजें (📎)` });
      }
      markSent(c.customer_id);
      if (nav.canShare) setMsg({ text: `✓ #${c.customer_id} का खाता विवरण भेजने के लिए खुला` });
    } catch (e: any) {
      if (!/abort|cancel/i.test(String(e?.message || e))) setMsg({ text: e.message || String(e), error: true }); else setMsg(null);
    }
  };

  // Print: the same picture as sent (exactly what is on screen), on an A4 page
  const print = async () => {
    if (!cardRef.current) return;
    const blob = await toBlob(cardRef.current, { pixelRatio: 2, backgroundColor: '#ffffff', skipFonts: true }).catch(() => null);
    if (!blob) { setMsg({ text: 'चित्र नहीं बना', error: true }); return; }
    const url = URL.createObjectURL(blob);
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>खाता विवरण ${statement?.customer.customer_id}</title><style>@page{size:A4;margin:10mm}body{margin:0}img{width:100%;max-width:190mm}</style></head><body><img src="${url}" onload="setTimeout(function(){window.print()},300)"></body></html>`);
    w.document.close();
  };

  const totalDue = list.reduce((s, c) => s + Math.max(0, c.due), 0);

  return (
    <div className="d2-window relative w-[1100px] max-w-[96vw] h-[640px] max-h-[88vh] bg-white border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] shadow-2xl flex flex-col font-tahoma overflow-hidden text-xs">
      <div className="d2-title bg-[#ECE9D8] border-b border-[#808080] px-2 py-1 flex items-center justify-between">
        <span className="font-bold text-[#0A246A]">📄 खाता विवरण भेजें — Statement</span>
        <button onClick={onClose} className="w-5 h-4 bg-[#ECE9D8] border border-[#808080] text-[10px] font-bold flex items-center justify-center hover:bg-red-600 hover:text-white">✕</button>
      </div>

      <div className="flex items-center gap-2 p-2 border-b flex-wrap">
        <select value={regionId} onChange={e => setRegionId(e.target.value)} className="px-2 py-1 border border-[#808080] font-bold">
          <option value="">सभी Region (नाम / ID से खोजें)</option>
          {regions.map(r => <option key={r.region_id} value={r.region_id}>{r.name}</option>)}
        </select>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="नाम / ID खोजें" className="w-[220px] px-2 py-1 border border-[#808080]" />
        <label className="flex items-center gap-1 font-bold cursor-pointer"><input type="checkbox" checked={dueOnly} onChange={e => setDueOnly(e.target.checked)} /> सिर्फ़ बकाया वाले</label>
        <span className="text-slate-600">{busy ? 'लोड हो रहा है...' : `${list.length} ग्राहक · बकाया ₹${money(totalDue)} · आज ${sent.length} भेजे गए`}</span>
      </div>

      <div className="flex-1 min-h-0 flex">
        <div className="w-[46%] min-w-0 overflow-auto border-r">
          <table className="w-full">
            <thead className="sticky top-0 bg-[#ECE9D8]">
              <tr><th className="p-1 text-left w-14">ID</th><th className="p-1 text-left">नाम</th><th className="p-1 text-left w-16">Region</th><th className="p-1 text-right w-16">बकाया ₹</th><th className="p-1 text-left w-[110px]">Mobile</th><th className="p-1 w-[120px]">भेजें</th></tr>
            </thead>
            <tbody>
              {!list.length && <tr><td colSpan={6} className="p-6 text-center text-slate-500">{note}</td></tr>}
              {list.map(c => (
                <tr key={c.customer_id} className={`border-b align-top ${statement?.customer.customer_id === c.customer_id ? 'bg-blue-50' : ''}`}>
                  <td className="p-1 font-mono">{c.customer_id}</td>
                  <td className="p-1">
                    <button onClick={() => open(c)} className="text-left text-blue-800 underline font-bold">{c.name_hindi || c.name_eng}</button>
                    <div className="text-[10px] text-slate-500">{c.name_eng}</div>
                  </td>
                  <td className="p-1">{c.region}</td>
                  <td className={`p-1 text-right font-bold ${c.due > 0 ? 'text-red-700' : 'text-emerald-700'}`}>{money(c.due)}</td>
                  <td className="p-1"><input value={numberOf(c)} onChange={e => setMobiles(m => ({ ...m, [c.customer_id]: e.target.value }))} placeholder="नंबर" className="w-full px-1 py-0.5 border border-slate-300 font-mono" /></td>
                  <td className="p-1 whitespace-nowrap">
                    <button onClick={() => sendMsg(c)} className="px-1.5 py-0.5 border border-emerald-600 text-emerald-800 bg-white rounded mr-1">1️⃣ Msg</button>
                    <button onClick={() => sendStatement(c)} className="px-1.5 py-0.5 border border-blue-700 text-blue-900 bg-white rounded">2️⃣ {sent.includes(c.customer_id) ? '✓' : 'Statement'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex-1 min-w-0 overflow-auto bg-slate-100 p-2">
          {statement ? (
            <>
              <div className="flex gap-2 mb-2">
                <button onClick={print} className="px-3 py-1 bg-[#0A246A] text-white font-bold rounded">🖨 प्रिंट</button>
                <span className="self-center text-slate-600">{statement.customer.mobile ? `📱 ${statement.customer.mobile}` : 'मोबाइल नंबर नहीं'}</span>
              </div>
              <StatementCard s={statement} cardRef={cardRef} />
            </>
          ) : <div className="p-6 text-center text-slate-500">किसी ग्राहक के नाम पर क्लिक करें — उसका खाता विवरण यहाँ दिखेगा</div>}
        </div>
      </div>

      {msg && <div className={`shrink-0 px-2 py-1 text-center font-bold border-t ${msg.error ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800'}`}>{msg.text}</div>}
    </div>
  );
}
