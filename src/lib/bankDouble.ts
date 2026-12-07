// डबल / ज़्यादा जमा वाले ग्राहक: Himanshu's double.py ("Bank Milan — Integration Spec", 29-Nov-2026, Reports 5).
// For every customer: balance = dues + all bills + delivery − MalRecpAmt − LessAmt for the year (live).
// Listed when the customer has paid more than ₹5 extra. Groups, in this order:
//   डबल: UPI + हॉकर   — since 20-10 a UPI receipt (Narr 'UPI…', book 60001-60600, or linked to a bank credit) and a hawker receipt
//   दो/ज़्यादा रसीदें  — two or more receipts since 20-10
//   एडवांस           — extra not bigger than what was paid since 20-10
//   पुराना एडवांस     — extra bigger than all receipts since 20-10

export const SINCE = '2026-10-20';
// The UPI receipt series (books allotted to dukan from 60001; 65001 and up are the staff app's numbers)
const UPI_BOOK = [60001, 64999];

export type DoubleReceipt = { no: string; day: string; amount: number; less: number; by: string; month: string; upi: boolean };
export type DoubleCustomer = {
  customer_id: number; name_hindi: string; name_eng: string; region: string;
  last_bill: number; last_month: string; extra: number; paid_since: number;
  receipts: DoubleReceipt[]; bank: { day: string; amount: number; sender: string }[];
};
export type DoubleGroup = { title: string; rows: DoubleCustomer[] };

const r2 = (n: number) => Math.round(n * 100) / 100;
const FY = ['april', 'may', 'june', 'july', 'aug', 'sept', 'oct', 'nov', 'dec', 'jan', 'feb', 'march'];
const fyIndex = (m: string) => {
  const t = String(m || '').toLowerCase().trim();
  if (t === 'dues') return -1;
  return FY.findIndex(x => t.startsWith(x.slice(0, 3)));
};
const SHORT: Record<string, string> = { april: 'Apr', may: 'May', june: 'June', july: 'July', aug: 'Aug', sept: 'Sept', oct: 'Oct', nov: 'Nov', dec: 'Dec', jan: 'Jan', feb: 'Feb', march: 'Mar' };
const shortMonth = (m: string) => { const i = fyIndex(m); return i >= 0 ? SHORT[FY[i]] : String(m || ''); };

// "30/10/2026", "2026-10-30" -> 2026-10-30
export function receiptDay(remarks: any, recpDate: string): string {
  const tryOne = (s: string) => {
    const t = String(s || '').trim();
    let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
  };
  return tryOne(remarks?.mal_recp_dt) || tryOne(recpDate);
}

export function buildDouble(input: {
  customers: Map<number, { name_eng?: string; name_hindi_unicode?: string; region_id?: number }>;
  regions: Map<number, string>;
  headers: { customer_id: number; bill_id: number; month: string; due_amt?: number | null; del_amt?: number | null; dis_amt?: number | null }[];
  lines: { customer_id: number; bill_id: number; total_amt: number }[];
  receiptTotals: { customer_id: number; mal_recp_amt: number; less_amt: number }[];
  recentReceipts: { customer_id: number; mal_recp_amt: number; less_amt: number; month: string; recp_date: string; remarks: string }[];
  issues: { Collect_id: number; ReceiptFrom: string; ReceiptTo: string; sno?: number }[];
  collectors: Map<number, string>;
  bankCredits: { customer_id: number | null; status: string; credit_date: string; amount: number; payer_name: string; receipt_no: string | null }[];
}): { groups: DoubleGroup[]; customers: number; extra: number } {
  const bal = new Map<number, number>();
  const add = (id: number, n: number) => bal.set(id, (bal.get(id) || 0) + n);
  const lineSum = new Map<string, number>();
  for (const l of input.lines) lineSum.set(`${l.customer_id}|${l.bill_id}`, (lineSum.get(`${l.customer_id}|${l.bill_id}`) || 0) + Number(l.total_amt || 0));
  const lastBill = new Map<number, { i: number; amount: number; month: string }>();
  for (const h of input.headers) {
    const id = Number(h.customer_id), i = fyIndex(h.month);
    if (i === -1) { add(id, Number(h.due_amt || 0)); continue; }
    if (i < 0) continue;
    const amount = (lineSum.get(`${id}|${h.bill_id}`) || 0) + Number(h.del_amt || 0) - Number(h.dis_amt || 0);
    add(id, amount);
    const prev = lastBill.get(id);
    if (!prev || i > prev.i) lastBill.set(id, { i, amount: r2(amount), month: shortMonth(h.month) });
  }
  for (const r of input.receiptTotals) add(Number(r.customer_id), -Number(r.mal_recp_amt || 0) - Number(r.less_amt || 0));

  // Which collector's book a receipt number is in (the latest issue when ranges overlap)
  const issues = [...input.issues].sort((a, b) => Number(a.sno || 0) - Number(b.sno || 0));
  const bookOf = (no: number) => {
    let found: number | null = null;
    for (const b of issues) if (no >= Number(b.ReceiptFrom) && no <= Number(b.ReceiptTo)) found = Number(b.Collect_id);
    return found;
  };
  const linked = new Set(input.bankCredits.filter(c => c.status === 'ok' && c.customer_id && c.receipt_no).map(c => `${c.customer_id}|${String(c.receipt_no).trim()}`));

  const since = new Map<number, DoubleReceipt[]>();
  for (const r of input.recentReceipts) {
    let x: any = {};
    try { x = JSON.parse(r.remarks || '{}') || {}; } catch { /* plain text */ }
    const day = receiptDay(x, r.recp_date);
    if (!day || day < SINCE) continue;
    const no = String(x.manual_rep_no || x.mal_rep_no || '').trim();
    const n = Number(no);
    const upi = /^UPI/i.test(String(x.narr || '').trim()) || (n >= UPI_BOOK[0] && n <= UPI_BOOK[1]) || linked.has(`${r.customer_id}|${no}`);
    const collect = n ? bookOf(n) : null;
    const by = upi ? 'UPI' : (collect ? input.collectors.get(collect) || `#${collect}` : String(x.agent || '').trim() || '—');
    const id = Number(r.customer_id);
    since.set(id, [...(since.get(id) || []), { no, day, amount: Number(r.mal_recp_amt || 0), less: Number(r.less_amt || 0), by, month: shortMonth(r.month), upi }]);
  }
  const bank = new Map<number, DoubleCustomer['bank']>();
  for (const c of input.bankCredits) {
    if (c.status !== 'ok' || !c.customer_id || c.credit_date < SINCE) continue;
    bank.set(Number(c.customer_id), [...(bank.get(Number(c.customer_id)) || []), { day: c.credit_date, amount: Number(c.amount), sender: String(c.payer_name || '') }]);
  }

  const g: DoubleGroup[] = [
    { title: 'डबल: UPI + हॉकर', rows: [] }, { title: 'दो/ज़्यादा रसीदें', rows: [] },
    { title: 'एडवांस', rows: [] }, { title: 'पुराना एडवांस', rows: [] }
  ];
  for (const [id, b] of Array.from(bal)) {
    const balance = r2(b);
    if (!(balance < -5)) continue;
    const c = input.customers.get(id) || {};
    const recs = (since.get(id) || []).sort((a, x) => a.day.localeCompare(x.day) || a.no.localeCompare(x.no));
    const paid = r2(recs.reduce((s, r) => s + r.amount + r.less, 0));
    const lb = lastBill.get(id);
    const row: DoubleCustomer = {
      customer_id: id, name_hindi: String(c.name_hindi_unicode || '').trim(), name_eng: String(c.name_eng || '').trim(),
      region: c.region_id ? `${c.region_id} ${input.regions.get(Number(c.region_id)) || ''}`.trim() : '',
      last_bill: lb?.amount ?? 0, last_month: lb?.month || '', extra: r2(-balance), paid_since: paid,
      receipts: recs, bank: (bank.get(id) || []).sort((a, x) => a.day.localeCompare(x.day))
    };
    const i = recs.some(r => r.upi) && recs.some(r => !r.upi) ? 0 : recs.length >= 2 ? 1 : row.extra <= paid ? 2 : 3;
    g[i].rows.push(row);
  }
  for (const grp of g) grp.rows.sort((a, b) => b.extra - a.extra || a.customer_id - b.customer_id);
  const all = g.flatMap(x => x.rows);
  return { groups: g, customers: all.length, extra: r2(all.reduce((s, r) => s + r.extra, 0)) };
}

// ---- print (A4 landscape, his columns)
const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const dmS = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const dmD = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}`;

export function doubleHtml(data: { groups: DoubleGroup[]; customers: number; extra: number }, todayIso: string, lastMonth: string): string {
  let body = '';
  for (const grp of data.groups) {
    if (!grp.rows.length) continue;
    const sum = grp.rows.reduce((s, r) => s + r.extra, 0);
    body += `<tr class="grp"><td colspan="7">${esc(grp.title)} — ${grp.rows.length} ग्राहक, ज़्यादा जमा ₹${money(sum)}</td></tr>`;
    for (const r of grp.rows) {
      const recs = r.receipts.length
        ? r.receipts.map(x => `${esc(x.no)} · ${dmS(x.day)} · ₹${money(x.amount)}${x.less ? `, छूट ${money(x.less)}` : ''} · ${esc(x.by)} · ${esc(x.month)}`).join('<br>')
        : '<span class="none">20-10 के बाद रसीद नहीं</span>';
      const bank = r.bank.map(b => `${dmD(b.day)} ₹${money(b.amount)} ${esc(b.sender)}`).join('<br>');
      body += `<tr><td><b class="hn">${esc(r.name_hindi || r.name_eng)}</b> <span class="id">#${r.customer_id}</span>${r.name_hindi && r.name_eng ? `<br><span class="en">${esc(r.name_eng)}</span>` : ''}</td>
<td class="c">${esc(r.region)}</td><td class="r">${money(r.last_bill)}</td><td class="r extra">${money(r.extra)}</td><td class="sm">${recs}</td><td class="sm">${bank}</td><td></td></tr>`;
    }
  }
  const d = `${todayIso.slice(8, 10)}-${todayIso.slice(5, 7)}-${todayIso.slice(0, 4)}`;
  return `<!doctype html><html lang="hi"><head><meta charset="utf-8"><title>डबल ज़्यादा जमा ${d}</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;700&family=Noto+Sans:wght@400;700&display=swap" rel="stylesheet">
<style>
  @page { size: A4 landscape; margin: 9mm 10mm 11mm 10mm; @bottom-right { content: "पेज " counter(page) " / " counter(pages); font: 8pt 'Noto Sans Devanagari', sans-serif; } }
  body { margin: 0; font-family: 'Noto Sans', 'Noto Sans Devanagari', sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1 { font: 700 13pt 'Noto Sans Devanagari', sans-serif; margin: 0 0 1mm; }
  .note { font-size: 7.5pt; color: #333; margin-bottom: 2.5mm; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 8.3pt; }
  thead { display: table-header-group; }
  th { background: #1F4E78; color: #fff; text-align: left; font: 700 8pt 'Noto Sans Devanagari', sans-serif; padding: 1mm; border: 0.2mm solid #888; }
  td { border: 0.2mm solid #999; padding: 0.8mm 1mm; vertical-align: top; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  tr.grp td { background: #FCE9C8; font-weight: 700; font-family: 'Noto Sans Devanagari', sans-serif; }
  .hn { font-family: 'Noto Sans Devanagari', sans-serif; } .id { color: #888; } .en { font-size: 7.5pt; color: #444; }
  .r { text-align: right; } .c { text-align: center; } .sm { font-size: 7.6pt; }
  .extra { color: #C00000; font-weight: 700; }
  .none { color: #999; font-family: 'Noto Sans Devanagari', sans-serif; }
</style></head><body>
<h1>डबल / ज़्यादा जमा वाले ग्राहक — ${d}</h1>
<div class="note">ज़्यादा जमा = (बकाया + अप्रैल–${esc(lastMonth)} बिल + डिलीवरी) − (सारी रसीदें + छूट), वेबसाइट का अभी का हिसाब; ₹5 से कम का फ़र्क छोड़ा है। रसीदें 20-10-2026 के बाद की। कुल ${data.customers} ग्राहक, ₹${money(data.extra)}</div>
<table><colgroup><col style="width:17.5%"><col style="width:8%"><col style="width:5.5%"><col style="width:5.5%"><col style="width:27%"><col style="width:14.5%"><col style="width:13%"></colgroup>
<thead><tr><th>ग्राहक</th><th>क्षेत्र</th><th>आखिरी बिल (${esc(lastMonth)})</th><th>ज़्यादा जमा ₹</th><th>रसीदें (नं · तारीख · राशि · किसने · महीना)</th><th>बैंक UPI जमा</th><th>क्या करना है</th></tr></thead>
<tbody>${body}</tbody></table></body></html>`;
}
