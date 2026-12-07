import { oldMonth } from './oldSoftwareExport';
// Auto UPI receipts (रसीद अपने आप बने): "Bank Milan — Integration Spec" v2, 30-Nov-2026.
// Tick → server checks → preview (new numbers, ✅ बनेगी / ⚠ रोकी) → confirm → all inserted in ONE database
// transaction (supabase/bank_milan_v3_receipts.sql: make_upi_receipts), logged, undo the same day.
// Only one side makes UPI receipts: the setting 'upi_receipts' is 'claude' (Himanshu) until switched to 'app'.
// The customer's stored balance is never written: dues are always worked out live.

import { supabaseAdmin as db } from './supabaseAdmin';
import { fySuffix } from './financialYear';
import { monthName } from './mobile';
import { inBooks, nextInBooks, booksToMake } from './upiBookNumbers';
import { receiptDay } from './bankDouble';

// The UPI receipt books: the books allotted to "dukan" in Receipt Allotment that start at 60001 or higher
// (60001-60300, 60301-60600, 60601-60900 ...), in order. A new book allotted there is used once the one before
// is full; nothing is fixed in the code any more (it was 60001-60600 only).
const UPI_SERIES_FROM = 60001;
const UPI_SERIES_TO = 64999; // 65001 and up are the staff app's own numbers
export async function upiBooks(): Promise<[number, number][]> {
  const { data: collect } = await db.from('collect').select('Collect_id, name');
  const dukan = (collect || []).find((c: any) => String(c.name || '').trim().toLowerCase() === 'dukan');
  if (!dukan) return [];
  const { data, error } = await db.from(`receiptissue${fySuffix()}`).select('ReceiptFrom, ReceiptTo').eq('Collect_id', dukan.Collect_id);
  if (error) throw new Error(`रसीद बुक नहीं पढ़ी गईं: ${error.message}`);
  const books = (data || [])
    .map((b: any) => [Number(b.ReceiptFrom), Number(b.ReceiptTo)] as [number, number])
    .filter(([f, t]) => f >= UPI_SERIES_FROM && f <= UPI_SERIES_TO && t >= f)
    .sort((a, b) => a[0] - b[0]);
  return books;
}
const r2 = (n: number) => Math.round(n * 100) / 100;
const FY = ['april', 'may', 'june', 'july', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const fyIndex = (m: string) => { const t = String(m || '').toLowerCase().trim(); return t === 'dues' ? -1 : FY.findIndex(x => t.startsWith(x)); };
const dmySlash = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
// The receipt's day as yyyy-mm-dd: website rows say 30/11/2026, rows from the old software's backup 2026-11-30
const dayOf = (x: any, recpDate: string) => receiptDay(x, recpDate);

// ---- the switch: who makes UPI receipts
export async function receiptSetting(): Promise<{ value: 'claude' | 'app'; ready: boolean; set_by?: string; set_at?: string }> {
  const { data, error } = await db.from('bank_milan_settings').select('*').eq('key', 'upi_receipts').maybeSingle();
  if (error) return { value: 'claude', ready: false };
  return { value: data?.value === 'app' ? 'app' : 'claude', ready: true, set_by: data?.set_by, set_at: data?.set_at };
}
export async function setReceiptSetting(value: 'claude' | 'app', user: string) {
  const { error } = await db.from('bank_milan_settings').upsert({ key: 'upi_receipts', value, set_by: user, set_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw new Error(error.message);
}

export type PreviewRow = {
  key: string; customer_id: number | null; name: string; amount: number; credit_date: string;
  bill_id: number | null; month: string; year: string;
  state: 'ok' | 'held' | 'blocked'; reason: string; receipt_no?: string;
};

// ---- server checks for each ticked credit (nothing is written)
export async function checkForReceipts(keys: string[], force: string[]): Promise<PreviewRow[]> {
  const table = `receipt${fySuffix()}`;
  const { data: credits, error } = await db.from('bank_credits').select('*').in('key', keys);
  if (error) throw new Error(error.message);
  const byKey = new Map((credits || []).map((c: any) => [c.key, c]));
  const { data: parts } = await db.from('bank_credits').select('parent_key').in('parent_key', keys);
  const parents = new Set((parts || []).map((p: any) => p.parent_key));
  const ids = Array.from(new Set((credits || []).map((c: any) => Number(c.customer_id)).filter(Boolean)));

  const [cust, subs, heads, lines, recs, logged] = ids.length ? await Promise.all([
    db.from('customer').select('customer_id, name_eng, name_hindi_unicode').in('customer_id', ids).then(x => x.data || []),
    db.from('customer_detail').select('customer_id, c_date').in('customer_id', ids).then(x => x.data || []),
    db.from(`billno${fySuffix()}`).select('*').in('customer_id', ids).then(x => x.data || []),
    db.from(`bill${fySuffix()}`).select('customer_id, bill_id, total_amt').in('customer_id', ids).then(x => x.data || []),
    db.from(table).select('customer_id, mal_recp_amt, less_amt, recp_date, remarks').in('customer_id', ids).then(x => x.data || []),
    db.from('upi_receipt_log').select('bank_key').in('bank_key', keys).is('undone_at', null).then(x => x.data || [])
  ]) : [[], [], [], [], [], []];
  const custOf = new Map((cust as any[]).map(c => [Number(c.customer_id), c]));
  const today = new Date().toISOString().slice(0, 10);
  const loggedKeys = new Set((logged as any[]).map(l => l.bank_key));

  // A receipt elsewhere that already names this UTR (narration "UPI <UTR>" or made from this bank row)
  const utrOf = (k: string) => String(k).replace(/-\d+$/, '');
  const { data: utrRecs } = await db.from(table).select('customer_id, remarks')
    .or(keys.map(k => `remarks.ilike.%${utrOf(k).replace(/[,()%]/g, '')}%`).join(','));

  return keys.map(key => {
    const c: any = byKey.get(key);
    const base: PreviewRow = { key, customer_id: null, name: '', amount: 0, credit_date: '', bill_id: null, month: '', year: '', state: 'blocked', reason: '' };
    if (!c) return { ...base, reason: 'जमा नहीं मिली' };
    const cid = Number(c.customer_id) || null;
    const row: PreviewRow = { ...base, customer_id: cid, amount: r2(Number(c.amount)), credit_date: c.credit_date };
    const cu = cid ? custOf.get(cid) : null;
    row.name = cu ? String(cu.name_hindi_unicode || cu.name_eng || '').trim() : '';
    // Who can be ticked
    if (c.status === 'out') return { ...row, reason: 'डेटाबेस से बाहर' };
    if (c.status !== 'ok' || !cid) return { ...row, reason: 'ग्राहक पक्का नहीं' };
    if (c.receipt_no) return { ...row, reason: `रसीद नं. पहले से भरा है (${c.receipt_no})` };
    if (parents.has(key)) return { ...row, reason: 'यह बँटी हुई जमा है — हिस्सों की रसीद बनाएँ' };
    if (!(row.amount > 0)) return { ...row, reason: 'राशि शून्य' };
    if (!cu) return { ...row, reason: `ग्राहक #${cid} नहीं मिला` };
    if (loggedKeys.has(key)) return { ...row, reason: 'इस जमा की रसीद वेबसाइट पहले बना चुकी है' };
    const utr = utrOf(key);
    // Another part of the same split credit (one UTR, several customers) does not block this part
    const named = (utrRecs || []).find((r: any) => {
      if (!String(r.remarks || '').includes(utr)) return false;
      let x: any = {}; try { x = JSON.parse(r.remarks || '{}'); } catch { /* */ }
      const other = String(x.bank_key || '');
      return !(other && other !== key && other !== utr && other.startsWith(`${utr}-`));
    });
    if (named) return { ...row, reason: `इस UTR की रसीद पहले से है (ग्राहक #${named.customer_id})` };

    // The bill: the oldest unpaid month, else the latest (receipts paid first against the oldest bills)
    const sums = new Map<number, number>();
    for (const l of lines as any[]) if (Number(l.customer_id) === cid) sums.set(Number(l.bill_id), (sums.get(Number(l.bill_id)) || 0) + Number(l.total_amt || 0));
    const bills = (heads as any[]).filter(h => Number(h.customer_id) === cid).map(h => {
      const i = fyIndex(h.month);
      const amount = i === -1 ? Number(h.due_amt || 0) : (sums.get(Number(h.bill_id)) || 0) + Number(h.del_amt || 0) - Number(h.dis_amt || 0);
      return { bill_id: Number(h.bill_id), i, month: i === -1 ? 'Dues' : monthName(h.month), year: String(h.year || ''), amount };
    }).filter(b => b.i >= -1).sort((a, b) => a.i - b.i);
    const mine = (recs as any[]).filter(r => Number(r.customer_id) === cid);
    let paid = mine.reduce((s, r) => s + Number(r.mal_recp_amt || 0) + Number(r.less_amt || 0), 0);
    let bill = bills[bills.length - 1] || null;
    for (const b of bills) { if (paid + 0.5 < b.amount) { bill = b; break; } paid -= b.amount; }
    if (!bill) return { ...row, reason: 'इस ग्राहक का कोई बिल नहीं' };
    row.bill_id = bill.bill_id; row.month = bill.month; row.year = bill.year;

    // Held (can be forced): a receipt of the same amount within 3 days, or no paper running
    const near = mine.find(r => {
      if (Math.abs(Number(r.mal_recp_amt) - row.amount) >= 1) return false;
      let x: any = {}; try { x = JSON.parse(r.remarks || '{}'); } catch { /* */ }
      const d = dayOf(x, r.recp_date);
      return !!d && Math.abs(Date.parse(d) - Date.parse(row.credit_date)) <= 3 * 86400000;
    });
    const running = (subs as any[]).some(s => Number(s.customer_id) === cid && (!s.c_date || String(s.c_date) > today));
    let held = '';
    if (near) {
      let x: any = {}; try { x = JSON.parse(near.remarks || '{}'); } catch { /* */ }
      const d = dayOf(x, near.recp_date);
      held = `इसी राशि की रसीद ${x.manual_rep_no || ''}, ${d ? `${d.slice(8, 10)}-${d.slice(5, 7)}` : ''}${x.agent ? `, ${x.agent}` : ''}`;
    } else if (!running) held = 'ग्राहक का कोई अखबार चालू नहीं';
    if (held && !force.includes(key)) return { ...row, state: 'held', reason: held };
    return { ...row, state: 'ok', reason: held ? `फिर भी बनेगी — ${held}` : '' };
  });
}

/** The highest UPI-series number already used (receipts and the bank register) inside the books */
async function lastUpiUsed(books: [number, number][]): Promise<number> {
  const table = `receipt${fySuffix()}`;
  let top = 0;
  const take = (v: any) => { const n = Number(v); if (inBooks(n, books) && n > top) top = n; };
  const { data } = await db.from(table).select('remarks').ilike('remarks', '%6____%').order('id', { ascending: false }).limit(3000);
  for (const r of data || []) { try { const x = JSON.parse(r.remarks || '{}'); take(x.manual_rep_no); take(x.mal_rep_no); } catch { /* */ } }
  const { data: reg } = await db.from('bank_credits').select('receipt_no').gte('receipt_no', String(UPI_SERIES_FROM)).lte('receipt_no', String(UPI_SERIES_TO));
  for (const r of reg || []) take(r.receipt_no);
  return top;
}

/** The end of the highest UPI-series book held by anyone (a new book starts after it) */
async function highestUpiBookEnd(): Promise<number> {
  const { data } = await db.from(`receiptissue${fySuffix()}`).select('ReceiptFrom, ReceiptTo');
  let hi = UPI_SERIES_FROM - 1;
  for (const b of data || []) {
    const f = Number((b as any).ReceiptFrom), t = Number((b as any).ReceiptTo);
    if (f >= UPI_SERIES_FROM && f <= UPI_SERIES_TO && t > hi) hi = t;
  }
  return hi;
}

/**
 * Before UPI receipts are made: when the books allotted to dukan have fewer free numbers than needed, the next
 * book(s) of 300 are allotted to dukan in Receipt Allotment by themselves (today's date), like a book given there.
 * Returns the books (with the new ones) and the new ones, for the pop-up.
 */
export async function ensureUpiBooks(count: number): Promise<{ books: [number, number][]; made: [number, number][] }> {
  const books = await upiBooks();
  const last = await lastUpiUsed(books);
  const made = booksToMake(last, books, count, await highestUpiBookEnd());
  if (!made.length) return { books, made };
  const { data: collect } = await db.from('collect').select('Collect_id, name');
  const dukan = (collect || []).find((c: any) => String(c.name || '').trim().toLowerCase() === 'dukan');
  if (!dukan) throw new Error('"dukan" collector नहीं मिला — Collection Agent में बनाएँ');
  const table = `receiptissue${fySuffix()}`;
  const { data: mine } = await db.from(table).select('sno').eq('Collect_id', dukan.Collect_id);
  let sno = Math.max(0, ...(mine || []).map((x: any) => Number(x.sno) || 0));
  const ist = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
  for (const [f, t] of made) {
    sno++;
    const { error } = await db.from(table).insert({ sno, Collect_id: dukan.Collect_id, ReceiptFrom: String(f), ReceiptTo: String(t), IssueDate: ist, RecDate: null });
    if (error) throw new Error(`नई UPI बुक ${f}-${t} नहीं बनी: ${error.message}`);
  }
  return { books: [...books, ...made].sort((a, b) => a[0] - b[0]), made };
}

// The next numbers of the UPI books, for the preview (the real numbers are taken inside the transaction)
export async function nextUpiNumbers(count: number): Promise<string[]> {
  const books = await upiBooks();
  const last = await lastUpiUsed(books);
  // Numbers past the last book show in the preview from the book that will be made (marked "नई बुक")
  const upcoming = booksToMake(last, books, count, await highestUpiBookEnd());
  const all = [...books, ...upcoming].sort((a, b) => a[0] - b[0]);
  const isNew = (n: number) => upcoming.some(([f, t]) => n >= f && n <= t);
  let top = last;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const n = nextInBooks(top, all);
    if (n === null) { out.push('बुक भर गई'); continue; }
    out.push(isNew(n) ? `${n} (नई बुक)` : String(n));
    top = n;
  }
  return out;
}

// Makes the receipts for the rows that passed (and the forced ones) in one transaction
export async function makeReceiptBatch(rows: PreviewRow[], user: string, credits: Map<string, any>) {
  const ok = rows.filter(r => r.state === 'ok');
  if (!ok.length) return { batch: '', made: [] as any[], newBooks: [] as string[] };
  const batch = `B${Date.now().toString(36).toUpperCase()}`;
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 3600000);
  const today = `${String(ist.getUTCDate()).padStart(2, '0')}/${String(ist.getUTCMonth() + 1).padStart(2, '0')}/${ist.getUTCFullYear()}`;
  const payload = ok.map(r => ({
    key: r.key, customer_id: r.customer_id, amount: r.amount, bill_id: r.bill_id, month: oldMonth(r.month), year: r.year,
    remarks: {
      bill_no: r.bill_id, mal_recp_dt: dmySlash(r.credit_date), cash_chq: 'Cash', cheque_no: '', cheque_date: '//____',
      narr: `UPI ${String(r.key).replace(/-\d+$/, '')}`, r_amt: r.amount, agent: 'dukan',
      entered_by_name: user, entered_at: now.toISOString(), source: 'bank_milan', bank_key: r.key,
      payer: credits.get(r.key)?.payer_name || ''
    }
  }));
  // A new book of 300 is allotted to dukan by itself when the old ones are full (shown in a pop-up)
  const { books, made: newBooks } = await ensureUpiBooks(ok.length);
  if (!books.length) throw new Error('dukan को कोई UPI रसीद बुक (60001 या ऊपर) नहीं दी गई — Receipt Allotment में बुक दें');
  const { data, error } = await db.rpc('make_upi_receipts_books', { p_table: `receipt${fySuffix()}`, p_rows: payload, p_batch: batch, p_user: user, p_today: today, p_books: books });
  if (error) {
    if (/make_upi_receipts_books/.test(error.message) && /not find|does not exist|schema cache/i.test(error.message)) throw new Error('पहले supabase/upi_receipt_books.sql एक बार Supabase में चलाएँ (नई UPI बुक के लिए)');
    throw new Error(`कोई रसीद नहीं बनी: ${error.message}`);
  }
  return { batch, made: (data as any[]) || [], newBooks: newBooks.map(([f, t]) => `${f}-${t}`) };
}

export async function undoBatch(batch: string, user: string) {
  const { data, error } = await db.rpc('undo_upi_batch', { p_table: `receipt${fySuffix()}`, p_batch: batch, p_user: user });
  if (error) throw new Error(error.message);
  return Number(data) || 0;
}
