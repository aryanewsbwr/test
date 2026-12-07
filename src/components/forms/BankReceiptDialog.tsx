'use client';

// Auto UPI receipts (spec v2): preview of the ticked credits with the new numbers (✅ बनेगी / ⚠ रोकी + reason,
// "फिर भी बनाएँ" for a held row), one "पक्का करें" that makes all of them in one database transaction, then the
// printable list of receipts made and an undo for the batch (same day only).

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

const rupees = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const dmy = (iso: string) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');
const post = async (body: any) => {
  const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || 'नहीं हुआ');
  return out;
};

export default function BankReceiptDialog({ keys, onClose, onDone }: { keys: string[]; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [force, setForce] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ batch: string; made: any[]; held: any[]; note?: string } | null>(null);
  const [undone, setUndone] = useState(false);

  const preview = async (forced: Set<string>) => {
    setBusy(true); setError('');
    try { setRows((await post({ action: 'receipt_preview', keys, force: Array.from(forced) })).rows || []); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  useEffect(() => { preview(new Set()); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const toMake = (rows || []).filter(r => r.state === 'ok');
  const confirmMake = async () => {
    if (!toMake.length) return;
    if (!confirm(`${toMake.length} UPI रसीद बनेंगी (${rupees(toMake.reduce((s, r) => s + r.amount, 0))}), एक साथ — कोई गड़बड़ हुई तो एक भी नहीं बनेगी।\n\nपक्का करें?`)) return;
    setBusy(true); setError('');
    try {
      const out = await post({ action: 'make_receipts', keys, force: Array.from(force) });
      setResult({ batch: out.batch, made: out.made || [], held: out.held || [], note: out.balance_note || '' });
      // The old UPI books were full: a new book of 300 was allotted to dukan by itself
      if (out.new_books?.length) {
        const books = out.new_books.map((b: string) => `• ${b}`).join('\n');
        alert(`📗 पुरानी UPI रसीद बुक भर गई थी।\n\nनई बुक बनाई गई और dukan के नाम दी गई (Receipt Allotment में दिखेगी):\n${books}\n\nरसीदें इसी नई बुक से बनीं।`);
      }
      onDone();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  const undo = async () => {
    if (!result?.batch || !confirm('यह पूरा बैच वापस लें? इसकी सारी रसीदें हट जाएँगी और जमा पर रसीद नं. खाली हो जाएगा। (सिर्फ़ आज का बैच)')) return;
    setBusy(true); setError('');
    try { await post({ action: 'undo_receipts', batch: result.batch }); setUndone(true); onDone(); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  const printResult = () => {
    if (!result) return;
    const w = window.open('', '_blank');
    if (!w) return;
    const name = (k: string) => (rows || []).find(r => r.key === k)?.name || '';
    w.document.write(`<!doctype html><html lang="hi"><head><meta charset="utf-8"><title>UPI रसीदें ${result.batch}</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;700&display=swap" rel="stylesheet">
<style>@page{size:A4;margin:12mm}body{font-family:'Noto Sans Devanagari',sans-serif;font-size:11pt}table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:4px 6px;text-align:left}th{background:#1F4E78;color:#fff}.r{text-align:right}</style></head><body>
<h2>UPI रसीदें बनीं — बैच ${result.batch} — ${new Date().toLocaleString('en-IN')}</h2>
<table><thead><tr><th>#</th><th>ग्राहक</th><th class="r">राशि ₹</th><th>बिल महीना</th><th>रसीद नं.</th><th>सिस्टम नं.</th></tr></thead><tbody>
${result.made.map((m, i) => `<tr><td>${i + 1}</td><td>${name(m.key)} #${m.customer_id}</td><td class="r">${m.amount}</td><td>${m.month || ''}</td><td><b>${m.receipt_no}</b></td><td>${m.recp_no}</td></tr>`).join('')}
</tbody></table><p>कुल ${result.made.length} रसीद, ${rupees(result.made.reduce((s, m) => s + Number(m.amount), 0))}</p>
<script>window.onload=function(){setTimeout(function(){window.print()},300)}</script></body></html>`);
    w.document.close();
  };

  // Drawn over the whole screen (not inside the Bank Milan window, which shrinks it and cut off the buttons);
  // the header and the buttons stay in view and only the list scrolls
  return createPortal(
    <div className="fixed top-0 left-0 right-0 bottom-0 z-[9999] bg-black/40 flex items-center justify-center p-3" onClick={onClose}>
      <div className="bg-white rounded-lg shadow-2xl w-full max-w-4xl h-[min(92vh,900px)] flex flex-col text-[13px] overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-2 border-b flex items-center justify-between font-bold text-[15px] shrink-0">
          <span>{result ? '🧾 UPI रसीदें बनीं' : '🧾 UPI रसीद — पूर्वावलोकन'}</span>
          <button onClick={onClose} className="px-2 text-slate-500 hover:text-red-600 cursor-pointer">✕</button>
        </div>
        <div className="p-4 overflow-auto flex-1 min-h-0">
          {error && <div className="mb-2 px-2 py-1 bg-red-50 border border-red-400 text-red-800 font-bold">{error}</div>}
          {!rows && busy && <div className="text-slate-500">जाँच हो रही है...</div>}

          {!result && rows && (
            <table className="w-full border-collapse">
              <thead><tr className="bg-[#1F4E78] text-white text-left">
                <th className="p-1.5">ग्राहक</th><th className="p-1.5 text-right">राशि</th><th className="p-1.5">बिल महीना</th><th className="p-1.5">नई रसीद नं.</th><th className="p-1.5">स्थिति</th>
              </tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.key} className={`border-b ${r.state === 'ok' ? '' : r.state === 'held' ? 'bg-amber-50' : 'bg-slate-50 text-slate-500'}`}>
                    <td className="p-1.5">{r.name || '—'} {r.customer_id ? <span className="text-slate-500 font-mono text-[11px]">#{r.customer_id}</span> : null}<div className="text-[11px] text-slate-500">{dmy(r.credit_date)}</div></td>
                    <td className="p-1.5 text-right font-bold">{rupees(r.amount)}</td>
                    <td className="p-1.5">{r.month} {r.year}</td>
                    <td className="p-1.5 font-mono font-bold">{r.receipt_no || ''}</td>
                    <td className="p-1.5">
                      {r.state === 'ok' && <span className="text-emerald-700 font-bold">✅ बनेगी</span>}
                      {r.state === 'ok' && r.reason && <div className="text-[11px] text-amber-800">{r.reason}</div>}
                      {r.state === 'held' && (
                        <>
                          <span className="text-amber-800 font-bold">⚠ रोकी — {r.reason}</span>
                          <label className="block mt-0.5 text-[12px] cursor-pointer">
                            <input type="checkbox" className="mr-1" checked={force.has(r.key)} disabled={busy}
                              onChange={e => { const n = new Set(force); if (e.target.checked) n.add(r.key); else n.delete(r.key); setForce(n); preview(n); }} />
                            फिर भी बनाएँ (डबल भुगतान अगले बिल का एडवांस बनेगा)
                          </label>
                        </>
                      )}
                      {r.state === 'blocked' && <span className="text-red-700">✗ {r.reason}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {result && (
            <div>
              {undone ? <div className="mb-2 px-2 py-1 bg-amber-50 border border-amber-400 font-bold">यह बैच वापस ले लिया गया — इसकी रसीदें हटा दी गईं।</div> : null}
              <div className="mb-2 font-bold">बैच {result.batch}: {result.made.length} रसीद बनीं, {rupees(result.made.reduce((s, m) => s + Number(m.amount), 0))}</div>
              {result.note ? <div className="mb-2 text-xs text-slate-700">बाद के बिल का Balance ठीक हुआ: {result.note}</div> : null}
              <table className="w-full border-collapse">
                <thead><tr className="bg-[#1F4E78] text-white text-left"><th className="p-1.5">ग्राहक</th><th className="p-1.5 text-right">राशि</th><th className="p-1.5">बिल महीना</th><th className="p-1.5">रसीद नं.</th><th className="p-1.5">सिस्टम नं.</th></tr></thead>
                <tbody>{result.made.map(m => (
                  <tr key={m.key} className="border-b"><td className="p-1.5">{(rows || []).find(r => r.key === m.key)?.name} <span className="text-slate-500 font-mono text-[11px]">#{m.customer_id}</span></td>
                    <td className="p-1.5 text-right">{rupees(m.amount)}</td><td className="p-1.5">{m.month}</td><td className="p-1.5 font-mono font-bold">{m.receipt_no}</td><td className="p-1.5 font-mono">{m.recp_no}</td></tr>
                ))}</tbody>
              </table>
              {result.held.length > 0 && <div className="mt-2 text-[12px] text-amber-800">नहीं बनीं: {result.held.map(h => `#${h.customer_id || ''} ${h.reason}`).join('; ')}</div>}
            </div>
          )}
        </div>
        <div className="px-4 py-2 border-t flex flex-wrap items-center gap-2 justify-end shrink-0 bg-slate-50">
          {!result && rows && <span className="mr-auto text-slate-600">बनेंगी: {toMake.length} · {rupees(toMake.reduce((s, r) => s + r.amount, 0))}</span>}
          {!result && <button disabled={busy || !toMake.length} onClick={confirmMake} className="px-4 py-1.5 bg-emerald-700 text-white font-bold rounded disabled:opacity-40 cursor-pointer">पक्का करें ({toMake.length})</button>}
          {result && !undone && <button onClick={printResult} className="px-3 py-1.5 bg-[#0A246A] text-white font-bold rounded cursor-pointer">🖨 सूची छापें</button>}
          {result && !undone && result.made.length > 0 && <button disabled={busy} onClick={undo} className="px-3 py-1.5 border border-red-500 text-red-700 font-bold rounded cursor-pointer disabled:opacity-40">↺ यह बैच वापस लें</button>}
          <button onClick={onClose} className="px-3 py-1.5 border border-slate-400 rounded cursor-pointer">बंद करें</button>
        </div>
      </div>
    </div>,
    document.body
  );
}
