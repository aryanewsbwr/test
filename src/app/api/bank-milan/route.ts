import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { currentUser, refuseWithout } from '@/lib/auth';
import { fySuffix } from '@/lib/financialYear';
import { matchCredit, confirmedVpaMap } from '@/lib/bankMilanMatch';
import { buildDouble, receiptDay, SINCE } from '@/lib/bankDouble';
import { buildCheck } from '@/lib/bankCheck';
import { balancesFor, latestBill, collectorName, todayIndia } from '@/lib/mobile';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const db = supabaseAdmin;
const tenDigits = (text: any) => Array.from(String(text ?? '').matchAll(/(?<!\d)(?:\+?91[\s-]?|0)?([6-9]\d{9})(?!\d)/g), m => m[1]);

async function allRows(table: string, columns: string, order: string) {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select(columns).order(order, { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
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
  if (receiptCache && Date.now() - receiptCache.at < 5 * 60 * 1000) return receiptCache.rows;
  const rows = await readRecentReceipts();
  receiptCache = { at: Date.now(), rows };
  return rows;
}
async function readRecentReceipts() {
  const { data, error } = await db.from(`receipt${fySuffix()}`).select('customer_id, recp_no, mal_recp_amt, recp_date, remarks')
    .order('id', { ascending: false }).range(0, 7999);
  if (error) return [];
  return (data || []).map((r: any) => {
    let extra: any = {};
    try { extra = JSON.parse(r.remarks || '{}') || {}; } catch { /* plain text */ }
    const dmy = String(extra.mal_recp_dt || r.recp_date || '');
    const m = dmy.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    return { customer_id: Number(r.customer_id), amount: Number(r.mal_recp_amt) || 0, day: m ? `${m[3]}-${m[2]}-${m[1]}` : '', receipt_no: String(extra.manual_rep_no || extra.mal_rep_no || '') };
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
    allRows('bank_credits', 'key, credit_date, amount, payer_name, parent_key, status, customer_id, receipt_no, hawker', 'key'),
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
  const refused = await refuseWithout(req, 'can_reports');
  if (refused) return refused;
  try {
    const p = req.nextUrl.searchParams;
    if (p.get('report') === 'double') return NextResponse.json(await doubleReport());
    if (p.get('report') === 'check') return NextResponse.json(await checkReport());
    if (p.get('report') === 'receipts') return NextResponse.json(await receiptsSince());
    const from = p.get('from') || '2000-01-01', to = p.get('to') || '2999-12-31', show = p.get('show') || 'pending';
    let q = db.from('bank_credits').select('*').gte('credit_date', from).lte('credit_date', to).order('credit_date', { ascending: false }).order('key');
    if (show === 'pending') q = q.eq('status', '');
    else if (show === 'ok' || show === 'out') q = q.eq('status', show);
    else if (show === 'norec') q = q.eq('status', 'ok').is('receipt_no', null);
    const { data: credits, error } = await q.limit(3000);
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') return NextResponse.json({ error: 'पहले supabase/bank_milan.sql एक बार चलाएँ', missing: true }, { status: 400 });
      throw new Error(error.message);
    }

    // Himanshu's matching rules (lib/bankMilanMatch): mobile, UPI ID seen before, treasury, PhonePe name,
    // same-amount receipt; "पक्का" only by his strict rule. Decided credits (ok / out) are not re-matched.
    const [{ byId, byMobile }, links, history, receipts] = await Promise.all([
      customers(), allRows('upi_id_links', 'vpa, customer_id', 'vpa'),
      allRows('bank_credits', 'key, credit_date, amount, payer_name, narration, payer_vpa, phonepe_name, status, customer_id, receipt_no, parent_key', 'key'),
      recentReceipts()
    ]);
    const ctx = { byId, byMobile, confirmedVpa: confirmedVpaMap(links as any[], history as any[]), credits: history as any[], receipts };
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
        region_id: who ? byId.get(who)?.region_id ?? null : null
      };
    });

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
      return NextResponse.json({ ok: true, in_file: credits.length, added: fresh.length, amount: fresh.reduce((s, c) => s + Number(c.amount), 0) });
    }

    if (body.action === 'phonepe') {
      // PhonePe's full payer name for credits already here (matched by UTR)
      const rows: { utr: string; name: string }[] = Array.isArray(body.rows) ? body.rows : [];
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
      return NextResponse.json({ ok: true, rows: rows.length, updated });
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

    // Switched off on 24 Nov 2026: Himanshu keeps making UPI receipts in the old software himself for
    // now. Turn on (true) only after he stops, or the same payment gets two receipts.
    if (body.action === 'make_receipts' && !UPI_RECEIPTS_ON) {
      return NextResponse.json({ error: 'UPI रसीद अभी वेबसाइट से नहीं बनती — हिमांशु पुराने सॉफ्टवेयर में बनाते हैं' }, { status: 403 });
    }
    if (body.action === 'make_receipts') {
      const keys: string[] = (Array.isArray(body.keys) ? body.keys : []).map(String).slice(0, 60);
      if (!keys.length) return NextResponse.json({ error: 'कोई जमा नहीं चुनी' }, { status: 400 });
      const results = [];
      for (const key of keys) results.push(await makeUpiReceipt(key, !!body.force, user));
      return NextResponse.json({ ok: true, results });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

// ---------------------------------------------------------------------------------------------
// UPI receipts (Part 2). A confirmed credit with no receipt number gets a receipt the way the
// Receipt screen saves one, as Himanshu made them in the old software: the next system receipt
// no., a paper number from the UPI receipt book 60001-60600 (issued to the office, दुकान), Cash_Chq
// 'Cash', a narration starting "UPI", Ml. date = the day the money came, and the customer's balance
// after it. The receipt goes to the old software with the next backup.
// ---------------------------------------------------------------------------------------------
const UPI_RECEIPTS_ON = false;
const UPI_BOOK_FROM = 60001;
const UPI_BOOK_TO = 60600;
const OFFICE_COLLECT_ID = 7;
const CAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const round2 = (n: number) => Math.round(n * 100) / 100;
const dmySlash = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

// The highest UPI book number used so far: in receipts (typed here, or brought from the old
// software) and in the bank register (Himanshu's numbers)
async function nextUpiNumber(table: string): Promise<number> {
  let top = UPI_BOOK_FROM - 1;
  const take = (v: any) => { const n = Number(v); if (n >= UPI_BOOK_FROM && n <= UPI_BOOK_TO && n > top) top = n; };
  for (const pattern of ['%"manual_rep_no":"60___"%', '%"manual_rep_no":60___%', '%"mal_rep_no":"60___"%', '%"mal_rep_no":60___%']) {
    const { data, error } = await db.from(table).select('remarks').ilike('remarks', pattern).limit(1000);
    if (error) throw new Error(error.message);
    for (const r of data || []) {
      try { const x = JSON.parse(r.remarks || '{}'); take(x.manual_rep_no); take(x.mal_rep_no); } catch { /* not JSON */ }
    }
  }
  const { data: register } = await db.from('bank_credits').select('receipt_no').gte('receipt_no', String(UPI_BOOK_FROM)).lte('receipt_no', String(UPI_BOOK_TO));
  for (const r of register || []) take(r.receipt_no);
  return top + 1;
}

async function makeUpiReceipt(key: string, force: boolean, user: string) {
  const { data: c, error } = await db.from('bank_credits').select('*').eq('key', key).maybeSingle();
  if (error) return { key, error: error.message };
  if (!c) return { key, error: 'जमा नहीं मिली' };
  if (c.status !== 'ok' || !c.customer_id) return { key, error: 'पहले ग्राहक पक्का करें (✓)' };
  if (c.receipt_no) return { key, error: `रसीद पहले से है (${c.receipt_no})` };
  const customerId = Number(c.customer_id);
  const amount = round2(Number(c.amount));
  const table = `receipt${fySuffix()}`;

  // One receipt per credit, even when the button is pressed twice
  const { data: made } = await db.from(table).select('recp_no, remarks').ilike('remarks', `%"bank_key":"${key}"%`).limit(1);
  if (made?.length) {
    let x: any = {}; try { x = JSON.parse(made[0].remarks || '{}'); } catch { /* */ }
    await db.from('bank_credits').update({ receipt_no: String(x.manual_rep_no || made[0].recp_no), updated_at: new Date().toISOString() }).eq('key', key);
    return { key, ok: true, repeated: true, recp_no: made[0].recp_no, receipt_no: x.manual_rep_no };
  }

  // The hawker may already have given a paper receipt for this payment: same amount within 3 days
  if (!force) {
    const { data: theirs } = await db.from(table).select('recp_no, mal_recp_amt, recp_date, remarks').eq('customer_id', customerId).order('id', { ascending: false }).limit(30);
    const near = (theirs || []).find((r: any) => {
      if (Math.abs(Number(r.mal_recp_amt) - amount) >= 1) return false;
      let x: any = {}; try { x = JSON.parse(r.remarks || '{}'); } catch { /* */ }
      const m = String(x.mal_recp_dt || r.recp_date || '').match(/^(\d{2})\/(\d{2})\/(\d{4})/);
      return !!m && Math.abs(Date.parse(`${m[3]}-${m[2]}-${m[1]}`) - Date.parse(c.credit_date)) <= 3 * 86400000;
    });
    if (near) {
      let x: any = {}; try { x = JSON.parse(near.remarks || '{}'); } catch { /* */ }
      return { key, maybe: true, error: `शायद पहले से रसीद है: ₹${near.mal_recp_amt} (रसीद ${x.manual_rep_no || near.recp_no})` };
    }
  }

  const upiNo = await nextUpiNumber(table);
  if (upiNo > UPI_BOOK_TO) return { key, error: `UPI रसीद बुक (${UPI_BOOK_FROM}-${UPI_BOOK_TO}) भर गई — नई बुक चाहिए` };

  const today = todayIndia();
  const [balances, bill, agent] = await Promise.all([balancesFor([customerId]), latestBill(customerId), collectorName(OFFICE_COLLECT_ID)]);
  const before = balances.get(customerId) || 0;
  const after = round2(before - amount);
  const remarks = {
    bill_no: bill?.bill_id ?? null,
    manual_rep_no: String(upiNo),
    mal_recp_dt: dmySlash(c.credit_date),
    balance: after,
    cash_chq: 'Cash',
    cheque_no: null,
    cheque_date: null,
    narr: `UPI ${key}`,
    agent,
    entered_by_name: user,
    entered_at: new Date().toISOString(),
    source: 'bank_milan',
    bank_key: key
  };

  let saved: any = null;
  for (let attempt = 0; attempt < 3 && !saved; attempt++) {
    const { data: topRow, error: topError } = await db.from(table).select('recp_no').order('recp_no', { ascending: false }).limit(1);
    if (topError) return { key, error: topError.message };
    const recpNo = (Number(topRow?.[0]?.recp_no) || 0) + 1;
    const { data, error: insError } = await db.from(table).insert([{
      recp_no: recpNo,
      recp_date: today.ddmmyyyy,
      customer_id: customerId,
      bill_amt: bill ? bill.amount : before,
      less_amt: 0,
      mal_recp_amt: amount,
      month: bill?.month || CAL_MONTHS[today.monthIndex],
      year: bill?.year || String(today.year),
      remarks: JSON.stringify(remarks)
    }]).select('id, recp_no');
    if (!insError) saved = data?.[0];
    else if (!/duplicate|unique/i.test(insError.message)) return { key, error: `रसीद सेव नहीं हुई: ${insError.message}` };
  }
  if (!saved) return { key, error: 'रसीद सेव नहीं हुई, फिर कोशिश करें' };

  // The customer's balance, as the Receipt screen keeps it, and the register gets the receipt number
  await db.from('customer').update({ due_amount: after, cbal: -after }).eq('customer_id', customerId);
  await db.from('bank_credits').update({ receipt_no: String(upiNo), hawker: c.hawker || 'duka', updated_at: new Date().toISOString(), updated_by: user }).eq('key', key);
  return { key, ok: true, recp_no: saved.recp_no, receipt_no: String(upiNo), balance: after };
}
