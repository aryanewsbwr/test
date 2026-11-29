// Bank Milan matching rules (Himanshu's spec, Matching rules). Run: npx tsx tests/bank_match.ts
import { matchCredit, confirmedVpaMap, strictNameFits } from '../src/lib/bankMilanMatch';
let failed = 0;
const eq = (got: any, want: any, what: string) => { if (JSON.stringify(got) === JSON.stringify(want)) console.log('ok  ', what); else { failed++; console.error('FAIL', what, 'got', got, 'want', want); } };
const byId = new Map([[100, { customer_id: 100, name_eng: 'Sushil Ji Sahu 3II' }], [200, { customer_id: 200, name_eng: 'Bajrang Hair Dresser MG3II' }], [300, { customer_id: 300, name_eng: 'Ramesh Ji Sharma' }], [301, { customer_id: 301, name_eng: 'Suresh Ji Gupta' }]]);
const byMobile = new Map([['9460000001', [100]], ['9460000003', [300, 301]]]);
const base = { credit_date: '2026-11-28', amount: 150 };
const hist: any[] = [
  { key: 'h1', ...base, credit_date: '2026-11-01', payer_vpa: 'bajrang@axl', status: 'ok', customer_id: 200, receipt_no: '60001' },
  { key: 'h2', ...base, credit_date: '2026-11-10', payer_vpa: 'bajrang@axl', status: 'ok', customer_id: 200, receipt_no: '60002', phonepe_name: 'Bajrang Hair Dresser' }
];
const ctx = { byId, byMobile, confirmedVpa: confirmedVpaMap([], hist), credits: hist, receipts: [] };
eq(strictNameFits('SUSHIL K', 'Sushil Ji Sahu'), false, 'second word K does not start another word');
eq(strictNameFits('SUSHIL SA', 'Sushil Ji Sahu'), true, 'Sushil + Sa(hu)');
eq(strictNameFits('Mr Sushil Sahu', 'Sushil Ji Sahu'), true, 'Mr is ignored');
let r = matchCredit({ key: 'a', ...base, payer_name: 'SUSHIL SA', payer_mobile: '9460000001' }, ctx);
eq([r.suggest_id, r.suggest_from, r.strict], [100, 'मोबाइल', true], 'mobile + name fit = पक्का');
r = matchCredit({ key: 'b', ...base, payer_name: 'XYZ AB', payer_mobile: '9460000001' }, ctx);
eq([r.suggest_id, r.strict, r.warnings[0]], [100, false, 'नाम पूरा नहीं मिलता — जाँचें'], 'mobile alone is not पक्का');
r = matchCredit({ key: 'c', ...base, payer_name: 'LAKSHAY', payer_vpa: 'bajrang@axl' }, ctx);
eq([r.suggest_id, r.suggest_from, r.strict, r.evidence], [200, 'पिछली UPI ID', true, 'इसी UPI ID से पहले: 2 रसीद, 1 PhonePe'], 'confirmed UPI ID = पक्का, with evidence');
r = matchCredit({ key: 'd', ...base, payer_name: 'RAJ K', payer_mobile: '9460000003' }, ctx);
eq([r.suggest_id, r.alternatives, r.warnings.includes('मोबाइल कई ग्राहकों से मिला')], [null, [300, 301], true], 'mobile of two customers: both listed, none chosen');
r = matchCredit({ key: 'e', ...base, payer_name: 'SUSHIL SA', payer_mobile: '9460000001', rejected_id: 100 }, ctx);
eq(r.suggest_id, null, '✗ rejected customer is not suggested again');
r = matchCredit({ key: 'f', ...base, payer_name: 'X', phonepe_name: 'Ramesh Sharma' }, ctx);
eq([r.suggest_id, r.suggest_from, r.strict], [300, 'PhonePe नाम से पक्का', false], 'PhonePe name alone suggests but is not पक्का');
const two = confirmedVpaMap([{ vpa: 'fam@upi', customer_id: 100 }, { vpa: 'FAM@upi', customer_id: 300 }], []);
r = matchCredit({ key: 'g', ...base, payer_name: 'X', payer_vpa: 'fam@upi' }, { ...ctx, confirmedVpa: two });
eq([r.suggest_id, r.alternatives.sort()], [null, [100, 300]], 'UPI ID of two customers is never filled in');
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('bank match: all checks passed');
