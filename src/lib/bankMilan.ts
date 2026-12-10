// Bank Milan (बैंक जमा मिलान): reading the PNB and PhonePe statements, and the signals that tell
// which customer a UPI credit came from. Moved onto the website from Himanshu's own matching
// project (aryan_bank_milan, 27 Oct - 24 Nov 2026); the rules are his.

export interface BankCredit {
  key: string;            // UTR, or "<Txn No>_<amount>" when the line has none
  txn_no: string;
  credit_date: string;    // yyyy-mm-dd
  amount: number;
  narration: string;
  payer_name: string;
  payer_bank: string;
  payer_vpa: string;
  payer_mobile: string;
}

export interface PhonePeCredit { utr: string; name: string; amount: number }

// A small CSV reader (quoted fields, commas and new lines inside quotes)
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// The payer's 10-digit mobile number when the UPI ID starts with it (9414831572@axl, 919887500875@wa)
export function mobileFromVpa(vpa: string): string {
  const digits = String(vpa || '').match(/^\d+/)?.[0] || '';
  const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : '';
}

// "UPI/CR/<UTR>/<name>/<bank>/<UPI ID>/<remark>" (other credits: NEFT, cheque...)
function readNarration(text: string) {
  const m = text.match(/^UPI\/(?:CR|DR)\/(\d+)\/([^/]*)\/([^/]*)\/([^/]*)/);
  if (m) {
    const vpa = m[4].trim();
    return { utr: m[1], name: m[2].replace(/\s+/g, ' ').trim(), bank: m[3].trim(), vpa, mobile: mobileFromVpa(vpa) };
  }
  const name = text.includes('NEFT') ? text.split('/').pop()!.trim() : text.replace(/^\d+\s+O\/W\s+\d+\s+/, '').trim();
  return { utr: '', name, bank: '', vpa: '', mobile: '' };
}

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
// 24/11/2026, 24-11-2026, 24.11.2026, 24-Nov-2026, 24 Nov 2026, 2026-11-24 (a time after it is fine)
const isoFromDmy = (d: string) => {
  const t = String(d || '').trim();
  const year = (y: string) => (y.length === 2 ? `20${y}` : y);   // 24/11/26 = 2026
  let m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2}(?!\d))/);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return `${year(m[3])}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = t.match(/^(\d{1,2})[\s/-]([A-Za-z]{3})[A-Za-z]*,?[\s/-](\d{4}|\d{2}(?!\d))/);
  if (m && MONTHS[m[2].toLowerCase()]) return `${year(m[3])}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
};
const money = (s: string) => Number(String(s || '').replace(/,|cr\.?|₹|inr/gi, '').trim()) || 0;

// The columns of a statement with a heading row (Txn Date, Description, Cr Amount...), whatever their order
// (heading words like "Credit Amount (INR)", "Cr. Amt", "Deposits", "Txn Date & Time" are understood; a statement with
// one Amount column and a Dr/Cr column works too)
function headingColumns(row: string[]) {
  const cells = row.map(c => String(c || '').replace(/\s+/g, ' ').trim());
  const plain = cells.map(c => c.replace(/\((₹|inr|rs\.?)\)|₹|\binr\b|\brs\.?(?=\s|$)/gi, '').replace(/\./g, '').replace(/\s+/g, ' ').trim());
  const at = (re: RegExp, list = plain) => list.findIndex(c => re.test(c));
  const dates = plain.map((c, i) => (/^(txn|transaction|tran|posting|post|value)?\s*date\b/i.test(c) ? i : -1)).filter(i => i >= 0);
  const date = dates.find(i => !/^value/i.test(plain[i])) ?? dates[0] ?? -1;   // the transaction date before the value date
  const desc = at(/description|narration|particulars|remarks|details/i);
  let cr = at(/^(cr|credit|deposit)s?( amt| amount)?$/i);
  if (cr < 0) cr = at(/^amount \(?cr\)?$|^(cr|credit|deposit) amount\b/i);
  const amount = cr < 0 ? at(/^(txn |transaction )?amount$/i) : -1;
  const type = at(/^(dr ?\/ ?cr|cr ?\/ ?dr|d ?\/ ?c|c ?\/ ?d|(txn |transaction )?type|credit ?\/ ?debit|debit ?\/ ?credit)$/i);
  const txn = at(/^(txn|transaction|tran)\s*(no|id|number|ref( no)?)$/i);
  if (date < 0 || desc < 0) return null;
  if (cr >= 0) return { date, desc, cr, txn, amount: -1, type: -1 };
  if (amount >= 0) return { date, desc, cr: -1, txn, amount, type };
  return null;
}
// A short fingerprint of a bank text (a key for credits that have no UTR and no Txn No)
const shortHash = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

/** Rows of cells written as CSV text (an Excel or PDF statement goes through the same readers as a CSV) */
export function rowsToCsv(rows: string[][]): string {
  return rows.map(r => r.map(c => { const v = String(c ?? ''); return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(',')).join('\n');
}

/**
 * A PNB statement CSV: the new ONE BIZ layout (Txn No, Txn Date dd/mm/yyyy, Description, Branch,
 * Cheque, Dr, Cr, Balance) or the older 15-column one (date dd-mm-yyyy in the 4th column). Credits only.
 */
export function parsePnbStatement(text: string): BankCredit[] {
  const out: BankCredit[] = [];
  let cols: ReturnType<typeof headingColumns> = null;
  for (const r of parseCsv(text.replace(/^﻿/, ''))) {
    let txn = '', date = '', desc = '', cr = 0;
    const heading = headingColumns(r);
    if (heading) { cols = heading; continue; }
    if (cols && isoFromDmy(r[cols.date] || '')) {
      txn = cols.txn >= 0 ? r[cols.txn] || '' : ''; date = isoFromDmy(r[cols.date]); desc = r[cols.desc] || '';
      if (cols.cr >= 0) cr = money(r[cols.cr]);
      else {
        // One Amount column: a credit when its Dr/Cr column (or the amount itself) says Cr
        const amt = String(r[cols.amount] || '');
        const kind = cols.type >= 0 ? String(r[cols.type] || '') : (amt.match(/\b(cr|dr)\.?\s*$/i)?.[1] || '');
        cr = /^\s*(cr|credit|c)\b/i.test(kind) ? money(amt.replace(/\b(cr|dr)\.?\s*$/i, '')) : 0;
      }
    } else if (r.length >= 8 && /^\d{2}\/\d{2}\/\d{4}$/.test((r[1] || '').trim())) {
      txn = r[0]; date = isoFromDmy(r[1]); desc = r[2]; cr = money(r[6]);
    } else if (r.length >= 14 && /^\d{2}-\d{2}-\d{4}$/.test((r[3] || '').trim())) {
      txn = r[1]; date = isoFromDmy(r[3]); desc = r[5]; cr = money(r[12]);
    } else continue;
    if (!date || cr <= 0) continue;
    const n = readNarration(desc.trim());
    out.push({
      key: n.utr || (txn.trim() ? `${txn.trim()}_${Math.round(cr)}` : `N${date.replace(/-/g, '')}_${Math.round(cr)}_${shortHash(desc.trim())}`),
      txn_no: txn.trim(), credit_date: date, amount: Math.round(cr * 100) / 100, narration: desc.trim(),
      payer_name: n.name, payer_bank: n.bank, payer_vpa: n.vpa, payer_mobile: n.mobile
    });
  }
  return out;
}

// PhonePe business statement: "Received from <name>" with the UTR the PNB line carries too
// (the known PhonePe CSV layout first; any other layout by its headings: UTR, Type/Credit-Debit, name/details, Amount)
export function parsePhonePeStatement(text: string): PhonePeCredit[] {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const known = rows
    .filter(r => r.length > 7 && r[5]?.trim() === 'CREDIT')
    .map(r => ({ utr: String(r[4] || '').trim().replace(/^0+/, ''), name: String(r[2] || '').replace(/^Received from\s+/i, '').trim(), amount: money(r[7]) }))
    .filter(r => r.utr);
  if (known.length) return known;
  const clean = rows.map(r => r.map(c => String(c ?? '').replace(/^'+/, '').replace(/\s+/g, ' ').trim()));
  const hi = clean.findIndex(r => r.some(c => /utr|bank ref|rrn/i.test(c)) && r.some(c => /amount/i.test(c)));
  if (hi < 0) return [];
  const head = clean[hi].map(h => h.toLowerCase());
  const col = (...res: RegExp[]) => { for (const re of res) { const i = head.findIndex(h => re.test(h)); if (i >= 0) return i; } return -1; };
  const utr = col(/utr/, /bank ref/, /rrn/);
  const amount = col(/^amount/, /amount/);
  const type = col(/^(txn |transaction )?type$/, /credit ?\/ ?debit|debit ?\/ ?credit|dr ?\/ ?cr|cr ?\/ ?dr/);
  const name = col(/received from|payer|sender|customer name|from/, /details|description|name/);
  const out: PhonePeCredit[] = [];
  for (const r of clean.slice(hi + 1)) {
    const u = String(r[utr] || '').replace(/\D/g, '').replace(/^0+/, '');
    const who = String(name >= 0 ? r[name] || '' : '');
    const kind = type >= 0 ? String(r[type] || '') : '';
    if (!u || (type >= 0 ? !/^(cr|credit|received)/i.test(kind) : !/received from/i.test(who))) continue;
    out.push({ utr: u, name: who.replace(/^(Received from|Paid by)\s+/i, '').trim(), amount: money(String(r[amount] || '')) });
  }
  return out;
}

// Paytm for Business payments report: one row per customer payment, settled to the bank as one
// "PAYTM PAYMENTS SERVICES" credit. Columns are found by their heading, so the common Paytm layouts work.
export interface PaytmPayment {
  date: string;            // yyyy-mm-dd of the payment
  amount: number;
  name: string;            // customer's name as Paytm shows it
  vpa: string;
  mobile: string;
  ref: string;             // RRN / UTR / order id
  settle: string;          // settlement id or UTR, when the file has one
  settle_date: string;     // yyyy-mm-dd the money went to the bank, when the file has it
}
const isoAny = (d: string) => {
  const t = String(d || '').trim();
  const iso = isoFromDmy(t);
  if (iso) return iso;
  const m = t.match(/^([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);   // Nov 28, 2026
  return m && MONTHS[m[1].toLowerCase()] ? `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}` : '';
};
export function parsePaytmStatement(text: string): { payments: PaytmPayment[]; columns: string[]; problem?: string } {
  const rows = parseCsv(text.replace(/^﻿/, '')).map(r => r.map(c => String(c ?? '').replace(/^'+/, '').trim()));
  // The heading row: the first one with an amount column and a date column
  const hi = rows.findIndex(r => r.some(c => /amount/i.test(c)) && r.some(c => /date|time/i.test(c)));
  if (hi < 0) return { payments: [], columns: [], problem: 'इस फाइल में राशि (Amount) और तारीख (Date) के कॉलम नहीं मिले' };
  const head = rows[hi].map(h => h.toLowerCase());
  const col = (...res: RegExp[]) => { for (const re of res) { const i = head.findIndex(h => re.test(h)); if (i >= 0) return i; } return -1; };
  const at = {
    amount: col(/^(transaction|txn|order|payment)?\s*amount/, /amount/),
    date: col(/^(transaction|txn|payment|order)\s*(date|time)/, /^date/, /created/, /date/),
    status: col(/status/),
    name: col(/customer\s*name/, /payer\s*name/, /sender\s*name/, /^name$/, /customer/),
    vpa: col(/vpa/, /upi\s*id/, /payer\s*(upi|address)/),
    mobile: col(/mobile/, /phone/),
    ref: col(/rrn/, /bank\s*(txn|transaction)?\s*(ref|id)/, /utr/, /order\s*id/, /transaction\s*id/),
    settle: col(/settlement\s*(id|utr|ref)/, /payout\s*(id|utr)/, /utr\s*no/),
    settle_date: col(/settle(ment|d)?\s*date/, /payout\s*date/)
  };
  if (at.amount < 0 || at.date < 0) return { payments: [], columns: rows[hi], problem: 'राशि या तारीख का कॉलम नहीं पहचाना गया' };
  const g = (r: string[], i: number) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  const payments: PaytmPayment[] = [];
  for (const r of rows.slice(hi + 1)) {
    if (r.length < 2) continue;
    const status = g(r, at.status).toLowerCase();
    if (status && !/success|settled|paid|complete/.test(status)) continue;   // failed / refunded payments are left out
    const amount = money(g(r, at.amount));
    const date = isoAny(g(r, at.date));
    if (!(amount > 0) || !date) continue;
    const vpa = g(r, at.vpa);
    const mobileRaw = g(r, at.mobile).replace(/\D/g, '');
    payments.push({
      date, amount: Math.round(amount * 100) / 100, name: g(r, at.name), vpa,
      mobile: /^[6-9]\d{9}$/.test(mobileRaw.slice(-10)) ? mobileRaw.slice(-10) : mobileFromVpa(vpa),
      ref: g(r, at.ref), settle: g(r, at.settle), settle_date: isoAny(g(r, at.settle_date))
    });
  }
  return { payments, columns: rows[hi] };
}

// ---- name likeness (PhonePe name or the bank's short sender name against a customer's name)
const STOP = new Set(['ji', 'mr', 'mrs', 'dr', 'smt', 's', 'o', 'so', 'br', 'kumar', 'singh', 'sri', 'shri', 'the']);
export const nameWords = (s: string) => (String(s || '').toLowerCase().match(/[a-z0-9]+/g) || []);
const coreWords = (s: string) => nameWords(s).filter(w => w.length >= 3 && !STOP.has(w) && !/\d/.test(w));
const sameWord = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** The payer's first name word: only customers with that word (or its first 4 letters) can fit at all */
export function firstCoreWord(payer: string): string { return coreWords(payer)[0] || ''; }

/** How many of the payer's name words are in the customer's name (0 when the first word is not) */
export function nameFit(payer: string, customerName: string): { fit: number; words: number } {
  const core = coreWords(payer);
  const theirs = nameWords(customerName);
  if (!core.length || !theirs.some(t => sameWord(core[0], t))) return { fit: 0, words: core.length };
  return { fit: core.filter(w => theirs.some(t => sameWord(w, t))).length, words: core.length };
}

// The hawker codes used in Himanshu's register
export const HAWKER_CODES: Record<string, string> = {
  sala: 'Salam', pawa: 'PawanKaluDada', kalu: 'PawanKaluDada', duka: 'दुकान (Office)', para: 'Paras',
  nemi: 'Nemi Nath Ji', jagd: 'Jagdish', swap: 'Swapnil'
};

/**
 * Rahul's own money into the account (ATM deposit, cash deposit): shown on the Bank Milan screen, never
 * printed, so staff do not see it on the sheets (9 Dec 2026). PNB writes them "ATM DEP 3073 PNB ...",
 * "CASH DEP ...", "BY CASH ...". A split part goes with its credit.
 */
const OWN_DEPOSIT = /(^|[^A-Z])(ATM\s*DEP|CASH\s*DEP(OSIT)?|CSH\s*DEP|BY\s+CASH|CDM\s*DEP|SELF\s+DEP(OSIT)?)([^A-Z]|$)/i;
export const isOwnDeposit = (r: { narration?: string | null; payer_name?: string | null }) =>
  OWN_DEPOSIT.test(String(r.narration || '')) || OWN_DEPOSIT.test(String(r.payer_name || ''));
/** The rows to print: without own deposits (and their parts) */
export function withoutOwnDeposits<T extends { key: string; parent_key?: string | null; narration?: string | null; payer_name?: string | null }>(rows: T[]): T[] {
  const own = new Set(rows.filter(isOwnDeposit).map(r => r.key));
  return rows.filter(r => !own.has(r.key) && !(r.parent_key && own.has(r.parent_key)));
}

/**
 * The Paytm app's own UPI statement ("Paytm_UPI_Statement_….xlsx / .pdf", 10 Dec 2026): one line per payment with
 * the sender's name and "UPI Ref No", which is the UTR of the same payment on the PNB statement (each Paytm payment
 * reaches PNB by itself). Only money received (+). Excel: a table (Date, Time, Transaction Details, …, Amount,
 * UPI Ref No.). PDF: each payment over a few lines ("08 Dec" + name + "+ Rs.180", then "UPI Ref No: …").
 */
export function parsePaytmUpiRows(rows: string[][]): PhonePeCredit[] {
  const out: PhonePeCredit[] = [];
  const seen = new Set<string>();
  const add = (utr: string, name: string, amount: number) => {
    const u = utr.replace(/\D/g, '').replace(/^0+/, '');
    if (u.length < 6 || !name.trim() || !(amount > 0) || seen.has(u)) return;
    seen.add(u);
    out.push({ utr: u, name: name.replace(/\s+/g, ' ').trim(), amount });
  };
  const amountOf = (s: string) => { const m = String(s || '').replace(/\s+/g, '').match(/^([+-])?(?:Rs\.?|₹)?([\d,]+(?:\.\d+)?)$/i); return m ? (m[1] === '-' ? -1 : 1) * Number(m[2].replace(/,/g, '')) : NaN; };
  const clean = rows.map(r => r.map(c => String(c ?? '').replace(/\s+/g, ' ').trim()));
  // Table (Excel / CSV)
  const hi = clean.findIndex(r => r.some(c => /^upi ref/i.test(c)) && r.some(c => /^amount/i.test(c)));
  if (hi >= 0) {
    const h = clean[hi].map(c => c.toLowerCase());
    const ref = h.findIndex(c => /^upi ref/.test(c)), amt = h.findIndex(c => /^amount/.test(c));
    const name = h.findIndex(c => /^transaction details/.test(c));
    for (const r of clean.slice(hi + 1)) { const v = amountOf(r[amt]); if (v > 0) add(r[ref] || '', r[name] || '', v); }
    return out;
  }
  // PDF lines: a payment starts at a line with a "+ Rs.…" / "- Rs.…" amount; its "UPI Ref No:" follows within a few lines
  let cur: { name: string; amount: number } | null = null;
  for (const r of clean) {
    const money = r.map(amountOf).find(v => !Number.isNaN(v) && r.some(c => /^[+-]\s*Rs/i.test(c)));
    if (money !== undefined && /^\d{1,2} [A-Za-z]{3}/.test(r[0] || '')) { cur = { name: r[1] || '', amount: money }; continue; }
    const ref = r.join(' ').match(/UPI Ref No:?\s*(\d{6,})/i);
    if (ref && cur) { if (cur.amount > 0) add(ref[1], cur.name, cur.amount); cur = null; }
  }
  return out;
}
