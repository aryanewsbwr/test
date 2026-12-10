import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { currentUser, refuseWithout } from '@/lib/auth';
import { fySuffix } from '@/lib/financialYear';
import { matchCredit, confirmedVpaMap } from '@/lib/bankMilanMatch';
import { buildDouble, receiptDay, SINCE } from '@/lib/bankDouble';
import { buildCheck } from '@/lib/bankCheck';
import { refreshBalances } from '@/lib/refreshBalances';
import { checkForReceipts, makeReceiptBatch, nextUpiNumbers, receiptSetting, setReceiptSetting, undoBatch } from '@/lib/bankReceipts';
import { parseGpayText } from '@/lib/gpayStatement';
import { pdfItemsToRows, type PdfItem } from '@/lib/pdfRows';
import { fySerials, filePositions } from '@/lib/bankSerial';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const db = supabaseAdmin;

// Receipts for an earlier month: later bills' Balance worked out again, one customer at a time
async function refreshAfterReceipts(list: { customer_id: any; month: any }[]): Promise<string> {
  const byCustomer = new Map<number, any[]>();
  for (const r of list) if (Number(r.customer_id)) byCustomer.set(Number(r.customer_id), [...(byCustomer.get(Number(r.customer_id)) || []), r.month]);
  // Receipts changed: matching and checks read them fresh
  receiptCache = null;
  doubleCache = null;
  const notes: string[] = [];
  for (const [cid, months] of Array.from(byCustomer)) {
    try {
      const changes = await refreshBalances(db, fySuffix(), cid, months);
      if (changes.length) notes.push(`#${cid} ${changes.map(c => `${c.month} ${c.from}→${c.to}`).join(', ')}`);
    } catch (err: any) {
      notes.push(`#${cid}: Balance नहीं बदला (${err.message})`);
    }
  }
  return notes.join('; ');
}
const tenDigits = (text: any) => Array.from(String(text ?? '').matchAll(/(?<!\d)(?:\+?91[\s-]?|0)?([6-9]\d{9})(?!\d)/g), m => m[1]);

// Every row, the pages read 8 at a time (one after another took seconds for 25 pages)
const HISTORY_COLS = 'key, credit_date, amount, payer_name, narration, payer_vpa, phonepe_name, status, customer_id, receipt_no, parent_key, txn_no';

async function allRows(table: string, columns: string, order: string) {
  const { count, error: countError } = await db.from(table).select(order, { count: 'exact', head: true });
  if (countError) throw new Error(`${table}: ${countError.message}`);
  const page = async (from: number) => {
    const { data, error } = await db.from(table).select(columns).order(order, { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    return data || [];
  };
  const starts = Array.from({ length: Math.ceil((count || 0) / 1000) }, (_, i) => i * 1000);
  const rows: any[] = [];
  for (let i = 0; i < starts.length; i += 8) for (const part of await Promise.all(starts.slice(i, i + 8).map(page))) rows.push(...part);
  // Rows added while reading land past the counted pages
  for (let from = starts.length * 1000; ; from += 1000) {
    const part = await page(from);
    rows.push(...part);
    if (part.length < 1000) return rows;
  }
}

// Customers with every mobile number they have (phone box and Hindi address), kept for 10 minutes
let customerCache: { at: number; byId: Map<number, any>; byMobile: Map<string, number[]> } | null = null;
async function customers() {
  if (customerCache && Date.now() - customerCache.at < 10 * 60 * 1000) return customerCache;
  const rows = await allRows('customer', 'customer_id, name_eng, name_hindi_unicode, phone, hindi_add, region_id', 'customer_id');
  const byId = new Map<number, any>();
  const byMobile = new Map<string, number[]>();
  for (const c of rows) {
    const id = Number(c.customer_id);
    byId.set(id, c);
    for (const n of new Set([...tenDigits(c.phone), ...tenDigits(c.hindi_add)])) byMobile.set(n, [...(byMobile.get(n) || []), id]);
  }
  customerCache = { at: Date.now(), byId, byMobile };
  return customerCache;
}

// Recent receipts (the last 8,000), by amount: a receipt for the same amount within 3 days of a credit.
// Kept for 5 minutes, so each look at the screen does not read them again (the free plan's data limit)
let receiptCache: { at: number; rows: any[] } | null = null;
async function recentReceipts() {
  if (receiptCache && Date.now() - receiptCache.at < 60 * 1000) return receiptCache.rows;
  const rows = await readRecentReceipts();
  receiptCache = { at: Date.now(), rows };
  return rows;
}
// The newest 3000 receipts (about 3 weeks), in 3 reads of 1000 at once (one read gives at most 1000 rows: it used to
// see only those). The automatic receipt link reads its customers in full separately.
async function readRecentReceipts() {
  const pages = await Promise.all(Array.from({ length: 3 }, (_, i) =>
    db.from(`receipt${fySuffix()}`).select('customer_id, recp_no, mal_recp_amt, recp_date, remarks')
      .order('id', { ascending: false }).range(i * 1000, i * 1000 + 999)));
  if (pages.some(p => p.error)) return [];
  return parseReceipts(pages.flatMap(p => p.data || []));
}
// The database gives at most 1000 rows per read: the receipts of the given customers, every one of them
async function receiptsOf(customerIds: number[]) {
  const out: any[] = [];
  for (let i = 0; i < customerIds.length; i += 150) {
    const { data, error } = await db.from(`receipt${fySuffix()}`).select('customer_id, recp_no, mal_recp_amt, recp_date, remarks').in('customer_id', customerIds.slice(i, i + 150)).limit(1000);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
  }
  return parseReceipts(out);
}
function parseReceipts(data: any[]) {
  return data.map((r: any) => {
    let extra: any = {};
    try { extra = JSON.parse(r.remarks || '{}') || {}; } catch { /* plain text */ }
    // Both date styles: 01/12/2026 (website) and 2026-12-01 (old software's backup, some app receipts)
    const day = receiptDay(extra, r.recp_date);
    // A UPI / online receipt (Narration "UPI ...", Online, or made by Bank Milan)
    const upi = /^UPI/i.test(String(extra.narr || '').trim()) || /online/i.test(String(extra.cash_chq || '')) || extra.source === 'bank_milan';
    return { customer_id: Number(r.customer_id), amount: Number(r.mal_recp_amt) || 0, day, receipt_no: String(extra.manual_rep_no || extra.mal_rep_no || ''), upi };
  }).filter(r => r.day);
}

// Every row of a table, paged in a fixed order (several columns, so pages never overlap)
async function pagedRows(table: string, columns: string, order: string[], newestFirst = false, max = Infinity) {
  const rows: any[] = [];
  for (let from = 0; from < max; from += 1000) {
    let q: any = db.from(table).select(columns);
    for (const o of order) q = q.order(o, { ascending: !newestFirst });
    const { data, error } = await q.range(from, Math.min(from + 999, max - 1));
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

// डबल / ज़्यादा जमा (Himanshu's double.py): live balances for the year, kept 10 minutes (the data limit)
let doubleCache: { at: number; data: any } | null = null;
async function doubleReport() {
  if (doubleCache && Date.now() - doubleCache.at < 10 * 60 * 1000) return doubleCache.data;
  const fy = fySuffix();
  const [{ byId }, regions, headers, lines, receiptTotals, recentReceipts, issues, collect, bank] = await Promise.all([
    customers(),
    db.from('region').select('region_id, name').then(({ data }) => data || []),
    pagedRows(`billno${fy}`, 'customer_id, bill_id, month, due_amt, del_amt, dis_amt', ['bill_id', 'customer_id', 'month']),
    pagedRows(`bill${fy}`, 'customer_id, bill_id, total_amt', ['id']),
    pagedRows(`receipt${fy}`, 'customer_id, mal_recp_amt, less_amt', ['id']),
    // the receipts of the last weeks (20-10 onward is well inside the latest 15,000)
    pagedRows(`receipt${fy}`, 'customer_id, mal_recp_amt, less_amt, month, recp_date, remarks', ['id'], true, 15000),
    db.from(`receiptissue${fy}`).select('*').then(({ data }) => data || []),
    db.from('collect').select('*').then(({ data }) => data || []),
    allRows('bank_credits', 'customer_id, status, credit_date, amount, payer_name, receipt_no', 'key')
  ]);
  const data = buildDouble({
    customers: byId,
    regions: new Map((regions as any[]).map(r => [Number(r.region_id), String(r.name || '').trim()])),
    headers, lines, receiptTotals, recentReceipts, issues: issues as any[],
    collectors: new Map((collect as any[]).map(c => [Number(c.Collect_id ?? c.collect_id), String(c.name || '').trim()])),
    bankCredits: bank as any[]
  });
  const months = headers.map((h: any) => String(h.month)).filter((m: string) => m.toLowerCase() !== 'dues');
  const order = ['april', 'may', 'june', 'july', 'aug', 'sept', 'oct', 'nov', 'dec', 'jan', 'feb', 'march'];
  const last = months.reduce((best: string, m: string) => {
    const i = order.findIndex(x => m.toLowerCase().startsWith(x.slice(0, 3)));
    const j = order.findIndex(x => best.toLowerCase().startsWith(x.slice(0, 3)));
    return i > j ? m : best;
  }, 'April');
  const out = { ...data, last_month: last, made_at: new Date().toISOString() };
  doubleCache = { at: Date.now(), data: out };
  return out;
}

// SQL vs बैंक जाँच (Himanshu's check1119.py): confirmed credits against their customer's receipts from 20-10
async function checkReport() {
  const fy = fySuffix();
  const [{ byId }, credits, receipts, issues, collect] = await Promise.all([
    customers(),
    allRows('bank_credits', 'key, credit_date, amount, payer_name, narration, parent_key, status, customer_id, receipt_no, hawker', 'key'),
    pagedRows(`receipt${fy}`, 'customer_id, mal_recp_amt, less_amt, month, recp_date, remarks', ['id'], true, 15000),
    db.from(`receiptissue${fy}`).select('*').then(({ data }) => data || []),
    db.from('collect').select('*').then(({ data }) => data || [])
  ]);
  const data = buildCheck({
    credits: credits as any[], receipts, issues: issues as any[],
    collectors: new Map((collect as any[]).map(c => [Number(c.Collect_id ?? c.collect_id), String(c.name || '').trim()]))
  });
  const names: Record<string, string> = {};
  for (const list of Object.values(data)) for (const r of list as any[]) if (r.customer_id) names[r.customer_id] = nameOf(byId.get(Number(r.customer_id)));
  return { ...data, names };
}

// Receipts since 20-10 of every customer who has a bank credit (for the region / hawker lists)
async function receiptsSince() {
  const fy = fySuffix();
  const [credits, receipts, issues, collect] = await Promise.all([
    allRows('bank_credits', 'customer_id', 'key'),
    pagedRows(`receipt${fy}`, 'customer_id, mal_recp_amt, less_amt, month, recp_date, remarks', ['id'], true, 15000),
    db.from(`receiptissue${fy}`).select('*').then(({ data }) => data || []),
    db.from('collect').select('*').then(({ data }) => data || [])
  ]);
  const wanted = new Set((credits as any[]).map(c => Number(c.customer_id)).filter(Boolean));
  const names = new Map((collect as any[]).map(c => [Number(c.Collect_id ?? c.collect_id), String(c.name || '').trim()]));
  const books = [...(issues as any[])].sort((a, b) => Number(a.sno || 0) - Number(b.sno || 0));
  const out: Record<string, { no: string; day: string; amount: number; by: string; month: string }[]> = {};
  // Who usually collects from a customer, and in a region: the collector on most of their receipts (not the shop)
  const { byId } = await customers();
  const perCust = new Map<number, Map<string, number>>(), perRegion = new Map<number, Map<string, number>>();
  const count = (m: Map<number, Map<string, number>>, k: number, name: string) => { const c = m.get(k) || new Map<string, number>(); c.set(name, (c.get(name) || 0) + 1); m.set(k, c); };
  for (const r of receipts) {
    const cid = Number(r.customer_id);
    let x: any = {};
    try { x = JSON.parse(r.remarks || '{}') || {}; } catch { /* plain text */ }
    const no = String(x.manual_rep_no || x.mal_rep_no || '').trim();
    let collect: number | null = null;
    for (const b of books) if (Number(no) >= Number(b.ReceiptFrom) && Number(no) <= Number(b.ReceiptTo)) collect = Number(b.Collect_id);
    const who = collect ? names.get(collect) || '' : '';
    if (who && collect !== 7) { count(perCust, cid, who); const reg = Number(byId.get(cid)?.region_id); if (reg) count(perRegion, reg, who); }
    if (!wanted.has(cid)) continue;
    const day = receiptDay(x, r.recp_date);
    if (!day || day < SINCE) continue;
    const list = (out[cid] ||= []);
    const same = list.find(e => e.no === no && no);
    if (same) { same.amount += Number(r.mal_recp_amt || 0); continue; }
    list.push({ no, day, amount: Number(r.mal_recp_amt || 0), by: who || String(x.agent || ''), month: String(r.month || '') });
  }
  const top = (m: Map<string, number> | undefined) => (m ? Array.from(m).sort((a, b) => b[1] - a[1])[0]?.[0] || '' : '');
  const usual: Record<string, string> = {}, regionUsual: Record<string, string> = {};
  for (const cid of Array.from(wanted)) { const t = top(perCust.get(cid)); if (t) usual[cid] = t; }
  for (const [reg, m] of Array.from(perRegion)) regionUsual[reg] = top(m);
  return { receipts: out, usual, region_usual: regionUsual };
}

const dayGap = (a: string, b: string) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
const nameOf = (c: any) => (c ? String(c.name_hindi_unicode || c.name_eng || '').trim() : '');

// GET ?from=yyyy-mm-dd&to=yyyy-mm-dd&show=pending|all|ok|out
export async function GET(req: NextRequest) {
  // Keep-awake call (see /api/warm): answers at once, no data
  if (req.nextUrl.searchParams.get('warm') === '1') return NextResponse.json({ ok: true });
  const refused = await refuseWithout(req, 'can_reports');
  if (refused) return refused;
  try {
    const p = req.nextUrl.searchParams;
    if (p.get('report') === 'double') return NextResponse.json(await doubleReport());
    if (p.get('report') === 'check') return NextResponse.json(await checkReport());
    if (p.get('report') === 'receipts') return NextResponse.json(await receiptsSince());
    const from = p.get('from') || '2000-01-01', to = p.get('to') || '2999-12-31', show = p.get('show') || 'pending';
    // Read page by page: the database sends at most 1,000 rows at a time, and a long date range has more
    // (the oldest dates were silently cut off before)
    const credits: any[] = [];
    let error: any = null;
    for (let at = 0; at < 20000; at += 1000) {
      let q = db.from('bank_credits').select('*').gte('credit_date', from).lte('credit_date', to).order('credit_date', { ascending: false }).order('key');
      if (show === 'pending') q = q.eq('status', '');
      else if (show === 'ok' || show === 'out') q = q.eq('status', show);
      else if (show === 'norec') q = q.eq('status', 'ok').is('receipt_no', null);
      const page = await q.range(at, at + 999);
      if (page.error) { error = page.error; break; }
      credits.push(...(page.data || []));
      if (!page.data || page.data.length < 1000) break;
    }
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') return NextResponse.json({ error: 'पहले supabase/bank_milan.sql एक बार चलाएँ', missing: true }, { status: 400 });
      throw new Error(error.message);
    }

    // Himanshu's matching rules (lib/bankMilanMatch): mobile, UPI ID seen before, treasury, PhonePe name,
    // same-amount receipt; "पक्का" only by his strict rule. Decided credits (ok / out) are not re-matched.
    const [{ byId, byMobile }, links, history, receipts] = await Promise.all([
      customers(), allRows('upi_id_links', 'vpa, customer_id', 'vpa'),
      // file_pos (the place in the PNB file) once supabase/bank_file_order.sql has been run
      allRows('bank_credits', HISTORY_COLS + ', file_pos', 'key').catch(() => allRows('bank_credits', HISTORY_COLS, 'key')),
      recentReceipts()
    ]);
    const ctx = { byId, byMobile, confirmedVpa: confirmedVpaMap(links as any[], history as any[]), credits: history as any[], receipts };

    // A confirmed credit whose UPI receipt was made outside Bank Milan (staff app, Receipt screen, VB6) gets that
    // receipt's number by itself (Rahul, 7 Dec 2026: #5508 ₹145 had receipt 65011 but the box stayed empty) -
    // only when exactly one receipt fits: same customer, same amount, a UPI receipt, dated 1 day before to 5 days
    // after the credit, and its number not on another credit. Anything less clear is left to SQL जाँच.
    // क्र.: each credit's number in its financial year, from every credit (so it does not depend on the dates shown)
    const serial = fySerials(history as any[]);
    const usedNos = new Set((history as any[]).map(h => String(h.receipt_no || '').trim()).filter(Boolean));
    const hasParts = new Set((history as any[]).filter(h => h.parent_key).map(h => h.parent_key));
    const needLink = (credits as any[]).filter(c => c.status === 'ok' && c.customer_id && !c.receipt_no && !hasParts.has(c.key));
    const theirReceipts = needLink.length ? await receiptsOf(Array.from(new Set(needLink.map(c => Number(c.customer_id))))) : [];
    for (const c of needLink) {
      const fits = theirReceipts.filter((r: any) => r.upi && r.receipt_no && !usedNos.has(r.receipt_no) && r.customer_id === Number(c.customer_id)
        && Math.abs(r.amount - Number(c.amount)) < 0.5
        && (Date.parse(r.day) - Date.parse(c.credit_date)) / 86400000 >= -1 && (Date.parse(r.day) - Date.parse(c.credit_date)) / 86400000 <= 5);
      if (fits.length !== 1) continue;
      const no = fits[0].receipt_no;
      const { data: done } = await db.from('bank_credits').update({ receipt_no: no, updated_at: new Date().toISOString(), updated_by: 'auto: UPI receipt' })
        .eq('key', c.key).eq('status', 'ok').is('receipt_no', null).select('key');
      if (done?.length) { c.receipt_no = no; usedNos.add(no); }
    }
    const { data: regionRows } = await db.from('region').select('region_id, name');
    const regionNameOf = new Map((regionRows || []).map((g: any) => [Number(g.region_id), String(g.name || '').trim()]));
    const rows = (credits || []).map((c: any) => {
      const decided = c.status === 'ok' || c.status === 'out';
      const m = decided ? null : matchCredit(c, ctx);
      const sug = m?.suggest_id ?? null;
      let receiptSuggest = '';
      if (sug && !c.receipt_no) {
        const rec = receipts.find(r => r.customer_id === sug && Math.abs(r.amount - Number(c.amount)) < 1 && dayGap(r.day, c.credit_date) <= 3);
        if (rec?.receipt_no) receiptSuggest = rec.receipt_no;
      }
      const who = c.status === 'ok' ? Number(c.customer_id) : sug;
      return {
        ...c,
        sno: serial.get(c.key) ?? null,
        amount: Number(c.amount),
        customer_name: c.status === 'ok' ? nameOf(byId.get(Number(c.customer_id))) : '',
        suggest_id: sug,
        suggest_name: sug ? nameOf(byId.get(sug)) : '',
        suggest_from: m?.suggest_from || '',
        strict: !!m?.strict,
        evidence: m?.evidence || '',
        alternatives: (m?.alternatives || []).map(id => ({ id, name: nameOf(byId.get(id)) })),
        warning: (m?.warnings || []).join(' | '),
        receipt_suggest: receiptSuggest,
        region_id: who ? byId.get(who)?.region_id ?? null : null,
        region_name: who ? regionNameOf.get(Number(byId.get(who)?.region_id)) || '' : ''
      };
    });

    // Within a day in क्र. order (the PNB file's order); a split part right after its credit
    const snoOf = new Map(rows.map((r: any) => [r.key, r.sno]));
    const ownerSno = (r: any) => Number(r.parent_key ? snoOf.get(r.parent_key) : r.sno) || Infinity;
    rows.sort((a: any, b: any) => b.credit_date.localeCompare(a.credit_date) || (ownerSno(a) - ownerSno(b) || 0)
      || String(a.parent_key || a.key).localeCompare(String(b.parent_key || b.key)) || (a.parent_key ? 1 : 0) - (b.parent_key ? 1 : 0) || String(a.key).localeCompare(String(b.key)));
    const { count: pending } = await db.from('bank_credits').select('key', { count: 'exact', head: true }).eq('status', '');
    return NextResponse.json({ rows, pending: pending || 0 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

// POST { action: 'upload' | 'phonepe' | 'save' | 'import', ... }
export async function POST(req: NextRequest) {
  const refused = await refuseWithout(req, 'can_reports');
  if (refused) return refused;
  try {
    const body = await req.json();
    const user = (await currentUser(req))?.username || '';

    if (body.action === 'upload') {
      // New credits only: the same UTR, or the same Txn No and amount, is already there
      const credits: any[] = Array.isArray(body.credits) ? body.credits : [];
      if (!credits.length) return NextResponse.json({ error: 'फाइल में कोई जमा (Credit) नहीं मिली' }, { status: 400 });
      const dates = credits.map(c => c.credit_date).sort();
      const { data: have, error } = await db.from('bank_credits').select('key, txn_no, amount').gte('credit_date', dates[0]).lte('credit_date', dates[dates.length - 1]);
      if (error) throw new Error(error.message);
      const keys = new Set((have || []).map((h: any) => h.key));
      const txnAmt = new Set((have || []).map((h: any) => `${h.txn_no}|${Number(h.amount)}`));
      const fresh = credits.filter(c => !keys.has(c.key) && !txnAmt.has(`${c.txn_no}|${Number(c.amount)}`));
      for (let i = 0; i < fresh.length; i += 500) {
        const { error: insErr } = await db.from('bank_credits').upsert(fresh.slice(i, i + 500).map(c => ({ ...c, status: '' })), { onConflict: 'key', ignoreDuplicates: true });
        if (insErr) throw new Error(insErr.message);
      }
      // क्र. follows the file: every credit's place in it is written, the ones already here too (by their own key)
      const haveKey = new Map((have || []).map((h: any) => [`${h.txn_no}|${Number(h.amount)}`, h.key]));
      const positions = filePositions(credits).map(x => {
        const c = credits.find(y => y.key === x.key);
        return { key: keys.has(x.key) || !c ? x.key : haveKey.get(`${c.txn_no}|${Number(c.amount)}`) || x.key, pos: x.pos };
      });
      const { error: posErr } = await db.rpc('set_bank_file_pos', { p: positions });
      const note = posErr ? 'क्र. फाइल के क्रम में नहीं लगा: पहले supabase/bank_file_order.sql एक बार चलाएँ' : '';
      return NextResponse.json({ ok: true, in_file: credits.length, added: fresh.length, amount: fresh.reduce((s, c) => s + Number(c.amount), 0), note });
    }

    // The sender's full name (PhonePe CSV, Google Pay PDF) for credits already here, matched by UTR
    const addNames = async (rows: { utr: string; name: string }[]) => {
      let updated = 0;
      for (let i = 0; i < rows.length; i += 200) {
        const part = rows.slice(i, i + 200);
        // A UTR can start with zeros that PhonePe's file leaves off (006438297992)
        const bare = (u: string) => String(u).replace(/^0+/, '');
        const keys = part.flatMap(r => [bare(r.utr), bare(r.utr).padStart(12, '0')]);
        const { data } = await db.from('bank_credits').select('key, phonepe_name').in('key', Array.from(new Set(keys)));
        for (const c of data || []) {
          const r = part.find(x => bare(x.utr) === bare(c.key));
          if (r && r.name && r.name !== c.phonepe_name) {
            await db.from('bank_credits').update({ phonepe_name: r.name }).eq('key', c.key);
            updated++;
          }
        }
      }
      return updated;
    };

    if (body.action === 'phonepe') {
      const rows: { utr: string; name: string }[] = Array.isArray(body.rows) ? body.rows : [];
      return NextResponse.json({ ok: true, rows: rows.length, updated: await addNames(rows) });
    }

    // Any statement PDF (PNB, PhonePe, Paytm, Google Pay): its table rows, rebuilt from where the words sit, for the
    // same readers as a CSV file (the browser reads them; nothing is saved here)
    if (body.action === 'pdf_rows') {
      const raw = String(body.pdf_base64 || '');
      if (!raw || raw.length > 8_000_000) return NextResponse.json({ error: 'PDF फाइल नहीं मिली (या बहुत बड़ी है)' }, { status: 400 });
      const { getDocumentProxy } = await import('unpdf');
      let pdf: any;
      try { pdf = await getDocumentProxy(new Uint8Array(Buffer.from(raw, 'base64'))); }
      catch { return NextResponse.json({ error: 'यह PDF नहीं खुली (शायद पासवर्ड वाली है) — बिना पासवर्ड का PDF, या CSV/Excel डालें' }, { status: 400 }); }
      const pages: PdfItem[][] = [];
      for (let n = 1; n <= Math.min(pdf.numPages, 200); n++) {
        const content = await (await pdf.getPage(n)).getTextContent();
        pages.push((content.items as any[]).filter(i => typeof i.str === 'string').map(i => ({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0 })));
      }
      if (!pages.some(p => p.some(i => i.str.trim()))) return NextResponse.json({ error: 'इस PDF में लिखा हुआ text नहीं है (यह फोटो/स्कैन है) — बैंक/ऐप से CSV या Excel डाउनलोड करें' }, { status: 400 });
      return NextResponse.json({ ok: true, rows: pdfItemsToRows(pages) });
    }

    // Google Pay statement (PDF, sent as base64): read here, then its received money as above
    if (body.action === 'gpay') {
      const raw = String(body.pdf_base64 || '');
      if (!raw || raw.length > 8_000_000) return NextResponse.json({ error: 'PDF फाइल नहीं मिली (या बहुत बड़ी है)' }, { status: 400 });
      const { getDocumentProxy, extractText } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(Buffer.from(raw, 'base64')));
      const { text } = await extractText(pdf, { mergePages: true });
      const credits = parseGpayText(Array.isArray(text) ? text.join('\n') : String(text));
      if (!credits.length) return NextResponse.json({ error: 'इस फाइल में कोई "Received from" (आई हुई रकम) नहीं मिली — Google Pay का PDF स्टेटमेंट चुनें' }, { status: 400 });
      const updated = await addNames(credits.map(c => ({ utr: c.utr, name: c.name })));
      return NextResponse.json({ ok: true, credits: credits.length, total: credits.reduce((s2, c) => s2 + c.amount, 0), updated });
    }

    if (body.action === 'save') {
      const key = String(body.key || '');
      const d = body.data || {};
      const patch: any = { updated_at: new Date().toISOString(), updated_by: user };
      for (const k of ['customer_id', 'status', 'note', 'receipt_no', 'hawker', 'rejected_id']) if (k in d) patch[k] = d[k] === '' && (k === 'customer_id' || k === 'rejected_id') ? null : d[k];
      if (patch.status === 'ok' && !patch.customer_id) return NextResponse.json({ error: 'पक्का करने के लिए ग्राहक चुनें' }, { status: 400 });
      const { data: saved, error } = await db.from('bank_credits').update(patch).eq('key', key).select('*').maybeSingle();
      if (error) {
        if (/rejected_id/.test(error.message)) return NextResponse.json({ error: 'पहले supabase/bank_milan_v2.sql एक बार चलाएँ (✗ गलत के लिए)' }, { status: 400 });
        throw new Error(error.message);
      }
      if (!saved) return NextResponse.json({ error: 'यह जमा नहीं मिली' }, { status: 404 });
      // Confirmed: this UPI ID is that customer's from now on
      if (saved.status === 'ok' && saved.payer_vpa && saved.customer_id) {
        await db.from('upi_id_links').upsert({ vpa: String(saved.payer_vpa).toLowerCase(), customer_id: saved.customer_id, set_at: new Date().toISOString() }, { onConflict: 'vpa' });
      }
      return NextResponse.json({ ok: true, row: saved });
    }

    // SQL check "Fill": the one matching receipt's number and hawker, only into credits that are confirmed and
    // still have no receipt number (a number he typed is never changed)
    if (body.action === 'fill_receipts') {
      const items: any[] = Array.isArray(body.items) ? body.items : [];
      let filled = 0;
      for (const it of items) {
        const no = String(it.receipt_no || '').trim();
        if (!it.key || !/^\d+$/.test(no)) continue;
        const patch: any = { receipt_no: no, updated_at: new Date().toISOString(), updated_by: `${user} (SQL जाँच)` };
        if (it.hawker) patch.hawker = String(it.hawker);
        const { data, error } = await db.from('bank_credits').update(patch).eq('key', String(it.key)).eq('status', 'ok').is('receipt_no', null).select('key');
        if (error) throw new Error(error.message);
        filled += (data || []).length;
      }
      return NextResponse.json({ ok: true, filled });
    }

    // Paytm report: each settlement (its customers' payments added up) is matched to the bank's PAYTM credit of
    // the same total, a few days around it; the payments become that credit's parts with name, UPI ID and mobile,
    // so the matcher suggests each customer. dry = only the plan. A credit that already has parts is not touched.
    if (body.action === 'paytm_import') {
      const pays: any[] = Array.isArray(body.payments) ? body.payments : [];
      if (!pays.length) return NextResponse.json({ error: 'फाइल में कोई सफल भुगतान नहीं मिला' }, { status: 400 });
      const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);
      const groups = new Map<string, { key: string; payments: any[]; sum: number; from: string; to: string; anchor: string }>();
      for (const p of pays) {
        const k = p.settle ? `S:${p.settle}` : p.settle_date ? `D:${p.settle_date}` : `T:${p.date}`;
        const g = groups.get(k) || { key: k, payments: [] as any[], sum: 0, from: p.date, to: p.date, anchor: p.settle_date || '' };
        g.payments.push(p); g.sum = Math.round((g.sum + Number(p.amount)) * 100) / 100;
        if (p.date < g.from) g.from = p.date; if (p.date > g.to) g.to = p.date;
        if (p.settle_date) g.anchor = p.settle_date;
        groups.set(k, g);
      }
      const all = await allRows('bank_credits', 'key, txn_no, credit_date, amount, payer_name, narration, parent_key, status, customer_id', 'key');
      const paytm = all.filter((c: any) => !c.parent_key && /PAYTM/i.test(`${c.payer_name || ''} ${c.narration || ''}`));
      const hasParts = new Set(all.filter((c: any) => c.parent_key).map((c: any) => c.parent_key));
      const used = new Set<string>();
      const matched: any[] = [];
      const skipped: any[] = [];
      const unmatched: any[] = [];
      for (const g of Array.from(groups.values()).sort((a, b) => a.to.localeCompare(b.to))) {
        const start = g.anchor || g.to, end = addDays(g.anchor || g.to, 4);
        const fit = paytm.filter((c: any) => !used.has(c.key) && Math.abs(Number(c.amount) - g.sum) <= 1 && c.credit_date >= (g.anchor ? addDays(g.anchor, -1) : start) && c.credit_date <= end)
          .sort((a: any, b: any) => Math.abs(Date.parse(a.credit_date) - Date.parse(start)) - Math.abs(Date.parse(b.credit_date) - Date.parse(start)));
        const c = fit[0];
        if (!c) { unmatched.push({ from: g.from, to: g.to, settle: g.key.slice(2), sum: g.sum, count: g.payments.length }); continue; }
        used.add(c.key);
        if (hasParts.has(c.key)) { skipped.push({ key: c.key, credit_date: c.credit_date, amount: Number(c.amount), reason: 'इसमें पहले से हिस्से बने हैं' }); continue; }
        if (c.status === 'ok' || c.status === 'out') { skipped.push({ key: c.key, credit_date: c.credit_date, amount: Number(c.amount), reason: c.status === 'out' ? 'डेटाबेस से बाहर लिखा है' : 'पूरी जमा एक ग्राहक को दी है — पहले ↺ करें' }); continue; }
        matched.push({ key: c.key, credit_date: c.credit_date, amount: Number(c.amount), count: g.payments.length, payments: g.payments, txn_no: c.txn_no });
      }
      if (body.dry) return NextResponse.json({ ok: true, matched: matched.map(({ payments, ...m }) => m), skipped, unmatched, read: pays.length });
      const now = new Date().toISOString();
      const parts: any[] = [];
      for (const m of matched) m.payments.forEach((p: any, i: number) => parts.push({
        key: `${m.key}-${i + 1}`, txn_no: m.txn_no, credit_date: m.credit_date, amount: Number(p.amount),
        narration: `PAYTM ${p.ref || ''} ${p.date}`.trim(), payer_name: (p.name || 'PAYTM').slice(0, 60), payer_vpa: p.vpa || null,
        payer_mobile: p.mobile || null, phonepe_name: p.name || null, parent_key: m.key, customer_id: null, status: '',
        updated_by: `${user} (Paytm फाइल)`, created_at: now, updated_at: now
      }));
      for (let i = 0; i < parts.length; i += 500) {
        const { error } = await db.from('bank_credits').insert(parts.slice(i, i + 500));
        if (error) throw new Error(error.message);
      }
      return NextResponse.json({ ok: true, credits: matched.length, parts: parts.length, skipped, unmatched });
    }

    // One credit shared by several customers (Paytm, a family paying together): a part with its own amount and
    // customer, key "<credit>-1", "-2"... The credit keeps the rest. Parts can not be more than the credit.
    if (body.action === 'split') {
      const key = String(body.key || '');
      const amount = Math.round(Number(body.amount) * 100) / 100;
      const cid = Number(body.customer_id) || null;
      if (!(amount > 0)) return NextResponse.json({ error: 'हिस्से की राशि लिखें' }, { status: 400 });
      const { data: parent, error: pErr } = await db.from('bank_credits').select('*').eq('key', key).maybeSingle();
      if (pErr) throw new Error(pErr.message);
      if (!parent) return NextResponse.json({ error: 'यह जमा नहीं मिली' }, { status: 404 });
      if (parent.parent_key) return NextResponse.json({ error: 'हिस्से को फिर से नहीं बाँट सकते — मूल जमा पर "+ दूसरा खाता" दबाएँ' }, { status: 400 });
      const { data: parts, error: sErr } = await db.from('bank_credits').select('key, amount').eq('parent_key', key);
      if (sErr) throw new Error(sErr.message);
      const used = (parts || []).reduce((t: number, p: any) => t + Number(p.amount), 0);
      if (used + amount > Number(parent.amount) + 0.001) return NextResponse.json({ error: `हिस्से जमा (₹${parent.amount}) से ज़्यादा हो जाएँगे — बाकी ₹${Math.round((Number(parent.amount) - used) * 100) / 100}` }, { status: 400 });
      const n = Math.max(0, ...(parts || []).map((p: any) => Number(String(p.key).split('-').pop()) || 0)) + 1;
      const now = new Date().toISOString();
      const row = {
        key: `${key}-${n}`, txn_no: parent.txn_no, credit_date: parent.credit_date, amount, narration: parent.narration,
        payer_name: parent.payer_name, payer_bank: parent.payer_bank, payer_vpa: parent.payer_vpa, payer_mobile: parent.payer_mobile,
        phonepe_name: parent.phonepe_name, parent_key: key, customer_id: cid, status: cid ? 'ok' : '', updated_by: user, created_at: now, updated_at: now
      };
      const { error } = await db.from('bank_credits').insert(row);
      if (error) throw new Error(error.message);
      return NextResponse.json({ ok: true, row });
    }

    // Remove a split part (its amount goes back to the credit)
    if (body.action === 'unsplit') {
      const key = String(body.key || '');
      const { data: part } = await db.from('bank_credits').select('key, parent_key').eq('key', key).maybeSingle();
      if (!part?.parent_key) return NextResponse.json({ error: 'यह हिस्सा नहीं है' }, { status: 400 });
      const { error } = await db.from('bank_credits').delete().eq('key', key);
      if (error) throw new Error(error.message);
      return NextResponse.json({ ok: true });
    }

    // Only confirmed UPI IDs (Himanshu's UPI_ID_Pakki.csv): new ones are added, ones already known
    // stay as they are. No credit, receipt, bill or balance is touched.
    if (body.action === 'import_links') {
      const links = (Array.isArray(body.links) ? body.links : [])
        .map((l: any) => ({ vpa: String(l.vpa || '').trim().toLowerCase(), customer_id: Number(l.customer_id) }))
        .filter((l: any) => l.vpa && Number.isInteger(l.customer_id) && l.customer_id > 0)
        .map((l: any) => ({ ...l, note: 'हिमांशु की UPI ID सूची', set_at: new Date().toISOString() }));
      let added = 0;
      for (let i = 0; i < links.length; i += 500) {
        const { data, error } = await db.from('upi_id_links').upsert(links.slice(i, i + 500), { onConflict: 'vpa', ignoreDuplicates: true }).select('vpa');
        if (error) throw new Error(error.message);
        added += (data || []).length;
      }
      return NextResponse.json({ ok: true, received: links.length, added });
    }

    // Himanshu's package (Bank_Milaan_Master.csv + edits.jsonl, read by lib/bankMilanPackage on the screen).
    // New credits are added with his decision. For credits already here: empty bank fields are filled
    // (description, PhonePe name, UPI ID, mobile), and his decision replaces the stored one only when that
    // came from his own file; a decision made on the website is kept and listed. No receipt, bill or balance is touched.
    if (body.action === 'import_package') {
      const rows: any[] = Array.isArray(body.rows) ? body.rows : [];
      if (!rows.length) return NextResponse.json({ error: 'पैकेज में कोई जमा नहीं मिली' }, { status: 400 });
      const label = String(body.label || 'हिमांशु पैकेज').slice(0, 60);
      const have = new Map<string, any>();
      for (const r of await allRows('bank_credits', '*', 'key')) have.set(String(r.key), r);
      const now = new Date().toISOString();
      const fromHim = (r: any) => !r.updated_by || String(r.updated_by).startsWith('हिमांशु');
      const write: any[] = [];
      const kept: string[] = [];
      let added = 0, decided = 0, filled = 0;
      for (const p of rows) {
        const key = String(p.key || '').trim();
        if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(String(p.credit_date))) continue;
        const decision = {
          status: p.status === 'ok' || p.status === 'out' ? p.status : '',
          customer_id: Number(p.customer_id) || null,
          note: p.note || null,
          receipt_no: p.receipt_no || null,
          hawker: p.hawker || null,
          parent_key: p.parent_key || null
        };
        const old = have.get(key);
        if (!old) {
          write.push({
            key, txn_no: p.txn_no || null, credit_date: p.credit_date, amount: Number(p.amount) || 0,
            narration: p.narration || null, payer_name: p.payer_name || null, payer_vpa: p.payer_vpa || null,
            payer_mobile: p.payer_mobile || null, phonepe_name: p.phonepe_name || null,
            ...decision, updated_by: label, created_at: now, updated_at: now
          });
          added++;
          continue;
        }
        const row = { ...old };
        let changed = false;
        for (const f of ['narration', 'phonepe_name', 'payer_vpa', 'payer_mobile', 'payer_name', 'txn_no']) {
          if (!row[f] && p[f]) { row[f] = p[f]; changed = true; filled++; }
        }
        const differs = (['status', 'customer_id', 'note', 'receipt_no', 'hawker', 'parent_key'] as const)
          .some(f => String(old[f] ?? '') !== String((decision as any)[f] ?? '')) || (decision.parent_key && Number(old.amount) !== Number(p.amount));
        if (differs) {
          if (fromHim(old)) {
            Object.assign(row, decision, { updated_by: label, updated_at: now });
            // A split part's share is his decision too
            if (decision.parent_key) row.amount = Number(p.amount) || 0;
            changed = true; decided++;
          } else kept.push(key);
        }
        if (changed) write.push(row);
      }
      for (let i = 0; i < write.length; i += 500) {
        const { error } = await db.from('bank_credits').upsert(write.slice(i, i + 500), { onConflict: 'key' });
        if (error) throw new Error(error.message);
      }
      // Confirmed UPI IDs: new ones are added, ones already known stay as they are
      const links = new Map<string, number>();
      for (const p of rows) if (p.status === 'ok' && p.payer_vpa && Number(p.customer_id) && !p.parent_key) links.set(String(p.payer_vpa).toLowerCase(), Number(p.customer_id));
      const linkRows = Array.from(links, ([vpa, customer_id]) => ({ vpa, customer_id, note: label }));
      let linksAdded = 0;
      for (let i = 0; i < linkRows.length; i += 500) {
        const { data, error } = await db.from('upi_id_links').upsert(linkRows.slice(i, i + 500), { onConflict: 'vpa', ignoreDuplicates: true }).select('vpa');
        if (error) throw new Error(error.message);
        linksAdded += (data || []).length;
      }
      const notInPackage = Array.from(have.keys()).filter(k => !rows.some(p => p.key === k));
      return NextResponse.json({ ok: true, rows: rows.length, added, decided, filled, kept, links_added: linksAdded, not_in_package: notInPackage });
    }

    // Auto UPI receipts (spec v2): preview -> confirm -> one transaction. Only when the switch says 'app'.
    if (body.action === 'receipt_setting') {
      if (body.value === 'app' || body.value === 'claude') {
        const allowed = await refuseWithout(req, 'can_manage_users');
        if (allowed) return allowed;
        await setReceiptSetting(body.value, user);
      }
      return NextResponse.json(await receiptSetting());
    }
    if (body.action === 'receipt_preview' || body.action === 'make_receipts') {
      const keys: string[] = (Array.isArray(body.keys) ? body.keys : []).map(String).slice(0, 60);
      const force: string[] = (Array.isArray(body.force) ? body.force : []).map(String);
      if (!keys.length) return NextResponse.json({ error: 'कोई जमा नहीं चुनी' }, { status: 400 });
      const setting = await receiptSetting();
      if (!setting.ready) return NextResponse.json({ error: 'पहले supabase/bank_milan_v3_receipts.sql एक बार चलाएँ' }, { status: 400 });
      const rows = await checkForReceipts(keys, force);
      if (body.action === 'receipt_preview') {
        const numbers = await nextUpiNumbers(rows.filter(r => r.state === 'ok').length);
        let i = 0;
        for (const r of rows) if (r.state === 'ok') r.receipt_no = numbers[i++];
        return NextResponse.json({ ok: true, setting: setting.value, rows });
      }
      if (setting.value !== 'app') return NextResponse.json({ error: 'UPI रसीद अभी हिमांशु बनाते हैं (Claude) — वेबसाइट से तभी बनेगी जब सेटिंग "App" हो' }, { status: 403 });
      const { data: credits } = await db.from('bank_credits').select('key, payer_name').in('key', keys);
      const result = await makeReceiptBatch(rows, user, new Map((credits || []).map((c: any) => [c.key, c])));
      const balanceNote = await refreshAfterReceipts(rows.filter(r => r.state === 'ok').map(r => ({ customer_id: r.customer_id, month: r.month })));
      return NextResponse.json({ ok: true, batch: result.batch, made: result.made, held: rows.filter(r => r.state !== 'ok'), balance_note: balanceNote, new_books: result.newBooks });
    }
    if (body.action === 'undo_receipts') {
      const allowed = await refuseWithout(req, 'can_manage_users');
      if (allowed) return allowed;
      const { data: undoing } = await db.from('upi_receipt_log').select('customer_id, month').eq('batch_id', String(body.batch || '')).is('undone_at', null);
      const n = await undoBatch(String(body.batch || ''), user);
      const balanceNote = await refreshAfterReceipts(undoing || []);
      return NextResponse.json({ ok: true, undone: n, balance_note: balanceNote });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

