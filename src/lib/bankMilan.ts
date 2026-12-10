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
  let m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = t.match(/^(\d{1,2})[\s/-]([A-Za-z]{3})[A-Za-z]*[\s/-](\d{4})/);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
};
const money = (s: string) => Number(String(s || '').replace(/,|cr\.?|₹|inr/gi, '').trim()) || 0;

// The columns of a statement with a heading row (Txn Date, Description, Cr Amount...), whatever their order
function headingColumns(row: string[]) {
  const at = (re: RegExp) => row.findIndex(c => re.test(String(c || '').trim()));
  const date = at(/^(txn|transaction|tran|value)?\.?\s*date$/i);
  const desc = at(/description|narration|particulars|remarks/i);
  const cr = at(/^(cr\.?\s*amount|credit(\s*amount)?|deposit(\s*amount)?|cr)$/i);
  const txn = at(/^(txn|transaction|tran)\.?\s*(no|id|number)\.?$/i);
  return date >= 0 && desc >= 0 && cr >= 0 ? { date, desc, cr, txn } : null;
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
      txn = cols.txn >= 0 ? r[cols.txn] || '' : ''; date = isoFromDmy(r[cols.date]); desc = r[cols.desc] || ''; cr = money(r[cols.cr]);
    } else if (r.length >= 8 && /^\d{2}\/\d{2}\/\d{4}$/.test((r[1] || '').trim())) {
      txn = r[0]; date = isoFromDmy(r[1]); desc = r[2]; cr = money(r[6]);
    } else if (r.length >= 14 && /^\d{2}-\d{2}-\d{4}$/.test((r[3] || '').trim())) {
      txn = r[1]; date = isoFromDmy(r[3]); desc = r[5]; cr = money(r[12]);
    } else continue;
    if (!date || cr <= 0) continue;
    const n = readNarration(desc.trim());
    out.push({
      key: n.utr || `${txn.trim()}_${Math.round(cr)}`,
      txn_no: txn.trim(), credit_date: date, amount: Math.round(cr * 100) / 100, narration: desc.trim(),
      payer_name: n.name, payer_bank: n.bank, payer_vpa: n.vpa, payer_mobile: n.mobile
    });
  }
  return out;
}

// PhonePe business statement: "Received from <name>" with the UTR the PNB line carries too
export function parsePhonePeStatement(text: string): PhonePeCredit[] {
  return parseCsv(text.replace(/^﻿/, ''))
    .filter(r => r.length > 7 && r[5]?.trim() === 'CREDIT')
    .map(r => ({ utr: String(r[4] || '').trim().replace(/^0+/, ''), name: String(r[2] || '').replace(/^Received from\s+/i, '').trim(), amount: money(r[7]) }))
    .filter(r => r.utr);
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
