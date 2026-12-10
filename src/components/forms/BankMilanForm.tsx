'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readPackage, packageTotals } from '@/lib/bankMilanPackage';
import { useWindowActive } from '@/components/MdiWindow';
import { allCustomers, CachedCustomer, searchCustomers } from '@/lib/customerCache';
import { statementCsv, statementRows, STATEMENT_ACCEPT } from '@/lib/statementFile';
import { parseGpayRows } from '@/lib/gpayStatement';
import { HAWKER_CODES, parseCsv, parsePhonePeStatement, parsePnbStatement, parsePaytmStatement, parsePaytmUpiRows, rowsToCsv, withoutOwnDeposits } from '@/lib/bankMilan';
import { afterUtr, printRegister, SHEET_ORDERS, type SheetOrder } from '@/lib/bankRegisterPrint';
import { nameReceiptHtml, pendingCheckHtml, printHtml, openHtml } from '@/lib/bankPendingPrint';
import { regionsHtml } from '@/lib/bankRegions';
import { doubleHtml } from '@/lib/bankDouble';
import { checkHtml } from '@/lib/bankCheck';
import DateInput from '@/components/DateInput';
import BankMilanCards from '@/components/forms/BankMilanCards';
import BankReceiptDialog from '@/components/forms/BankReceiptDialog';

// Bank Milan (बैंक जमा मिलान): which customer each UPI credit in the PNB account came from.
// Upload the PNB statement (and the PhonePe one for full payer names); the website suggests the
// customer from the payer's UPI ID, mobile number, a receipt of the same amount and the PhonePe name.
// Staff confirm (✓), mark "not a customer" (बाहर), and fill in the receipt number and hawker.

// UPI receipts from this screen are off while Himanshu makes them in the old software (24 Nov 2026)
const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dmy = (iso: string) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');
const rupees = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export default function BankMilanForm({ onClose }: { onClose: () => void }) {
  const active = useWindowActive();
  const today = new Date();
  const [from, setFrom] = useState(isoDay(new Date(today.getTime() - 7 * 86400000)));
  const [to, setTo] = useState(isoDay(today));
  const [show, setShow] = useState<'pending' | 'all' | 'ok' | 'norec' | 'out'>('all'); // सब first (Rahul, 2 Dec 2026)
  // Confirmed credits ticked for a UPI receipt, and the ones held back as maybe already receipted
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  // Who makes UPI receipts ('claude' = Himanshu, 'app' = this website); the preview dialog
  const [receiptSide, setReceiptSide] = useState<{ value: 'claude' | 'app'; ready: boolean }>({ value: 'claude', ready: false });
  const [receiptDialog, setReceiptDialog] = useState<string[] | null>(null);
  const UPI_RECEIPTS_ON = receiptSide.value === 'app';
  const [rows, setRows] = useState<any[]>([]);
  const [pending, setPending] = useState(0);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [typed, setTyped] = useState('');
  const [filter, setFilter] = useState('');
  useEffect(() => { const t = setTimeout(() => setFilter(typed), 250); return () => clearTimeout(t); }, [typed]);
  const [day, setDay] = useState('');
  const [sheetOrder, setSheetOrder] = useState<SheetOrder>('old');
  const [agents, setAgents] = useState<{ collect_id: number; name: string }[]>([]);
  const [all, setAll] = useState<CachedCustomer[] | null>(null);
  // the row whose customer box is open, and what is typed there
  const [picking, setPicking] = useState<{ key: string; text: string } | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  // Only the latest request's list is shown: an earlier one that answers late is dropped
  const requestNo = useRef(0);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    const mine = ++requestNo.current;
    try {
      // Every credit of the dates is loaded; the बाकी / पक्के / बाहर choice is applied on screen, so a search finds any credit
      const res = await fetch(`/api/bank-milan?from=${from}&to=${to}&show=all`, { cache: 'no-store' });
      const data = await res.json();
      if (mine !== requestNo.current) return;
      if (!res.ok) throw new Error(data.error || 'लोड नहीं हुआ');
      setRows(data.rows || []);
      setPending(data.pending || 0);
    } catch (err: any) {
      setMsg({ text: err.message, error: true });
    } finally {
      if (mine === requestNo.current) setLoading(false);
    }
  }, [from, to]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    fetch('/api/collection-agents?active=1').then(r => r.json()).then(d => setAgents(d.agents || [])).catch(() => {});
    allCustomers().then(setAll).catch(() => {});
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!active.current || e.key !== 'Escape') return;
      e.preventDefault();
      if (picking) setPicking(null); else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking, onClose, active]);

  const save = async (key: string, data: any) => {
    setMsg(null);
    const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save', key, data }) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg({ text: out.error || 'सेव नहीं हुआ', error: true }); return false; }
    await load(true);
    return true;
  };

  // A change on one card: the saved row is put into the list in place (no reload, so nothing being typed
  // elsewhere is replaced). Re-opening a credit (↺) reloads quietly to get its suggestion back.
  const patch = async (key: string, data: Record<string, any>) => {
    setMsg(null);
    const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save', key, data }) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg({ text: out.error || 'सेव नहीं हुआ', error: true }); return false; }
    if (data.status === '') { await load(true); return true; }
    setRows(list => list.map(r => {
      if (r.key !== key) return r;
      const next = { ...r, ...(out.row || {}) };
      if ('rejected_id' in data) { next.suggest_id = null; next.suggest_from = ''; next.warning = 'पिछला सुझाव गलत बताया गया था'; }
      return next;
    }));
    return true;
  };

  const split = async (key: string, amount: number, customerId: number | null) => {
    const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'split', key, amount, customer_id: customerId }) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg({ text: out.error || 'नहीं बँटा', error: true }); return false; }
    setRows(list => [...list, out.row]);
    return true;
  };

  const unsplit = async (key: string) => {
    const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'unsplit', key }) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg({ text: out.error || 'नहीं हटा', error: true }); return false; }
    setRows(list => list.filter(r => r.key !== key));
    return true;
  };

  // बैंक जमा रजिस्टर (his layout): the day sheet for the chosen date (or the date range), or the full book
  // from 27-10-2026. All credits of those dates are printed, whatever the list above is filtered to.
  const printBook = async (mode: 'day' | 'book', range?: { from: string; to: string; utr: string; snoFrom?: string; snoTo?: string }) => {
    const a = mode === 'book' ? '2026-10-27' : (range?.from || day || from);
    const b = mode === 'book' ? isoDay(new Date()) : (range?.to || day || to);
    setMsg({ text: 'रजिस्टर बन रहा है...' });
    try {
      const res = await fetch(`/api/bank-milan?from=${a}&to=${b}&show=all`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'लोड नहीं हुआ');
      // ATM / cash deposits are never printed (seen on the screen only)
      let list: any[] = withoutOwnDeposits<any>(data.rows || []);
      if (!list.length) throw new Error('इन तारीखों में कोई जमा नहीं');
      // Only the credits after the UTR written last on the paper sheet
      if (range?.utr) {
        const cut = afterUtr(list, range.utr);
        if (cut.error) throw new Error(cut.error);
        if (!cut.rows.length) throw new Error(`UTR ${range.utr} के बाद इन तारीखों में कोई जमा नहीं`);
        list = cut.rows;
      }
      setMsg(null);
      setDayOpts(null);
      // क्र. से–तक: only the credits numbered in that range (numbers as printed on the sheet)
      printRegister(list, mode, mode === 'day' ? sheetOrder : 'old', mode === 'day' ? { from: Number(range?.snoFrom) || undefined, to: Number(range?.snoTo) || undefined } : {});
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };
  // दिन की शीट: its date range and "after this UTR", asked before printing
  const [dayOpts, setDayOpts] = useState<{ from: string; to: string; utr: string; snoFrom: string; snoTo: string } | null>(null);

  // Pending lists in his layout, for every date from 27-10 (or only the date chosen above)
  const printList = async (kind: 'naam' | 'jaanch') => {
    const a = day || '2026-10-27', b = day || isoDay(new Date());
    setMsg({ text: 'सूची बन रही है...' });
    try {
      const res = await fetch(`/api/bank-milan?from=${a}&to=${b}&show=all`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'लोड नहीं हुआ');
      setMsg(null);
      const rows: any[] = withoutOwnDeposits<any>(data.rows || []);
      printHtml(kind === 'naam' ? nameReceiptHtml(rows) : pendingCheckHtml(rows));
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  // डबल / ज़्यादा जमा: every customer's live balance for the year (takes a few seconds)
  const printDouble = async () => {
    setMsg({ text: 'सबका हिसाब निकाला जा रहा है... (कुछ सेकंड)' });
    try {
      const res = await fetch('/api/bank-milan?report=double', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'नहीं बना');
      setMsg({ text: `डबल / ज़्यादा जमा: ${data.customers} ग्राहक, ${rupees(data.extra)}` });
      printHtml(doubleHtml(data, isoDay(new Date()), data.last_month));
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  // SQL vs बैंक जाँच: prints the results; where exactly one receipt fits, offers to fill its number and hawker
  const runCheck = async () => {
    setMsg({ text: 'रसीदों से मिलाया जा रहा है...' });
    try {
      const res = await fetch('/api/bank-milan?report=check', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'नहीं बना');
      const line = `फ़र्क ${data.diff.length} · दोहरी ${data.duplicate.length} · कई ${data.several.length} · भर सकते ${data.fill.length} · रसीद नहीं ${data.noReceipt.length} · ग्राहक नहीं ${data.noCustomer.length}`;
      setMsg({ text: `SQL जाँच: ${line}` });
      printHtml(checkHtml(data, data.names || {}, isoDay(new Date())));
      if (data.fill.length && confirm(`${data.fill.length} जमा में एक ही रसीद मिली — उनका रसीद नं. और हॉकर भर दें?
(जिनमें रसीद नं. पहले से भरा है, वो नहीं बदलेंगे)`)) {
        const r2 = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'fill_receipts', items: data.fill.map((f: any) => ({ key: f.key, ...f.fill })) }) });
        const out = await r2.json();
        if (!r2.ok) throw new Error(out.error);
        setMsg({ text: `SQL जाँच: ${line} — ${out.filled} रसीद नं. भरे गए` });
        load(true);
      }
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  // Region / हॉकर वार UPI सूची (his five sheets in one window): asked first for the dates and the region
  const [regionOpts, setRegionOpts] = useState<{ from: string; to: string; region: string } | null>(null);
  const [regionList, setRegionList] = useState<{ region_id: number; name: string }[]>([]);
  const askRegions = () => {
    setDayOpts(null);
    setRegionOpts({ from: '2026-10-27', to: isoDay(new Date()), region: '' });
    if (!regionList.length) fetch('/api/regions').then(r => r.json()).then(j => setRegionList((j.regions || [])
      .map((r: any) => ({ region_id: Number(r.region_id), name: String(r.region_name || r.name || r.region_id) }))
      .filter((r: any) => !/^\s*z/i.test(r.name))
      .sort((x: any, y: any) => x.name.localeCompare(y.name, undefined, { numeric: true })))).catch(() => {});
  };
  const openRegions = async (opts: { from: string; to: string; region: string }) => {
    setMsg({ text: 'सूची बन रही है...' });
    try {
      const [a, b] = await Promise.all([
        fetch(`/api/bank-milan?from=${opts.from}&to=${opts.to}&show=all`, { cache: 'no-store' }).then(r => r.json()),
        fetch('/api/bank-milan?report=receipts', { cache: 'no-store' }).then(r => r.json())
      ]);
      if (a.error || b.error) throw new Error(a.error || b.error);
      const regionNo = new Map<number, number>();
      for (const r of a.rows || []) {
        const id = Number(r.status === 'ok' ? r.customer_id : r.suggest_id);
        if (id && r.region_id) regionNo.set(id, Number(r.region_id));
      }
      const names = new Map((all || []).map(c => [c.customer_id, c.region]));
      setMsg(null);
      setRegionOpts(null);
      openHtml(regionsHtml(a.rows || [], b.receipts || {}, cid => ({ no: regionNo.get(cid) || 0, name: names.get(cid) || '' }), isoDay(new Date()), b.usual || {}, b.region_usual || {},
        { from: opts.from, to: opts.to, regionNo: opts.region ? Number(opts.region) : undefined }));
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  // Paytm for Business report: its payments become the parts of the bank's PAYTM credits (plan shown first)
  const uploadPaytm = async (file: File) => {
    setMsg({ text: 'Paytm फाइल पढ़ी जा रही है...' });
    try {
      const { rows: table } = await statementRows(file);
      // The Paytm app's UPI statement: each payment is in PNB by itself (UPI Ref No = UTR), so only the full names are added
      const upi = parsePaytmUpiRows(table);
      if (upi.length) {
        const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'phonepe', rows: upi.map(c => ({ utr: c.utr, name: c.name })) }) });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error);
        setMsg({ text: `Paytm: ${upi.length} आई हुई रकम (${rupees(upi.reduce((t, c) => t + c.amount, 0))}) — ${out.updated} जमा में पूरा नाम जुड़ा। (जो जमा अभी PNB से नहीं आईं, उनके नाम PNB फाइल के बाद फिर डालें)` });
        load(true);
        return;
      }
      const { payments, columns, problem } = parsePaytmStatement(rowsToCsv(table));
      if (problem || !payments.length) throw new Error(`${problem || 'कोई सफल भुगतान नहीं मिला'}${columns.length ? ` — फाइल के कॉलम: ${columns.slice(0, 12).join(', ')} (यह Claude को भेजें)` : ''}`);
      const call = async (dry: boolean) => {
        const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'paytm_import', payments, dry }) });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error);
        return out;
      };
      const plan = await call(true);
      const lines = [
        `फाइल में ${payments.length} सफल भुगतान।`,
        plan.matched.length ? `✓ ${plan.matched.length} Paytm जमा मिलीं: ${plan.matched.map((m: any) => `${dmy(m.credit_date)} ${rupees(m.amount)} (${m.count} ग्राहक)`).join(', ')}` : '✗ कोई Paytm जमा राशि से नहीं मिली।',
        plan.skipped.length ? `छोड़ी गईं: ${plan.skipped.map((k: any) => `${dmy(k.credit_date)} ${rupees(k.amount)} — ${k.reason}`).join('; ')}` : '',
        plan.unmatched.length ? `बैंक में नहीं मिलीं: ${plan.unmatched.map((u: any) => `${dmy(u.to)} ${rupees(u.sum)} (${u.count})`).join(', ')}` : ''
      ].filter(Boolean);
      if (!plan.matched.length) { setMsg({ text: lines.join('  |  '), error: true }); return; }
      if (!confirm(lines.join(String.fromCharCode(10, 10)) + String.fromCharCode(10, 10) + 'इन जमा में ग्राहकों के हिस्से जोड़ें? (हर हिस्से का ग्राहक सुझाव से आएगा, ✓ आप करेंगे)')) { setMsg(null); return; }
      const done = await call(false);
      setMsg({ text: `✓ Paytm: ${done.credits} जमा में ${done.parts} हिस्से जुड़े।${done.unmatched.length ? ` ${done.unmatched.length} सेटलमेंट बैंक में नहीं मिले।` : ''}` });
      load(true);
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  const readFile = (file: File) => new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('फाइल नहीं पढ़ी गई'));
    r.readAsText(file, 'utf-8');
  });

  const uploadPnb = async (file: File) => {
    setMsg({ text: 'PNB स्टेटमेंट पढ़ा जा रहा है...' });
    try {
      const { csv: text } = await statementCsv(file);
      if (text.includes('भेजने वाला') && text.includes('ग्राहक ID')) throw new Error('यह हिमांशु की पुरानी फाइल (Bank_Milaan_Master.csv) है — इसे दाईं ओर के "पुरानी फाइल" बटन से डालें।');
      const credits = parsePnbStatement(text);
      if (!credits.length) {
        const first = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.replace(/,/g, '')).slice(0, 3).map(l => l.slice(0, 90)).join('  ⏎  ');
        throw new Error(`इस फाइल (${file.name}) में कोई जमा (Cr) लाइन नहीं पहचानी गई। फाइल की शुरुआत: ${first || '(खाली)'} — यह फाइल Rahul को भेजें।`);
      }
      const sum = credits.reduce((t, c) => t + c.amount, 0);
      const dates = credits.map(c => c.credit_date).sort();
      if (!confirm(`इस फाइल में ${credits.length} जमा (Cr), कुल ${rupees(sum)} — ${dmy(dates[0])} से ${dmy(dates[dates.length - 1])} तक।\n\nवेबसाइट में डालें? (जो पहले से हैं वे दोबारा नहीं जुड़ेंगी)`)) { setMsg(null); return; }
      const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'upload', credits }) });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error);
      setMsg({ text: `फाइल में ${out.in_file} जमा — ${out.added} नई जोड़ी गईं (${rupees(out.amount)}), बाकी पहले से थीं।${out.note ? ` ⚠ ${out.note}` : ' क्र. फाइल के क्रम में।'}`, error: !!out.note });
      load(true);
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  const uploadPhonePe = async (file: File) => {
    setMsg({ text: 'PhonePe स्टेटमेंट पढ़ा जा रहा है...' });
    try {
      const rows = parsePhonePeStatement((await statementCsv(file)).csv).map(r => ({ utr: r.utr, name: r.name }));
      if (!rows.length) throw new Error('इस फाइल में कोई आई हुई रकम (CREDIT / UTR) नहीं मिली — PhonePe का स्टेटमेंट चुनें, न पहचाने तो फाइल Rahul को भेजें');
      const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'phonepe', rows }) });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error);
      setMsg({ text: `PhonePe की ${out.rows} लाइनें — ${out.updated} जमा में पूरा नाम जुड़ा। (जो जमा अभी PNB से नहीं आईं, उनके नाम PNB फाइल के बाद फिर डालें)` });
      load(true);
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  // Google Pay statement (PDF): the sender's full name added to the bank credit with the same UTR, as PhonePe does
  const uploadGpay = async (file: File) => {
    setMsg({ text: 'Google Pay स्टेटमेंट पढ़ा जा रहा है...' });
    try {
      const after = '(जो जमा अभी PNB से नहीं आईं, उनके नाम PNB फाइल के बाद फिर डालें)';
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (String.fromCharCode(...Array.from(bytes.subarray(0, 4))) === '%PDF') {
        // The Google Pay app's PDF: read on the server as before (sent as base64)
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...Array.from(bytes.subarray(i, i + 0x8000)));
        const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'gpay', pdf_base64: btoa(bin) }) });
        const out = await res.json();
        if (res.ok) {
          setMsg({ text: `Google Pay: ${out.credits} आई हुई रकम (${rupees(out.total)}) — ${out.updated} जमा में पूरा नाम जुड़ा। ${after}` });
          load(true);
          return;
        }
        if (res.status !== 400 || !/Received from/.test(out.error || '')) throw new Error(out.error);
        // Another PDF layout (Google Pay for Business...): read as a table below
      }
      const { rows: table } = await statementRows(file);
      const credits = parseGpayRows(table);
      if (!credits.length) throw new Error('इस फाइल में Google Pay की कोई आई हुई रकम (UPI Transaction ID के साथ) नहीं मिली — न पहचाने तो फाइल Rahul को भेजें');
      const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'phonepe', rows: credits.map(c => ({ utr: c.utr, name: c.name })) }) });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error);
      setMsg({ text: `Google Pay: ${credits.length} आई हुई रकम (${rupees(credits.reduce((t, c) => t + c.amount, 0))}) — ${out.updated} जमा में पूरा नाम जुड़ा। ${after}` });
      load(true);
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  // Himanshu's package: Bank_Milaan_Master.csv + edits.jsonl, picked together. His decisions replace the ones
  // that came from his earlier files; anything changed on the website is kept and listed.
  const importPackage = async (files: File[]) => {
    const master = files.find(f => /\.csv$/i.test(f.name));
    const edits = files.find(f => /\.jsonl$/i.test(f.name));
    if (!master || !edits) { setMsg({ text: 'दोनों फाइलें एक साथ चुनें: Bank_Milaan_Master.csv और edits.jsonl', error: true }); return; }
    try {
      const { rows, problems } = readPackage(await readFile(master), await readFile(edits));
      if (!rows.length) throw new Error(problems.join(' | ') || 'पैकेज में कोई जमा नहीं मिली');
      const t = packageTotals(rows);
      if (!confirm(`हिमांशु के पैकेज में ${t.credits} जमा, ${rupees(t.amount)} (पक्के ${t.confirmed}, बाहर ${t.out}, बाकी ${t.open}).\n\nवेबसाइट पर लाएँ? नई जमा जुड़ेंगी और उनकी फाइल से आए फैसले नए हो जाएँगे। कोई रसीद नहीं बनेगी, किसी का बकाया नहीं बदलेगा।`)) return;
      setMsg({ text: 'पैकेज लाया जा रहा है...' });
      const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'import_package', rows, label: `हिमांशु पैकेज ${master.name.slice(0, 30)}` }) });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error);
      setMsg({
        text: `✓ पैकेज आ गया: ${out.added} नई जमा, ${out.decided} फैसले नए, ${out.filled} खाली खाने भरे, ${out.links_added} नई UPI ID।` +
          (out.kept?.length ? ` वेबसाइट पर बदली ${out.kept.length} जमा वैसी ही रखी: ${out.kept.slice(0, 8).join(', ')}` : '') +
          (problems.length ? ` | ${problems.length} लाइनें नहीं पढ़ी गईं` : '')
      });
      const earliest = rows.reduce((m, r) => (r.credit_date < m ? r.credit_date : m), from);
      if (earliest !== from) setFrom(earliest); else load(true);
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  useEffect(() => {
    fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'receipt_setting' }) })
      .then(r => r.json()).then(d => { if (d.value) setReceiptSide({ value: d.value, ready: !!d.ready }); }).catch(() => {});
  }, []);
  const switchSide = async (value: 'claude' | 'app') => {
    if (value === 'app' && !confirm('अब से UPI रसीद वेबसाइट बनाएगी।\n\nयह तभी करें जब हिमांशु ने "live" कहा हो और उनकी तरफ़ से रसीद बनाना बंद हो गया हो — नहीं तो एक ही भुगतान की दो रसीद बनेंगी।\n\nबदलें?')) return;
    try {
      const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'receipt_setting', value }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'नहीं बदला (सिर्फ़ एडमिन बदल सकता है)');
      setReceiptSide({ value: d.value, ready: !!d.ready });
      setTicked(new Set());
    } catch (err: any) { setMsg({ text: err.message, error: true }); }
  };

  const hawkerOptions = useMemo(() => {
    const list = agents.map(a => ({ value: a.name, label: a.name }));
    for (const [code, name] of Object.entries(HAWKER_CODES)) if (!list.some(o => o.value === code)) list.push({ value: code, label: `${name} (${code})` });
    return list;
  }, [agents]);

  // The dropdown (बाकी + जाँचें / सब / पक्के / बाहर) when nothing is typed; a search looks through every credit of the
  // dates, in every field: sender, PhonePe name, UPI ID, mobile, UTR, bank text, customer no., Hindi and English name,
  // receipt no., hawker, amount
  const byStatus = useMemo(() => rows.filter(r =>
    show === 'all' ? true
      : show === 'pending' ? r.status === ''
      : show === 'norec' ? r.status === 'ok' && !r.receipt_no
      : r.status === show), [rows, show]);
  // Region number and name of a customer, for the cards
  const regionName = useMemo(() => { const m = new Map((all || []).map(c => [c.customer_id, c.region])); return (id: number) => m.get(id) || ''; }, [all]);
  const english = useMemo(() => new Map((all || []).map(c => [c.customer_id, c.name_eng])), [all]);
  // Each credit's search text, made once (not again on every key press)
  const searchText = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows) m.set(r.key, [r.payer_name, r.phonepe_name, r.payer_vpa, r.payer_mobile, r.key, r.txn_no, r.narration, r.customer_id, r.suggest_id,
      r.customer_name, r.suggest_name, english.get(Number(r.customer_id)), english.get(Number(r.suggest_id)), r.receipt_no, r.hawker, r.amount, r.note]
      .map(v => String(v ?? '')).join(' ').toLowerCase());
    return m;
  }, [rows, english]);
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return byStatus;
    const found = new Set<string>();
    for (const r of rows) if (searchText.get(r.key)?.includes(q)) { found.add(r.key); if (r.parent_key) found.add(r.parent_key); }
    // A credit found brings its split parts along
    return rows.filter(r => found.has(r.key) || (r.parent_key && found.has(r.parent_key)));
  }, [rows, byStatus, filter, searchText]);
  const total = shown.reduce((s, r) => s + (r.parent_key ? 0 : r.amount), 0);
  const days = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of shown) if (!r.parent_key) m.set(r.credit_date, (m.get(r.credit_date) || 0) + 1);
    return Array.from(m).sort((a, b) => a[0].localeCompare(b[0]));
  }, [shown]);
  // A date that is no longer in the list (other range or filter) falls back to all dates
  useEffect(() => { if (day && !days.some(([d]) => d === day)) setDay(''); }, [day, days]);
  const dayRows = useMemo(() => (day ? shown.filter(r => r.credit_date === day) : shown), [shown, day]);
  const dayTotal = dayRows.reduce((s, r) => s + (r.parent_key ? 0 : r.amount), 0);
  const found = picking && all ? searchCustomers(all, picking.text, 8) : [];

  const fileButton = (label: string, onFile: (f: File) => void, title: string, accept = '.csv,text/csv') => (
    <label title={title} className="px-1.5 py-0.5 text-[11px] bg-[#E6F4FE] hover:bg-[#C8E8FA] border border-[#006699] text-blue-900 font-bold cursor-pointer whitespace-nowrap rounded">
      {label}
      <input type="file" accept={accept} className="hidden" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
    </label>
  );

  return (
    <div className="d2-window w-full max-w-[1180px] max-h-[calc(100vh-2rem)] bg-[#ECE9D8] border-2 border-t-white border-l-white border-r-[#404040] border-b-[#404040] shadow-2xl flex flex-col font-tahoma text-xs">
      <div className="d2-title bg-[#0A246A] text-white px-2 py-1 flex items-center justify-between font-bold shrink-0">
        <span>🏦 Bank Milan (बैंक जमा मिलान) — बाकी: {pending}</span>
        <button onClick={onClose} className="w-5 h-4 bg-[#ECE9D8] border border-[#808080] text-black text-[10px] font-bold hover:bg-red-600 hover:text-white cursor-pointer">✕</button>
      </div>

      <div className="p-2 space-y-2 flex-1 min-h-0 flex flex-col select-text">
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select value={day} onChange={e => setDay(e.target.value)} className="px-2 py-1 border border-[#7F9DB9] bg-white font-bold rounded">
            <option value="">सभी तारीखें</option>
            {days.map(([d, n]) => <option key={d} value={d}>{dmy(d)} ({n})</option>)}
          </select>
          <select value={show} onChange={e => setShow(e.target.value as any)} className="px-2 py-1 border border-[#7F9DB9] bg-white font-bold rounded">
            <option value="pending">बाकी + जाँचें</option>
            <option value="all">सब</option>
            <option value="ok">पक्के</option>
            {UPI_RECEIPTS_ON && <option value="norec">पक्के, रसीद बाकी</option>}
            <option value="out">डेटाबेस से बाहर</option>
          </select>
          {fileButton('⬆ PNB', uploadPnb, 'PNB स्टेटमेंट — CSV, Excel या PDF, कोई भी (PNB ONE BIZ / नेट बैंकिंग से डाउनलोड किया)', STATEMENT_ACCEPT)}
          {fileButton('⬆ PhonePe', uploadPhonePe, 'PhonePe स्टेटमेंट — CSV, Excel या PDF, भेजने वाले का पूरा नाम जोड़ता है', STATEMENT_ACCEPT)}
          {fileButton('⬆ GPay', uploadGpay, 'Google Pay स्टेटमेंट — PDF, CSV या Excel, भेजने वाले का पूरा नाम जोड़ता है (UPI Transaction ID = बैंक का UTR)', STATEMENT_ACCEPT)}
          {fileButton('⬆ Paytm', uploadPaytm, 'Paytm स्टेटमेंट — CSV, Excel या PDF (Paytm for Business की भुगतान रिपोर्ट), हर Paytm जमा में ग्राहकों के हिस्से अपने-आप जुड़ते हैं', STATEMENT_ACCEPT)}
          <span className="font-bold text-[#800000] ml-2">तारीख</span>
          <DateInput value={from} onValue={v => setFrom(v)} className="px-1 border border-[#7F9DB9] bg-white" />
          <span>से</span>
          <DateInput value={to} onValue={v => setTo(v)} className="px-1 border border-[#7F9DB9] bg-white" />
          <label title="UPI रसीद कौन बनाता है — सिर्फ़ एक तरफ़ से" className="flex items-center gap-1 px-1.5 py-0.5 border border-[#808080] bg-white font-bold">
            UPI रसीद:
            <select value={receiptSide.value} disabled={!receiptSide.ready} onChange={e => switchSide(e.target.value as any)} className={`font-bold ${UPI_RECEIPTS_ON ? 'text-emerald-800' : 'text-slate-700'}`}>
              <option value="claude">Claude (हिमांशु)</option>
              <option value="app">App (वेबसाइट)</option>
            </select>
          </label>
          <button onClick={() => { setRegionOpts(null); setDayOpts({ from: day || from, to: day || to, utr: '', snoFrom: '', snoTo: '' }); }} title="तारीखें, क्रम और (चाहें तो) किस UTR के बाद से — चुनकर छापें" className="px-2 py-1 bg-[#0A246A] text-white font-bold cursor-pointer">🖨 दिन की शीट</button>
          <button onClick={() => printBook('book')} title="27-10 से आज तक की सब जमा — नई पहले, पेज जोड़ी में (दोनों तरफ़ छपाई)" className="px-2 py-1 bg-[#1F4E78] text-white font-bold cursor-pointer">📒 पूरा रजिस्टर</button>
          <button onClick={() => printList('naam')} title="जिनका ग्राहक या रसीद नं. बाकी है — पूरा बैंक विवरण, नई तारीख पहले (A4 आड़ा)" className="px-2 py-1 bg-[#7A3B00] text-white font-bold cursor-pointer">📋 नाम / रसीद बाकी</button>
          <button onClick={() => printList('jaanch')} title="जिनका ग्राहक अभी तय नहीं — पुरानी तारीख पहले, लिखने के लिए खाली खाने (A4 आड़ा)" className="px-2 py-1 bg-[#7A3B00] text-white font-bold cursor-pointer">📋 बाकी जाँच</button>
          <button onClick={printDouble} title="जिन ग्राहकों ने बकाया से ₹5 से ज़्यादा जमा किया — डबल (UPI + हॉकर), दो रसीदें, एडवांस, पुराना एडवांस (A4 आड़ा)" className="px-2 py-1 bg-[#8B0000] text-white font-bold cursor-pointer">📋 डबल / ज़्यादा जमा</button>
          <button onClick={runCheck} title="पक्की जमा को पुराने सॉफ्टवेयर की रसीदों से मिलाएँ: फ़र्क, दोहरी, कई, रसीद नहीं — और जहाँ एक ही रसीद मिले वहाँ रसीद नं. भरें" className="px-2 py-1 bg-[#004D40] text-white font-bold cursor-pointer">🔎 SQL जाँच</button>
          <button onClick={askRegions} title="Region वार और हॉकर वार UPI सूची, सारांश के साथ — पाँच सूचियाँ, ऊपर से चुनें और छापें" className="px-2 py-1 bg-[#1F4E78] text-white font-bold cursor-pointer">📋 Region / हॉकर</button>
          <label title="हिमांशु का पैकेज: Bank_Milaan_Master.csv और edits.jsonl दोनों एक साथ चुनें" className="px-2 py-1 bg-[#E6F4FE] hover:bg-[#C8E8FA] border border-[#006699] text-blue-900 font-bold cursor-pointer whitespace-nowrap">
            हिमांशु पैकेज
            <input type="file" multiple accept=".csv,.jsonl,text/csv" className="hidden" onChange={e => { const fs = Array.from(e.target.files || []); e.target.value = ''; if (fs.length) importPackage(fs); }} />
          </label>
        </div>

        {/* Search on its own line, always in the same place */}
        <div className="flex items-center gap-2 shrink-0">
          <input value={typed} onChange={e => setTyped(e.target.value)} placeholder="खोजें (सब जमा में): नाम हिंदी/English, ग्राहक नं., UPI ID, मोबाइल, UTR, राशि, रसीद नं..." className="flex-1 min-w-[160px] px-1.5 py-1 border border-[#7F9DB9] bg-white" />
          <button onClick={() => load()} title="फिर से लोड करें" className="px-2 py-1 border border-[#808080] bg-white font-bold cursor-pointer">↻</button>
        </div>

        {regionOpts && (
          <div className="flex flex-wrap items-center gap-2 shrink-0 px-2 py-1.5 bg-blue-50 border border-[#1F4E78]">
            <b className="text-[#1F4E78]">📋 Region / हॉकर:</b>
            <span className="font-bold">तारीख</span>
            <DateInput value={regionOpts.from} onValue={v => setRegionOpts(o => (o ? { ...o, from: v } : o))} className="px-1 border border-[#7F9DB9] bg-white" />
            <span>से</span>
            <DateInput value={regionOpts.to} onValue={v => setRegionOpts(o => (o ? { ...o, to: v } : o))} className="px-1 border border-[#7F9DB9] bg-white" />
            <span className="font-bold ml-2">Region</span>
            <select value={regionOpts.region} onChange={e => setRegionOpts(o => (o ? { ...o, region: e.target.value } : o))} className="px-1 py-0.5 border border-[#1F4E78] bg-white font-bold">
              <option value="">सब Region (हर Region नए पेज पर)</option>
              {regionList.map(r => <option key={r.region_id} value={r.region_id}>{r.name}</option>)}
            </select>
            <button onClick={() => { if (!regionOpts.from || !regionOpts.to) { setMsg({ text: 'तारीखें भरें', error: true }); return; } openRegions(regionOpts); }} className="px-3 py-1 bg-[#1F4E78] text-white font-bold cursor-pointer">खोलें</button>
            <button onClick={() => setRegionOpts(null)} className="px-2 py-1 border border-slate-400 bg-white cursor-pointer">बंद</button>
          </div>
        )}

        {dayOpts && (
          <div className="flex flex-wrap items-center gap-2 shrink-0 px-2 py-1.5 bg-blue-50 border border-[#0A246A]">
            <b className="text-[#0A246A]">🖨 दिन की शीट:</b>
            <span className="font-bold">तारीख</span>
            <DateInput value={dayOpts.from} onValue={v => setDayOpts(o => (o ? { ...o, from: v } : o))} className="px-1 border border-[#7F9DB9] bg-white" />
            <span>से</span>
            <DateInput value={dayOpts.to} onValue={v => setDayOpts(o => (o ? { ...o, to: v } : o))} className="px-1 border border-[#7F9DB9] bg-white" />
            <span className="font-bold ml-2">UTR के बाद</span>
            <input value={dayOpts.utr} onChange={e => setDayOpts(o => (o ? { ...o, utr: e.target.value.trim() } : o))} placeholder="खाली = सब" title="शीट पर लिखा आखिरी UTR (आखिरी 6 अंक या पूरा) — उसके बाद की जमा ही छपेंगी" className="w-32 px-1.5 py-0.5 border border-[#7F9DB9] bg-white font-mono" />
            <select value={sheetOrder} onChange={e => setSheetOrder(e.target.value as SheetOrder)} title="किस क्रम में छपे" className="px-1 py-0.5 border border-[#0A246A] bg-white font-bold text-[#0A246A]">
              {SHEET_ORDERS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
            <span className="font-bold ml-2">क्र.</span>
            <input value={dayOpts.snoFrom} onChange={e => setDayOpts(o => (o ? { ...o, snoFrom: e.target.value.replace(/\D/g, '') } : o))} placeholder="से" inputMode="numeric" title="शीट पर क्र. (सीरियल नं.) — इस नंबर से" className="w-14 px-1.5 py-0.5 border border-[#7F9DB9] bg-white font-mono text-center" />
            <span>–</span>
            <input value={dayOpts.snoTo} onChange={e => setDayOpts(o => (o ? { ...o, snoTo: e.target.value.replace(/\D/g, '') } : o))} placeholder="तक" inputMode="numeric" title="इस क्र. तक (खाली = आखिर तक)" className="w-14 px-1.5 py-0.5 border border-[#7F9DB9] bg-white font-mono text-center" />
            <button onClick={() => { if (!dayOpts.from || !dayOpts.to) { setMsg({ text: 'तारीखें भरें', error: true }); return; } if (dayOpts.snoFrom && dayOpts.snoTo && Number(dayOpts.snoFrom) > Number(dayOpts.snoTo)) { setMsg({ text: 'क्र. "से" "तक" से बड़ा है', error: true }); return; } printBook('day', dayOpts); }} className="px-3 py-1 bg-[#0A246A] text-white font-bold cursor-pointer">छापें</button>
            <button onClick={() => setDayOpts(null)} className="px-2 py-1 border border-slate-400 bg-white cursor-pointer">बंद</button>
          </div>
        )}

        {msg && <div className={`px-2 py-1 border font-bold shrink-0 break-words max-h-28 overflow-auto ${msg.error ? 'bg-red-50 border-red-400 text-red-800' : 'bg-emerald-50 border-emerald-400 text-emerald-900'}`}>{msg.text}</div>}
        {UPI_RECEIPTS_ON && ticked.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 shrink-0 px-2 py-1 bg-emerald-50 border border-emerald-300">
            <b className="text-emerald-900">🧾 {ticked.size} चुने · {rupees(rows.filter(r => ticked.has(r.key)).reduce((t, r) => t + r.amount, 0))}</b>
            <button onClick={() => setReceiptDialog(Array.from(ticked))} className="px-3 py-1 bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer">रसीद बनाएँ — पूर्वावलोकन</button>
            <button onClick={() => setTicked(new Set())} className="px-2 py-1 border border-slate-400 cursor-pointer">चुनाव हटाएँ</button>
          </div>
        )}
        {receiptDialog && <BankReceiptDialog keys={receiptDialog} onClose={() => setReceiptDialog(null)} onDone={() => { setTicked(new Set()); load(true); }} />}

        <div className="flex-1 min-h-0 flex gap-2">
          <div className="flex-1 min-h-0 overflow-auto bg-slate-50 border border-[#808080]">
            <div ref={sheetRef}>
              <div className="px-2 py-1 font-bold text-[13px] text-black bg-white border-b">बैंक जमा: {day ? dmy(day) : `${dmy(from)} से ${dmy(to)}`} — {dayRows.filter(r => !r.parent_key).length} जमा, {rupees(dayTotal)}</div>
              <BankMilanCards key={`${from}|${to}|${show}|${filter}|${day}`} rows={dayRows} loading={loading} all={all} regionName={regionName} hawkerOptions={hawkerOptions} patch={patch} split={split} unsplit={unsplit}
                receiptsOn={UPI_RECEIPTS_ON} ticked={ticked} toggleTick={(k, on) => setTicked(t => { const n = new Set(t); if (on) n.add(k); else n.delete(k); return n; })} />
            </div>
          </div>
        </div>
        <div className="text-[10px] text-slate-600 shrink-0">
          ✓ सही है = सुझाया ग्राहक पक्का · ✗ गलत = यह सुझाव दोबारा नहीं आएगा · बदलें = दूसरा ग्राहक · डेटाबेस में नहीं = ग्राहक की जमा नहीं · + दूसरा खाता = एक जमा कई ग्राहकों में बाँटें। हर खाना छोड़ते ही अपने-आप सेव होता है।
        </div>
      </div>
    </div>
  );
}
