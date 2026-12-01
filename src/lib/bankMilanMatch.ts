// Bank Milan matcher: Himanshu's rules ("Bank Milan — Integration Spec", 29-Nov-2026, section Matching rules).
// A suggestion is only a suggestion; "पक्का" only by his strict rule or his own confirmation. Weak name
// likeness alone never confirms. His decisions (confirmed, changed, ✗ rejected, बाहर) always win.

import { firstCoreWord, nameFit, nameWords } from './bankMilan';
import { isClosedCustomer } from './closedCustomer';

export type MatchCustomer = { customer_id: number; name_eng: string };
export type MatchReceipt = { customer_id: number; amount: number; day: string };
export type MatchCredit = {
  key: string; credit_date: string; amount: number; payer_name?: string | null; narration?: string | null;
  payer_vpa?: string | null; payer_mobile?: string | null; phonepe_name?: string | null;
  status?: string | null; customer_id?: number | null; receipt_no?: string | null; rejected_id?: number | null; parent_key?: string | null;
};

export type MatchContext = {
  byId: Map<number, MatchCustomer>;
  byMobile: Map<string, number[]>;
  // Confirmed UPI IDs (lower case) -> customer ids: the website's links plus every confirmed credit
  confirmedVpa: Map<string, Set<number>>;
  // Every stored credit, for "this UPI ID before" and treasury history
  credits: MatchCredit[];
  receipts: MatchReceipt[];
};

export type MatchResult = {
  suggest_id: number | null;
  suggest_from: string;
  strict: boolean;           // पक्का by his strict rule
  evidence: string;          // "इसी UPI ID से पहले: 2 रसीद, 1 PhonePe"
  warnings: string[];
  alternatives: number[];
};

const dayGap = (a: string, b: string) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
const IGNORE = new Set(['mr', 'mrs', 'smt', 'shri', 'sri', 'ji', 'dr', 'ms', 'm/s']);

// Strict name rule: first two words of the sender (or PhonePe) name, ignoring Mr/Smt/Shri/Ji. The first word
// (3+ letters) equals or starts a word of the customer's name, and the second word's first 3 letters start
// another word of it.
export function strictNameFits(payer: string, customerName: string): boolean {
  const mine = nameWords(payer).filter(w => !IGNORE.has(w));
  const theirs = nameWords(customerName);
  const [w1, w2] = mine;
  if (!w1 || w1.length < 3 || !w2) return false;
  const i = theirs.findIndex(t => t === w1 || t.startsWith(w1));
  if (i < 0) return false;
  const p = w2.slice(0, 3);
  return theirs.some((t, j) => j !== i && t.startsWith(p));
}

// Builds the confirmed UPI ID map from links and confirmed credits
export function confirmedVpaMap(links: { vpa: string; customer_id: number }[], credits: MatchCredit[]) {
  const m = new Map<string, Set<number>>();
  const add = (vpa: string, id: number) => { const k = vpa.toLowerCase(); if (!m.has(k)) m.set(k, new Set()); m.get(k)!.add(id); };
  for (const l of links) if (l.vpa && Number(l.customer_id)) add(l.vpa, Number(l.customer_id));
  for (const c of credits) if (c.status === 'ok' && !c.parent_key && c.payer_vpa && Number(c.customer_id)) add(c.payer_vpa, Number(c.customer_id));
  return m;
}

export function matchCredit(c: MatchCredit, ctx: MatchContext): MatchResult {
  const res: MatchResult = { suggest_id: null, suggest_from: '', strict: false, evidence: '', warnings: [], alternatives: [] };
  const rejected = Number(c.rejected_id) || null;
  const payer = [c.phonepe_name, c.payer_name].filter(Boolean).join(' ');
  const nameEng = (id: number) => ctx.byId.get(id)?.name_eng || '';
  const fits = (id: number) => nameFit(payer, nameEng(id)).fit > 0;
  const vpa = String(c.payer_vpa || '').toLowerCase();
  const set = (id: number, from: string) => { if (!res.suggest_id && id !== rejected && ctx.byId.has(id)) { res.suggest_id = id; res.suggest_from = from; } };

  // Earlier credits from this UPI ID confirmed for a customer: how many had a receipt / a PhonePe name
  const earlier = (id: number) => {
    const list = ctx.credits.filter(x => x.key !== c.key && !x.parent_key && x.status === 'ok' && Number(x.customer_id) === id
      && vpa && String(x.payer_vpa || '').toLowerCase() === vpa && x.credit_date <= c.credit_date);
    return { receipts: list.filter(x => x.receipt_no).length, phonepe: list.filter(x => x.phonepe_name).length };
  };

  // 1. Mobile from the UPI ID
  let mobileIds: number[] = [];
  if (c.payer_mobile) {
    mobileIds = Array.from(new Set(ctx.byMobile.get(String(c.payer_mobile)) || [])).filter(id => id !== rejected);
    // A closed customer (ZVijay...) sharing the number with a running one is not a candidate
    const open = mobileIds.filter(id => !isClosedCustomer(ctx.byId.get(id)?.name_eng));
    if (open.length) mobileIds = open;
    if (mobileIds.length === 1) set(mobileIds[0], 'मोबाइल');
    else if (mobileIds.length > 1) {
      const like = mobileIds.filter(fits);
      if (like.length === 1) set(like[0], 'मोबाइल + नाम');
      else { res.alternatives = mobileIds.slice(0, 6); res.warnings.push('मोबाइल कई ग्राहकों से मिला'); }
    }
  }

  // 2. UPI ID seen before
  const vpaIds = vpa ? Array.from(ctx.confirmedVpa.get(vpa) || []).filter(id => id !== rejected) : [];
  if (vpaIds.length === 1) {
    const ev = earlier(vpaIds[0]);
    const evidence = `इसी UPI ID से पहले: ${ev.receipts} रसीद, ${ev.phonepe} PhonePe`;
    if (!res.suggest_id) { set(vpaIds[0], 'पिछली UPI ID'); res.evidence = evidence; }
    else if (res.suggest_id !== vpaIds[0]) res.warnings.push(`पहले यही UPI ID ग्राहक #${vpaIds[0]} की रसीद में — जाँचें`);
    else res.evidence = evidence;
  } else if (vpaIds.length > 1) {
    // Never filled in from a UPI ID that belongs to two customers: both are shown
    res.warnings.push(`यह UPI ID ${vpaIds.length} ग्राहकों की है: ${vpaIds.map(i => '#' + i).join(', ')}`);
    for (const id of vpaIds) if (!res.alternatives.includes(id)) res.alternatives.push(id);
  }

  // 3. Treasury / NEFT: the customer who had a receipt of the same amount (±2) within 10 days of an earlier treasury credit
  const text = `${c.payer_name || ''} ${c.narration || ''}`.toUpperCase();
  if (!res.suggest_id && text.includes('TREASURY')) {
    const ids = new Set<number>();
    for (const t of ctx.credits) {
      if (t.key === c.key || t.credit_date >= c.credit_date) continue;
      if (!`${t.payer_name || ''} ${t.narration || ''}`.toUpperCase().includes('TREASURY')) continue;
      if (Math.abs(Number(t.amount) - Number(c.amount)) > 2) continue;
      if (t.status === 'ok' && Number(t.customer_id)) ids.add(Number(t.customer_id));
      for (const r of ctx.receipts) if (Math.abs(r.amount - Number(c.amount)) <= 2 && dayGap(r.day, t.credit_date) <= 10) ids.add(r.customer_id);
    }
    ids.delete(rejected as any);
    if (ids.size === 1) set(Array.from(ids)[0], 'ट्रेज़री: पिछली बार इसी राशि');
  }

  // 4. PhonePe / GPay name against customers' English names
  if (c.phonepe_name) {
    let best: number[] = [], bestFit = 0, bestWords = 0;
    for (const id of nameCandidates(ctx.byId, c.phonepe_name)) {
      const cust: any = ctx.byId.get(id) || {};
      if (id === rejected || isClosedCustomer(cust.name_eng)) continue;
      const f = nameFit(c.phonepe_name, cust.name_eng || '');
      if (f.fit > bestFit) { best = [id]; bestFit = f.fit; bestWords = f.words; }
      else if (f.fit === bestFit && f.fit > 0) best.push(id);
    }
    if (best.length === 1 && bestFit >= 2) {
      const strong = bestFit >= 2 && bestWords >= 2 && bestFit === bestWords;
      if (!res.suggest_id) set(best[0], strong ? 'PhonePe नाम से पक्का' : 'PhonePe नाम से सुझाव — देखें');
      else if (strong && res.suggest_id !== best[0]) res.warnings.push(`PhonePe नाम ग्राहक #${best[0]} से मिलता है — जाँचें`);
    } else if (!res.suggest_id && best.length > 1 && bestFit >= 2 && !res.alternatives.length) res.alternatives = best.slice(0, 6);
  }

  // 5. A receipt of the same amount within 3 days, one customer
  if (!res.suggest_id) {
    const ids = Array.from(new Set(ctx.receipts.filter(r => Math.abs(r.amount - Number(c.amount)) < 1 && dayGap(r.day, c.credit_date) <= 3).map(r => r.customer_id)));
    if (ids.length === 1) set(ids[0], 'रसीद (राशि + तारीख)');
  }

  // 6. Himanshu's own file suggested this customer (his tool also read old-software receipt notes): a suggestion only
  if (!res.suggest_id && Number(c.customer_id) && c.status !== 'ok' && c.status !== 'out') set(Number(c.customer_id), 'हिमांशु की फ़ाइल');

  // Strict rule for "पक्का"
  const id = res.suggest_id;
  if (id) {
    if (vpaIds.length === 1 && vpaIds[0] === id) res.strict = true;
    else {
      const nameOk = strictNameFits(c.payer_name || '', nameEng(id)) || strictNameFits(c.phonepe_name || '', nameEng(id));
      const mobileOk = mobileIds.length === 1 && mobileIds[0] === id;
      const receiptsOk = earlier(id).receipts >= 2;
      res.strict = nameOk && (mobileOk || receiptsOk);
    }
    if (!res.strict) res.warnings.unshift('नाम पूरा नहीं मिलता — जाँचें');
  }
  res.alternatives = res.alternatives.filter(a => a !== res.suggest_id && a !== rejected);
  return res;
}

// Customers by their name words, made once per customer list: a payer name is compared only with the
// customers sharing its first word (or its first 4 letters), not with all 25,000 - the same result, far faster
const nameIndexes = new WeakMap<Map<number, any>, { exact: Map<string, number[]>; prefix: Map<string, number[]> }>();
function nameCandidates(byId: Map<number, any>, payer: string): number[] {
  let index = nameIndexes.get(byId);
  if (!index) {
    index = { exact: new Map(), prefix: new Map() };
    for (const [id, cust] of Array.from(byId)) {
      for (const w of new Set(nameWords(cust?.name_eng || ''))) {
        index.exact.set(w, [...(index.exact.get(w) || []), id]);
        if (w.length >= 4) index.prefix.set(w.slice(0, 4), [...(index.prefix.get(w.slice(0, 4)) || []), id]);
      }
    }
    nameIndexes.set(byId, index);
  }
  const first = firstCoreWord(payer);
  if (!first) return [];
  const ids = new Set(index.exact.get(first) || []);
  if (first.length >= 4) for (const id of index.prefix.get(first.slice(0, 4)) || []) ids.add(id);
  // In the customer list's own order, as the full scan went
  const order = new Map(Array.from(byId.keys()).map((id, i) => [id, i]));
  return Array.from(ids).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}
