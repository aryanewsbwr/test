// SQL vs बैंक जाँच: Himanshu's check1119.py ("Bank Milan — Integration Spec", 29-Nov-2026, Receipts + Reports 6).
// For each confirmed credit with a customer, that customer's receipts from 20-10 onward (MalRecpAmt per
// customer, rows of one receipt number added up):
//   Fill      no रसीद typed, exactly one unused receipt of the same amount -> fill रसीद + हॉकर (collector of the book)
//   फ़र्क      रसीद typed but the receipt's amount differs, or the number is not in the receipts -> listed, never changed
//   Duplicate the same receipt number on two credits -> listed
//   Several   more than one receipt could fit -> all listed, he picks
//   SQL में रसीद नहीं  confirmed, no receipt at all
// Plus the credits whose customer is not chosen yet (ग्राहक नहीं भरा).

import { receiptDay, SINCE } from './bankDouble';
import { isOwnDeposit } from './bankMilan';

// VB6 collectors -> the hawker codes of the register
export const COLLECTOR_CODE: Record<number, string> = { 1: 'sala', 2: 'nemi', 3: 'swap', 4: 'jagd', 6: 'pawa', 7: 'duka', 12: 'para' };

export type CheckCredit = {
  key: string; credit_date: string; amount: number; payer_name: string | null; parent_key: string | null;
  status: string; customer_id: number | null; receipt_no: string | null; hawker: string | null;
};
export type SqlReceipt = { no: string; day: string; amount: number; less: number; customer_id: number; collector: string; code: string; month: string };
export type CheckRow = { key: string; day: string; sender: string; amount: number; customer_id: number | null; typed: string; sql: SqlReceipt[]; note: string; fill?: { receipt_no: string; hawker: string } };

export function buildCheck(input: {
  credits: CheckCredit[];
  receipts: { customer_id: number; mal_recp_amt: number; less_amt: number; month: string; recp_date: string; remarks: string }[];
  issues: { Collect_id: number; ReceiptFrom: string; ReceiptTo: string; sno?: number }[];
  collectors: Map<number, string>;
}) {
  const issues = [...input.issues].sort((a, b) => Number(a.sno || 0) - Number(b.sno || 0));
  const bookOf = (no: number) => {
    let found: number | null = null;
    for (const b of issues) if (no >= Number(b.ReceiptFrom) && no <= Number(b.ReceiptTo)) found = Number(b.Collect_id);
    return found;
  };

  // Receipts by customer and receipt number (multi-bill receipts share the number: amounts added)
  const byCust = new Map<number, Map<string, SqlReceipt>>();
  const byNo = new Map<string, SqlReceipt[]>();
  for (const r of input.receipts) {
    let x: any = {};
    try { x = JSON.parse(r.remarks || '{}') || {}; } catch { /* plain text */ }
    const no = String(x.manual_rep_no || x.mal_rep_no || '').trim();
    if (!no || no === '0') continue;
    const day = receiptDay(x, r.recp_date);
    const cid = Number(r.customer_id);
    const m = byCust.get(cid) || new Map<string, SqlReceipt>();
    const have = m.get(no);
    if (have) { have.amount += Number(r.mal_recp_amt || 0); have.less += Number(r.less_amt || 0); if (day && (!have.day || day < have.day)) have.day = day; continue; }
    const collect = Number(no) ? bookOf(Number(no)) : null;
    const rec: SqlReceipt = {
      no, day, amount: Number(r.mal_recp_amt || 0), less: Number(r.less_amt || 0), customer_id: cid,
      collector: collect ? input.collectors.get(collect) || `#${collect}` : String(x.agent || ''), code: collect ? COLLECTOR_CODE[collect] || '' : '',
      month: String(r.month || '')
    };
    m.set(no, rec); byCust.set(cid, m);
    byNo.set(no, [...(byNo.get(no) || []), rec]);
  }

  const out = { fill: [] as CheckRow[], diff: [] as CheckRow[], duplicate: [] as CheckRow[], several: [] as CheckRow[], noReceipt: [] as CheckRow[], noCustomer: [] as CheckRow[] };
  const row = (c: CheckCredit, sql: SqlReceipt[], note: string): CheckRow => ({
    key: c.key, day: c.credit_date, sender: c.payer_name || '', amount: Number(c.amount), customer_id: c.customer_id ?? null,
    typed: String(c.receipt_no || '').trim(), sql, note
  });
  const isNumber = (s: string) => /^\d+$/.test(s) && s !== '0';

  // Receipt numbers already typed on a credit are used; the same number on two credits is a duplicate
  const typedOn = new Map<string, CheckCredit[]>();
  for (const c of input.credits) {
    const t = String(c.receipt_no || '').trim();
    if (isNumber(t) && c.status !== 'out') typedOn.set(t, [...(typedOn.get(t) || []), c]);
  }
  // One receipt may rightly cover several payments of the same customer (₹5 + ₹150 = receipt ₹155)
  const fits = (r: SqlReceipt, amount: number) => [r.amount, r.amount + r.less, r.amount - r.less].some(x => Math.abs(x - amount) <= 0.5);
  const together = new Set<string>();
  for (const [no, list] of Array.from(typedOn)) {
    if (list.length < 2) continue;
    const cid = Number(list[0].customer_id);
    const r = byCust.get(cid)?.get(no);
    const sum = list.reduce((t, c) => t + Number(c.amount), 0);
    if (r && list.every(c => Number(c.customer_id) === cid) && fits(r, sum)) { list.forEach(c => together.add(c.key)); continue; }
    for (const c of list) out.duplicate.push(row(c, byNo.get(no) || [], `रसीद ${no} ${list.length} जमा पर`));
  }
  const used = new Set(typedOn.keys());

  // Credits with parts: the parts carry the customers; the credit itself only its own rest
  const parts = new Map<string, number>();
  for (const c of input.credits) if (c.parent_key) parts.set(c.parent_key, (parts.get(c.parent_key) || 0) + Number(c.amount));

  for (const c of [...input.credits].sort((a, b) => a.credit_date.localeCompare(b.credit_date) || a.key.localeCompare(b.key))) {
    if (c.status === 'out') continue;
    // ATM / cash deposits (Rahul's own) are not customers' money and are never printed
    if (c.status !== 'ok' || !c.customer_id) { if (!c.parent_key && !parts.has(c.key) && !isOwnDeposit(c)) out.noCustomer.push(row(c, [], '')); continue; }
    const amount = parts.has(c.key) ? Math.round((Number(c.amount) - (parts.get(c.key) || 0)) * 100) / 100 : Number(c.amount);
    if (!(amount > 0)) continue;
    const mine = Array.from(byCust.get(Number(c.customer_id))?.values() || []).filter(r => !r.day || r.day >= SINCE);
    const typed = String(c.receipt_no || '').trim();
    if (typed) {
      if (!isNumber(typed)) continue;                   // "Cash Sale" and the like
      const r = byCust.get(Number(c.customer_id))?.get(typed);
      if (!r) {
        const other = (byNo.get(typed) || []).filter(x => x.customer_id !== Number(c.customer_id));
        out.diff.push(row({ ...c, amount }, other, other.length ? `रसीद ${typed} किसी और ग्राहक की है (#${other.map(o => o.customer_id).join(', #')})` : `रसीद ${typed} SQL में नहीं (अभी नहीं डली?)`));
      } else if (!together.has(c.key) && !fits(r, amount)) {
        out.diff.push(row({ ...c, amount }, [r], `राशि अलग: बैंक ₹${amount}, रसीद ₹${r.amount}${r.less ? ` + छूट ₹${r.less}` : ''}`));
      }
      continue;
    }
    const fit = mine.filter(r => !used.has(r.no) && fits(r, amount));
    if (fit.length === 1) {
      const r = fit[0];
      used.add(r.no);
      out.fill.push({ ...row({ ...c, amount }, [r], `रसीद ${r.no} भरी जा सकती है`), fill: { receipt_no: r.no, hawker: r.code || '' } });
    } else if (fit.length > 1) out.several.push(row({ ...c, amount }, fit, `${fit.length} रसीदें इसी राशि की — एक चुनें`));
    else out.noReceipt.push(row({ ...c, amount }, mine.slice(0, 4), mine.length ? 'इसी राशि की रसीद नहीं (20-10 के बाद की रसीदें दिखाई हैं)' : '20-10 के बाद कोई रसीद नहीं'));
  }
  return out;
}

// ---- print (A4 landscape, one section per result, like his Excel sheets)
const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const dmy = (iso: string) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');

export function checkHtml(data: ReturnType<typeof buildCheck>, names: Record<string, string>, todayIso: string) {
  const sections: [string, CheckRow[], boolean][] = [
    ['फ़र्क (रसीद नं. भरा है, पर SQL से मेल नहीं)', data.diff, false],
    ['एक रसीद नं. दो जमा पर', data.duplicate, false],
    ['एक से ज़्यादा रसीद हो सकती है — चुनें', data.several, false],
    ['भरी जा सकती हैं (एक ही रसीद मिली)', data.fill, false],
    ['SQL में रसीद नहीं', data.noReceipt, true],
    ['ग्राहक नहीं भरा', data.noCustomer, false]
  ];
  let body = '';
  for (const [title, rows, tick] of sections) {
    body += `<h2>${esc(title)} — ${rows.length}</h2>`;
    if (!rows.length) { body += '<p class="none">कोई नहीं</p>'; continue; }
    body += `<table><colgroup><col style="width:7%"><col style="width:11%"><col style="width:6%"><col style="width:22%"><col style="width:8%"><col style="width:${tick ? 34 : 38}%"><col style="width:${tick ? 8 : 0}%"></colgroup>
<thead><tr><th>तारीख</th><th>भेजने वाला</th><th>राशि ₹</th><th>ग्राहक</th><th>भरा रसीद नं.</th><th>SQL रसीद (नं · तारीख · राशि · किसने) / बात</th>${tick ? '<th>रसीद बनाएँ ✓</th>' : '<th></th>'}</tr></thead><tbody>`;
    for (const r of rows) {
      const sql = r.sql.map(s => `${esc(s.no)} · ${s.day ? dmy(s.day) : '—'} · ₹${money(s.amount)}${s.less ? ` + छूट ${money(s.less)}` : ''} · ${esc(s.collector || '—')}${s.customer_id !== r.customer_id ? ` · #${s.customer_id}` : ''}`).join('<br>');
      body += `<tr><td>${dmy(r.day)}</td><td>${esc(r.sender)}</td><td class="r">${money(r.amount)}</td>
<td>${r.customer_id ? `<span class="hn">${esc(names[r.customer_id] || '')}</span> <span class="id">#${r.customer_id}</span>` : ''}</td>
<td class="b">${esc(r.typed)}</td><td>${sql}${sql && r.note ? '<br>' : ''}<span class="note">${esc(r.note)}</span></td><td></td></tr>`;
    }
    body += '</tbody></table>';
  }
  const d = dmy(todayIso);
  return `<!doctype html><html lang="hi"><head><meta charset="utf-8"><title>SQL vs बैंक जाँच ${d}</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;700&family=Noto+Sans:wght@400;700&display=swap" rel="stylesheet">
<style>
  @page { size: A4 landscape; margin: 9mm 10mm 11mm 10mm; @bottom-right { content: "पेज " counter(page) " / " counter(pages); font: 8pt 'Noto Sans Devanagari', sans-serif; } }
  body { margin: 0; font-family: 'Noto Sans', 'Noto Sans Devanagari', sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1 { font: 700 13pt 'Noto Sans Devanagari', sans-serif; margin: 0 0 2mm; }
  h2 { font: 700 10.5pt 'Noto Sans Devanagari', sans-serif; margin: 4mm 0 1.5mm; color: #1F4E78; break-after: avoid; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 8.2pt; }
  thead { display: table-header-group; }
  th { background: #1F4E78; color: #fff; text-align: left; font: 700 8pt 'Noto Sans Devanagari', sans-serif; padding: 1mm; border: 0.2mm solid #888; }
  td { border: 0.2mm solid #999; padding: 0.8mm 1mm; vertical-align: top; }
  tr { break-inside: avoid; }
  .r { text-align: right; } .b { font-weight: 700; } .hn { font-family: 'Noto Sans Devanagari', sans-serif; } .id { color: #888; }
  .note { color: #C00000; font-family: 'Noto Sans Devanagari', sans-serif; font-size: 7.8pt; }
  .none { color: #888; font-size: 8pt; margin: 0 0 2mm; }
</style></head><body>
<h1>SQL vs बैंक जाँच — ${d} <span style="font-weight:400;font-size:8.5pt">(पक्की जमा और उनके ग्राहक की 20-10-2026 के बाद की रसीदें)</span></h1>
${body}</body></html>`;
}
