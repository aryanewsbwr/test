'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useWindowActive } from '@/components/MdiWindow';
import { Truck, Plus, Save, Trash2, Search, FilePlus2 } from 'lucide-react';
import { Publisher, Publication } from '@/lib/types';
import { cleanOrTransliterateHindi } from '@/lib/transliteration';
import { getPublicationPeriodicityAndRates, getSingleEffectiveRate } from '@/lib/rateEngine';
import KachaBillTab, { PakkaLine, DiaryRef } from './KachaBillTab';
import DateInput from '@/components/DateInput';

// Transaction > Purchase: a bill received from a publisher, as in the old software's Purchase screen.
// Publisher, Pub. Bill No., Bill Date and Received Date at the top; one line per paper (and day, for a
// newspaper): Qty, Purchase Rate, MRP (the latest sale rate, filled in), Amount = Qty x Purchase Rate;
// then Total, Add/Less and Net Amount. F1 or a double-click adds a line, F2 removes the bottom one. Saved to the same purchase tables the old
// software used, so the Purchase reports show these bills with the old ones.

// Day of the week (DOW) of each line; saved as the full name, shown short
const DAYS: { en: string; short: string; hi: string }[] = [
  { en: 'Sunday', short: 'Sun', hi: 'रविवार' }, { en: 'Monday', short: 'Mon', hi: 'सोमवार' },
  { en: 'Tuesday', short: 'Tue', hi: 'मंगलवार' }, { en: 'Wednesday', short: 'Wed', hi: 'बुधवार' },
  { en: 'Thursday', short: 'Thu', hi: 'गुरुवार' }, { en: 'Friday', short: 'Fri', hi: 'शुक्रवार' },
  { en: 'Saturday', short: 'Sat', hi: 'शनिवार' }
];

interface Line {
  key: number;
  publica_id: number;
  day: string;
  qty: string;
  rate: string;
  mrp: string;
}

interface PurchaseFormProps {
  onClose: () => void;
  publishers?: Publisher[];
  publications?: Publication[];
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const weekday = (iso: string) => {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? DAYS[new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()].en : '';
};
const dmy = (iso: string) => iso.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amountOf = (l: Line) => Math.round((Number(l.qty) || 0) * (Number(l.rate) || 0) * 100) / 100;

export default function PurchaseForm({ onClose, publishers = [], publications = [] }: PurchaseFormProps) {
  const windowActive = useWindowActive();
  const [billId, setBillId] = useState<number | null>(null);
  const [publishId, setPublishId] = useState<string>('');
  const [billNo, setBillNo] = useState('');
  const [billDate, setBillDate] = useState(today());
  const [rDate, setRDate] = useState(today());
  const [addless, setAddless] = useState('0');
  const [lines, setLines] = useState<Line[]>([]);
  const [lastRates, setLastRates] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; good: boolean } | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [bills, setBills] = useState<any[] | null>(null);
  const [findText, setFindText] = useState('');
  // पक्का बिल (the real bill) or कच्चा बिल (the daily diary)
  const [tab, setTab] = useState<'pakka' | 'kacha'>('pakka');
  // A bill being made from the diary: once saved, those diary days are marked with it
  const [fromDiary, setFromDiary] = useState<{ month: string; diary: DiaryRef[] } | null>(null);

  const sortedPublishers = useMemo(
    () => [...publishers].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))),
    [publishers]
  );
  const publisherName = (id: unknown) => publishers.find(p => Number(p.publish_id) === Number(id))?.name || `Publisher #${id}`;
  const pubOf = (id: unknown) => publications.find(p => Number(p.publica_id) === Number(id));
  // A Hindi paper or magazine by its Hindi name, an English one by its English name, as on the bills
  const pubName = (id: unknown) => {
    const p: any = pubOf(id);
    if (!p) return `Paper #${id}`;
    const english = String(p.public_name || '').trim();
    return p.pub_hindi ? cleanOrTransliterateHindi(p.pub_hindi, english) : english;
  };

  // The rate tables billing uses, for the latest MRP and to tell a newspaper from a magazine
  const [rateTables, setRateTables] = useState<{ rates: any[]; ratechanges: any[] }>({ rates: [], ratechanges: [] });
  useEffect(() => {
    fetch('/api/rates?tables=true', { cache: 'no-store' }).then(r => r.json())
      .then(j => setRateTables({ rates: j.rates || [], ratechanges: j.ratechanges || [] })).catch(() => {});
  }, []);
  const isNewspaper = (id: unknown) => {
    const p: any = pubOf(id);
    if (!p) return true;
    return getPublicationPeriodicityAndRates(p, rDate, rateTables.rates, rateTables.ratechanges).isDaily;
  };
  // The latest MRP: a newspaper's rate for that day, a magazine's issue rate
  const mrpFor = (id: number, day: string) => {
    const p: any = pubOf(id);
    if (!p || !rateTables.rates.length) return '';
    const info = getPublicationPeriodicityAndRates(p, rDate, rateTables.rates, rateTables.ratechanges);
    let mrp = 0;
    if (info.isDaily) {
      const dow = DAYS.findIndex(d => d.en === (day || weekday(rDate))) + 1;
      mrp = getSingleEffectiveRate(id, dow || 1, rDate, rateTables.rates, rateTables.ratechanges, p.magzine_day);
    } else {
      mrp = Object.values(info.rates || {}).find(v => Number(v) > 0) || 0;
    }
    return mrp > 0 ? String(mrp) : '';
  };

  // Every paper, whichever publisher it is listed under, in English alphabetical order (a paper with
  // no Hindi name comes just before one with the same English name that has it), shown by the name
  // pubName gives, so typing "Pratiyogita" lands on the English one with the Hindi one just below it.
  // A marker such as "(E)" or "(Hindi)" is not part of the sort, so "Pratiyogita Darpan(E)" and
  // "Pratiyogita Darpan" sort together, English first.
  const sortName = (p: any) => String(p.public_name || '').replace(/\s*\((e|h|eng|english|hin|hindi)\)\s*$/i, '').trim();
  const allPapers = useMemo(() => publications.slice().sort((a: any, b: any) =>
    sortName(a).localeCompare(sortName(b), 'en', { sensitivity: 'base' }) ||
    (a.pub_hindi ? 1 : 0) - (b.pub_hindi ? 1 : 0) ||
    Number(a.publica_id) - Number(b.publica_id)
  ), [publications]);
  const papersOf = useCallback((_pid: string) => allPapers, [allPapers]);
  const papers = allPapers;

  const loadRates = () => fetch('/api/purchases?last_rates=1', { cache: 'no-store' })
    .then(r => r.json()).then(j => setLastRates(j.rates || {})).catch(() => {});
  useEffect(() => { loadRates(); }, []);

  // The rate last paid for this paper on this day, or on any day (shown as a hint)
  const rateFor = (pub: number, day: string) => {
    const r = lastRates[`${pub}|${day}`] ?? lastRates[`${pub}|`];
    return r ? String(r) : '';
  };

  const total = Math.round(lines.reduce((s, l) => s + amountOf(l), 0) * 100) / 100;
  const net = Math.round((total + (Number(addless) || 0)) * 100) / 100;
  const copies = lines.reduce((s, l) => s + (Number(l.qty) || 0), 0);

  const addLine = () => {
    if (!publishId) return;
    const pub = Number(papers[0]?.publica_id) || 0;
    const day = isNewspaper(pub) ? weekday(rDate) : '';
    setLines(ls => [...ls, { key: Date.now(), publica_id: pub, day, qty: '', rate: '', mrp: mrpFor(pub, day) }]);
  };
  const setLine = (key: number, change: Partial<Line>) => setLines(ls => ls.map(l => {
    if (l.key !== key) return l;
    const next = { ...l, ...change };
    // A new paper or day: a magazine has no day, and the latest MRP comes in (it can be changed)
    if (change.publica_id !== undefined || change.day !== undefined) {
      if (!isNewspaper(next.publica_id)) next.day = '';
      else if (change.publica_id !== undefined && !next.day) next.day = weekday(rDate);
      next.mrp = mrpFor(next.publica_id, next.day) || next.mrp;
    }
    return next;
  }));
  const removeLastLine = () => setLines(ls => ls.slice(0, -1));

  // F1 adds a line, F2 removes the bottom line
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!windowActive.current) return; // only the window in front
      if (findOpen || tab !== 'pakka') return;
      if (e.key === 'F1') { e.preventDefault(); addLine(); }
      if (e.key === 'F2') { e.preventDefault(); removeLastLine(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // The diary's month, not yet billed, filled into a new bill with the diary's rates (Bill No. is typed in).
  // The publisher is chosen here; when every paper in it is from one publisher, that one is chosen already.
  // Lines of another publisher's papers can be removed (F2) before saving: only the papers saved in
  // the bill are marked as billed in the diary.
  const makePakka = (month: string, diary: PakkaLine[], refs: DiaryRef[]) => {
    setTab('pakka');
    setBillId(null); setBillNo(''); setBillDate(today()); setRDate(today()); setAddless('0'); setMessage(null);
    const owners = new Set(diary.map(l => Number((pubOf(l.publica_id) as any)?.publish_id) || 0));
    const only = owners.size === 1 ? Array.from(owners)[0] : 0;
    setPublishId(only ? String(only) : '');
    setLines(diary.map((l, i) => ({
      key: Date.now() + i, publica_id: l.publica_id, day: l.day, qty: String(l.qty), rate: l.rate ? String(l.rate) : '', mrp: mrpFor(l.publica_id, l.day)
    })));
    setFromDiary({ month, diary: refs });
    setMessage({
      text: `कच्ची डायरी (${month}) से ${diary.length} लाइन भरी गईं। ${only ? '' : 'Publisher चुनें, दूसरे Publisher के पेपर की लाइन हटाएँ, '}Pub. Bill No. भरें और Rate जाँचकर Save करें।`,
      good: true
    });
  };

  const startNew = () => {
    setFromDiary(null);
    setBillId(null); setBillNo(''); setBillDate(today()); setRDate(today()); setAddless('0'); setLines([]); setMessage(null);
  };

  const save = async () => {
    setMessage(null);
    setBusy(true);
    try {
      const res = await fetch('/api/purchases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purchase_id: billId || undefined,
          publish_id: Number(publishId), bill_no: billNo, bill_date: billDate, r_date: rDate, addless: Number(addless) || 0,
          lines: lines.map(l => ({ publica_id: l.publica_id, day: l.day, qty: Number(l.qty), rate: Number(l.rate), mrp: Number(l.mrp) || null }))
        })
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not save');
      setBillId(json.purchase_id);
      // A bill made from the diary: its days are now part of this bill
      let diaryNote = '';
      if (!billId && fromDiary) {
        // Only the diary lines of papers that are in this bill
        const inBill = new Set(lines.map(l => Number(l.publica_id)));
        const ids = fromDiary.diary.filter(d => inBill.has(d.publica_id)).map(d => d.id);
        const marked = await fetch('/api/purchases/kacha', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'billed', purchase_id: json.purchase_id, ids })
        }).then(r => r.json()).catch(() => ({}));
        diaryNote = marked.ok ? `। कच्ची डायरी की ${marked.marked} लाइन इस बिल में जुड़ गईं` : '। कच्ची डायरी पर बिल नहीं लग पाया';
        setFromDiary(null);
      }
      setMessage({
        text: `${billId ? 'बिल अपडेट हो गया' : 'बिल सेव हो गया'} (#${json.purchase_id}) — Net ₹${money(json.net)}${diaryNote}`
          + (json.day_kept ? '' : '। दिन (DOW) सेव नहीं हुआ: डेटाबेस में Day कॉलम जोड़ना बाकी है।')
          + (json.mrp_kept === false ? '। MRP सेव नहीं हुआ: डेटाबेस में MRP कॉलम जोड़ना बाकी है।' : ''),
        good: true
      });
      loadRates();
      setBills(null);
    } catch (err: any) {
      setMessage({ text: err.message || String(err), good: false });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!billId || !confirm(`बिल नं. ${billNo} (${publisherName(publishId)}) हमेशा के लिए हटाना है?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/purchases?id=${billId}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not delete');
      startNew();
      setBills(null);
      setMessage({ text: 'बिल हटा दिया गया', good: true });
    } catch (err: any) {
      setMessage({ text: err.message || String(err), good: false });
    } finally {
      setBusy(false);
    }
  };

  const openFind = async () => {
    setFindOpen(true);
    if (bills) return;
    try {
      const json = await fetch('/api/purchases', { cache: 'no-store' }).then(r => r.json());
      if (json.error) throw new Error(json.error);
      setBills(json.bills || []);
    } catch (err: any) {
      setBills([]);
      setMessage({ text: err.message || String(err), good: false });
    }
  };

  const openBill = async (id: number) => {
    setBusy(true);
    try {
      const json = await fetch(`/api/purchases?id=${id}`, { cache: 'no-store' }).then(r => r.json());
      if (json.error) throw new Error(json.error);
      const b = json.bill;
      setBillId(Number(b.Purchase_id));
      setPublishId(String(b.Publish_id ?? ''));
      setBillNo(String(b.Bill_No ?? ''));
      setBillDate(b.Bill_Date || today());
      setRDate(b.R_Date || today());
      setAddless(String(Number(b.Addless) || 0));
      setLines((json.lines || []).map((l: any, i: number) => ({
        key: Date.now() + i, publica_id: Number(l.Publica_id), day: l.Day || '', qty: String(l.Qty ?? ''), rate: String(l.Rate ?? ''),
        mrp: l.MRP != null ? String(l.MRP) : ''
      })));
      setFindOpen(false);
      setMessage(null);
    } catch (err: any) {
      setMessage({ text: err.message || String(err), good: false });
    } finally {
      setBusy(false);
    }
  };

  const shownBills = (bills || []).filter(b => {
    const q = findText.trim().toLowerCase();
    return !q || String(b.Bill_No).toLowerCase().includes(q) || publisherName(b.Publish_id).toLowerCase().includes(q);
  });

  const canSave = !busy && !!publishId && !!billNo.trim() && lines.length > 0;

  return (
    <div className="d2-window relative w-[920px] max-w-full h-[620px] vb-window flex flex-col shadow-2xl overflow-hidden font-tahoma">
      <div className="d2-title vb-titlebar-xp select-none">
        <div className="flex items-center gap-1.5">
          <Truck className="w-3.5 h-3.5" />
          <span>Purchase (अखबार खरीद बिल)</span>
        </div>
        <button onClick={onClose} className="vb-win-btn vb-win-btn-close">✕</button>
      </div>

      <div className="flex-1 p-3 bg-[#ECE9D8] flex flex-col gap-2 overflow-hidden relative">
        <div className="flex items-baseline justify-between">
          <h1 className="text-lg font-black text-[#8B0000] tracking-wide">PURCHASE</h1>
          {tab === 'pakka' && (
          <span className={`text-xs font-bold px-2 py-0.5 border ${billId ? 'bg-amber-50 border-amber-400 text-amber-900' : 'bg-white border-slate-400 text-slate-700'}`}>
            {billId ? `पुराना बिल #${billId} खुला है — बदलकर Update करें` : fromDiary ? `नया बिल (कच्ची डायरी ${fromDiary.month} से)` : 'नया बिल'}
          </span>
          )}
        </div>

        <div className="flex gap-1 border-b-2 border-[#0A246A]">
          {([['pakka', 'पक्का बिल (Purchase)'], ['kacha', 'कच्चा बिल (डायरी)']] as const).map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)}
              className={`px-4 py-1.5 text-sm font-bold border border-b-0 cursor-pointer ${tab === k ? 'bg-[#0A246A] text-white border-[#0A246A]' : 'bg-white text-[#0A246A] border-slate-400 hover:bg-slate-100'}`}>
              {label}
            </button>
          ))}
        </div>

        {tab === 'kacha' && (
          <KachaBillTab papers={papers} pubName={pubName} isNewspaper={isNewspaper} onMakePakka={makePakka} />
        )}

        {tab === 'pakka' && (<>

        {/* Bill details */}
        <div className="bg-white p-3 vb-box-inset grid grid-cols-4 max-md:grid-cols-2 gap-3 text-sm">
          <label className="block">
            <span className="block font-bold text-slate-800 mb-1">Publisher</span>
            <select value={publishId} onChange={e => setPublishId(e.target.value)} className="vb-input w-full bg-white font-bold text-sm">
              <option value="">— चुनें —</option>
              {sortedPublishers.map(p => <option key={p.publish_id} value={p.publish_id}>{p.name}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="block font-bold text-slate-800 mb-1">Pub. Bill No.</span>
            <input value={billNo} onChange={e => setBillNo(e.target.value)} className="vb-input w-full font-mono font-bold text-sm" />
          </label>
          <label className="block">
            <span className="block font-bold text-slate-800 mb-1">Bill Date</span>
            <DateInput value={billDate} onValue={v => setBillDate(v)} className="vb-input w-full font-bold text-sm" />
          </label>
          <label className="block">
            <span className="block font-bold text-slate-800 mb-1">Received Date <span className="font-normal text-slate-600">({DAYS.find(d => d.en === weekday(rDate))?.hi || '-'})</span></span>
            <DateInput value={rDate} onValue={v => setRDate(v)} className="vb-input w-full font-bold text-sm" />
          </label>
        </div>

        {/* Papers on the bill */}
        <div
          className="flex-1 bg-white vb-grid overflow-auto"
          title="F1 या डबल-क्लिक: नई लाइन · F2: नीचे की लाइन हटाएँ"
          onDoubleClick={e => { if (!(e.target as HTMLElement).closest('input,select,button')) addLine(); }}
        >
          <table className="w-full text-sm border-collapse">
            <thead className="sticky top-0 bg-[#D4D0C8] text-[13px]">
              <tr>
                <th className="p-2 border border-slate-400 text-center w-10">#</th>
                <th className="p-2 border border-slate-400 text-left">Paper (पेपर)</th>
                <th className="p-2 border border-slate-400 text-center w-28" title="Day of the week">DOW</th>
                <th className="p-2 border border-slate-400 text-right w-24">Qty</th>
                <th className="p-2 border border-slate-400 text-right w-28">Purchase Rate</th>
                <th className="p-2 border border-slate-400 text-right w-24">MRP (₹)</th>
                <th className="p-2 border border-slate-400 text-right w-32">Amount (₹)</th>
                <th className="p-2 border border-slate-400 w-10"></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key} className="border-b border-slate-200 hover:bg-yellow-50">
                  <td className="p-1.5 text-center text-slate-600">{i + 1}</td>
                  <td className="p-1.5">
                    <select value={l.publica_id} onChange={e => setLine(l.key, { publica_id: Number(e.target.value) })} className="w-full p-1 border border-slate-300 bg-white font-bold text-sm">
                      {!papers.some(p => Number(p.publica_id) === l.publica_id) && <option value={l.publica_id}>{pubName(l.publica_id)}</option>}
                      {papers.map(p => <option key={p.publica_id} value={p.publica_id}>{pubName(p.publica_id)}</option>)}
                    </select>
                  </td>
                  <td className="p-1.5 text-center">
                    {!isNewspaper(l.publica_id) ? <span className="text-slate-400" title="पत्रिका: दिन नहीं">—</span> : (
                    <select value={l.day} onChange={e => setLine(l.key, { day: e.target.value })} className="w-full p-1 border border-slate-300 bg-white text-sm font-bold text-center">
                      <option value="">All</option>
                      {DAYS.map(d => <option key={d.en} value={d.en}>{d.short}</option>)}
                    </select>
                    )}
                  </td>
                  <td className="p-1.5 text-right">
                    <input type="number" min="0" value={l.qty} onChange={e => setLine(l.key, { qty: e.target.value })} className="w-20 p-1 text-right font-mono font-bold border border-slate-300" />
                  </td>
                  <td className="p-1.5 text-right">
                    <input type="number" min="0" step="0.01" value={l.rate} onChange={e => setLine(l.key, { rate: e.target.value })}
                      placeholder={rateFor(l.publica_id, l.day)} title={rateFor(l.publica_id, l.day) ? `पिछली बार: ₹${rateFor(l.publica_id, l.day)}` : 'खरीद दर भरें'}
                      className="w-24 p-1 text-right font-mono font-bold border border-slate-300" />
                  </td>
                  <td className="p-1.5 text-right">
                    <input type="number" min="0" step="0.01" value={l.mrp} onChange={e => setLine(l.key, { mrp: e.target.value })}
                      title="नया MRP अपने आप आता है, बदल सकते हैं" className="w-20 p-1 text-right font-mono border border-slate-300 bg-slate-50" />
                  </td>
                  <td className="p-1.5 text-right font-mono font-bold">{money(amountOf(l))}</td>
                  <td className="p-1.5 text-center">
                    <button title="यह लाइन हटाएँ" onClick={() => setLines(ls => ls.filter(x => x.key !== l.key))} className="text-red-600 hover:text-red-800 cursor-pointer">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))}
              {lines.length === 0 && (
                <tr><td colSpan={8} className="p-6 text-center text-slate-500">Publisher चुनें, फिर F1 दबाएँ या यहाँ डबल-क्लिक करें (F2: नीचे की लाइन हटाएँ)</td></tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Totals */}
        <div className="flex items-end justify-between gap-3 text-sm">
          <div className="flex items-center gap-3">
            <button onClick={addLine} disabled={!publishId} className="vb-btn bg-white hover:bg-slate-100 disabled:opacity-50 flex items-center gap-1 cursor-pointer px-3 py-1.5 font-bold">
              <Plus className="w-4 h-4 text-emerald-600" /> पेपर जोड़ें (F1)
            </button>
            <button onClick={removeLastLine} disabled={lines.length === 0} className="vb-btn bg-white hover:bg-slate-100 disabled:opacity-50 flex items-center gap-1 cursor-pointer px-3 py-1.5 font-bold">
              <Trash2 className="w-4 h-4 text-red-600" /> नीचे की लाइन हटाएँ (F2)
            </button>
            <span className="text-slate-700">कुल Qty: <b className="text-blue-900 font-mono">{copies}</b></span>
          </div>
          <div className="grid grid-cols-[auto_8rem] gap-x-3 gap-y-1 items-center bg-white vb-box-inset px-3 py-2">
            <span className="text-right font-bold text-slate-700">Total</span>
            <span className="text-right font-mono font-bold">₹{money(total)}</span>
            <span className="text-right font-bold text-slate-700">Add / Less</span>
            <input type="number" step="0.01" value={addless} onChange={e => setAddless(e.target.value)} title="जोड़ना हो तो +, घटाना हो तो - लिखें" className="p-1 text-right font-mono border border-slate-300" />
            <span className="text-right font-black text-[#8B0000]">Net Amt.</span>
            <span className="text-right font-mono font-black text-[#8B0000] text-base">₹{money(net)}</span>
          </div>
        </div>

        {message && (
          <div className={`text-sm font-bold px-3 py-1.5 border ${message.good ? 'bg-emerald-50 border-emerald-400 text-emerald-900' : 'bg-red-50 border-red-400 text-red-800'}`}>
            {message.text}
          </div>
        )}

        {/* Buttons */}
        <div className="flex items-center justify-between border-t border-slate-300 pt-2">
          <div className="flex gap-2">
            <button onClick={startNew} disabled={busy} className="vb-btn bg-white hover:bg-slate-100 flex items-center gap-1 cursor-pointer px-3 py-1.5 font-bold text-sm">
              <FilePlus2 className="w-4 h-4" /> नया बिल
            </button>
            <button onClick={openFind} disabled={busy} className="vb-btn bg-white hover:bg-slate-100 flex items-center gap-1 cursor-pointer px-3 py-1.5 font-bold text-sm">
              <Search className="w-4 h-4" /> Find (पुराने बिल)
            </button>
          </div>
          <div className="flex gap-2">
            {billId && (
              <button onClick={remove} disabled={busy} className="vb-btn bg-white hover:bg-red-50 text-red-700 flex items-center gap-1 cursor-pointer px-3 py-1.5 font-bold text-sm">
                <Trash2 className="w-4 h-4" /> Delete
              </button>
            )}
            <button onClick={save} disabled={!canSave} className="vb-btn bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white flex items-center gap-1 cursor-pointer px-4 py-1.5 font-bold text-sm">
              <Save className="w-4 h-4" /> {busy ? 'रुकिए...' : billId ? 'Update' : 'Save'}
            </button>
            <button onClick={onClose} className="vb-btn bg-white hover:bg-red-50 text-red-800 cursor-pointer px-3 py-1.5 font-bold text-sm">Exit</button>
          </div>
        </div>
        </>)}

        {/* Find: the saved bills, newest first */}
        {findOpen && (
          <div className="absolute inset-2 bg-[#ECE9D8] border-2 border-[#0A246A] shadow-2xl flex flex-col p-3 gap-2 z-10">
            <div className="flex items-center justify-between">
              <span className="font-black text-[#0A246A]">पुराने खरीद बिल — खोलने के लिए लाइन पर क्लिक करें</span>
              <button onClick={() => setFindOpen(false)} className="vb-btn bg-white px-3 py-1 font-bold cursor-pointer text-sm">बंद करें</button>
            </div>
            <input autoFocus value={findText} onChange={e => setFindText(e.target.value)} placeholder="Bill No. या Publisher का नाम..." className="vb-input text-sm p-1.5" />
            <div className="flex-1 overflow-auto bg-white vb-grid">
              <table className="w-full text-sm border-collapse">
                <thead className="sticky top-0 bg-[#D4D0C8]">
                  <tr>
                    <th className="p-2 border border-slate-400 text-left">Received</th>
                    <th className="p-2 border border-slate-400 text-left">Publisher</th>
                    <th className="p-2 border border-slate-400 text-left">Bill No.</th>
                    <th className="p-2 border border-slate-400 text-right">Qty</th>
                    <th className="p-2 border border-slate-400 text-right">Net Amt.</th>
                  </tr>
                </thead>
                <tbody>
                  {bills === null && <tr><td colSpan={5} className="p-4 text-center text-slate-500">लोड हो रहा है...</td></tr>}
                  {shownBills.map(b => (
                    <tr key={b.Purchase_id} onClick={() => openBill(Number(b.Purchase_id))} className="border-b border-slate-200 hover:bg-yellow-50 cursor-pointer">
                      <td className="p-2 font-mono">{dmy(b.R_Date) || '-'}</td>
                      <td className="p-2 font-bold">{publisherName(b.Publish_id)}</td>
                      <td className="p-2 font-mono">{b.Bill_No}</td>
                      <td className="p-2 text-right font-mono">{b.copies}</td>
                      <td className="p-2 text-right font-mono font-bold">₹{money(Number(b.NetAmt) || Number(b.Total) || 0)}</td>
                    </tr>
                  ))}
                  {bills !== null && shownBills.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-slate-500">कोई बिल नहीं मिला</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
