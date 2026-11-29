// Himanshu's Bank Milan package (Bank_Milaan_Master.csv + edits.jsonl) read into the website's bank_credits rows.
// Master = what the bank says (one row per credit, split parts as "<key>-1", "-2" rows starting with ↳);
// edits.jsonl = his decisions: cid / ok / no / out + note / rec / hk / parent + amt.
// Spec: "Bank Milan — Integration Spec for Rahul's App" (29-Nov-2026), sections Data model and Migration.

export type PackageRow = {
  key: string;
  txn_no: string;
  credit_date: string;            // yyyy-mm-dd
  amount: number;
  payer_name: string;
  payer_vpa: string;
  payer_mobile: string;
  phonepe_name: string;
  parent_key: string | null;
  narration?: string | null;
  // decision
  status: '' | 'ok' | 'out';
  customer_id: number | null;     // confirmed customer, or for an open row his file's suggestion
  rejected: boolean;              // "no": the suggestion was wrong
  note: string;
  receipt_no: string;
  hawker: string;
};

// Hawker codes as the VB6 collectors (spec: sala 1, nemi 2, jagd 4, pawa 6, duka 7, para 12, swap)
export function hawkerCode(raw: string): string {
  const h = String(raw || '').trim().toLowerCase();
  if (!h) return '';
  if (h.startsWith('sal')) return 'sala';
  if (h.startsWith('nem')) return 'nemi';
  if (h.startsWith('jag')) return 'jagd';
  if (h.startsWith('paw') || h.startsWith('kal')) return 'pawa';
  if (h === 'd' || h.startsWith('duk')) return 'duka';
  if (h.startsWith('par')) return 'para';
  if (h.startsWith('swa')) return 'swap';
  return h;
}

// A small CSV reader (quotes, commas and new lines inside quotes)
export function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c !== '')) rows.push(row);
  return rows;
}

const dmyIso = (s: string) => {
  const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(String(s || '').trim());
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
};

export function readPackage(masterCsv: string, editsJsonl: string): { rows: PackageRow[]; problems: string[] } {
  const problems: string[] = [];
  const table = readCsv(masterCsv);
  const head = (table[0] || []).map(h => h.trim());
  const col = (name: string) => head.indexOf(name);
  const need = ['तारीख', 'Txn No', 'UTR', 'भेजने वाला (बैंक)', 'UPI ID', 'मोबाइल (UPI)', 'राशि ₹', 'ग्राहक ID', 'जाँच', 'PhonePe में नाम', 'रसीद नंबर', 'हॉकर', 'टिप्पणी'];
  const missing = need.filter(n => col(n) < 0);
  if (missing.length) return { rows: [], problems: [`Bank_Milaan_Master.csv में ये कॉलम नहीं मिले: ${missing.join(', ')}`] };

  const edits = new Map<string, any>();
  for (const line of String(editsJsonl || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { const x = JSON.parse(line); if (x && x.id) edits.set(String(x.id), { ...(edits.get(String(x.id)) || {}), ...(x.data || {}) }); }
    catch { problems.push(`edits.jsonl की एक लाइन पढ़ी नहीं गई: ${line.slice(0, 60)}`); }
  }

  const rows: PackageRow[] = [];
  for (const r of table.slice(1)) {
    const g = (name: string) => String(r[col(name)] ?? '').trim();
    const key = g('UTR');
    if (!key) { problems.push(`क्र. ${r[0]}: UTR खाली`); continue; }
    const date = dmyIso(g('तारीख'));
    if (!date) { problems.push(`${key}: तारीख ठीक नहीं (${g('तारीख')})`); continue; }
    const e = edits.get(key) || {};
    const check = g('जाँच');
    const fileId = Number(g('ग्राहक ID')) || null;
    const out = e.out === true || (!('out' in e) && check.startsWith('डेटाबेस से बाहर'));
    const typed = Number(e.cid) || null;
    const confirmed = !out && (typed !== null || e.ok === true);
    const isPart = /-\d+$/.test(key) && (g('भेजने वाला (बैंक)').startsWith('↳') || !!e.parent);
    const parent = isPart ? (e.parent ? String(e.parent) : key.replace(/-\d+$/, '')) : null;
    rows.push({
      key,
      txn_no: g('Txn No'),
      credit_date: date,
      amount: Number(String(g('राशि ₹')).replace(/,/g, '')) || 0,
      payer_name: g('भेजने वाला (बैंक)').replace(/^↳\s*/, ''),
      payer_vpa: g('UPI ID'),
      payer_mobile: g('मोबाइल (UPI)'),
      phonepe_name: g('PhonePe में नाम'),
      parent_key: parent,
      status: out ? 'out' : confirmed ? 'ok' : '',
      // A split part's customer is typed by him even without "ok"
      customer_id: out ? null : (typed ?? (e.no ? null : fileId)),
      rejected: e.no === true,
      note: String(e.note ?? (out ? check.replace(/^डेटाबेस से बाहर\s*—?\s*/, '') : '') ?? '').trim() || (g('टिप्पणी') || ''),
      receipt_no: String(e.rec ?? g('रसीद नंबर') ?? '').trim(),
      hawker: hawkerCode(e.hk ?? g('हॉकर'))
    });
  }
  // A split part with a customer is a decision even when he never pressed ✓ on it
  for (const row of rows) if (row.parent_key && row.customer_id && row.status === '') row.status = 'ok';
  return { rows, problems };
}

// Totals the way his master counts them: one per bank credit (split parts are not extra credits)
export function packageTotals(rows: { key: string; parent_key: string | null; amount: number; status: string; credit_date: string }[]) {
  const credits = rows.filter(r => !r.parent_key);
  const byDay = new Map<string, { count: number; amount: number }>();
  for (const r of credits) {
    const d = byDay.get(r.credit_date) || { count: 0, amount: 0 };
    d.count++; d.amount = Math.round((d.amount + Number(r.amount)) * 100) / 100;
    byDay.set(r.credit_date, d);
  }
  return {
    credits: credits.length,
    amount: Math.round(credits.reduce((s, r) => s + Number(r.amount), 0) * 100) / 100,
    rows: rows.length,
    confirmed: rows.filter(r => r.status === 'ok').length,
    out: rows.filter(r => r.status === 'out').length,
    open: rows.filter(r => r.status === '').length,
    byDay
  };
}
