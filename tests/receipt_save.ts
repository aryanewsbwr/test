// The server's check before a Receipt screen receipt is saved (src/lib/receiptSave.ts).
// Case from Himanshu, 2 Dec 2026: #1122 receipt 38142 (Rs 140) was saved with Month 'Dec' and no Bill_id.
import { manualNoOf, receiptProblem } from '../src/lib/receiptSave';

let failed = 0;
const check = (name: string, got: string | null, wantOk: boolean, mustSay = '') => {
  const ok = wantOk ? got === null : got !== null && got.includes(mustSay);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${got ? ` -> ${got}` : ''}`);
};

const cust = { customer_id: 1122, name_eng: 'Rajendra kumar ji Goyal' };
const nov = { bill_id: 42701, customer_id: 1122, month: 'Nov' };
const good = { customer_id: 1122, bill_no: 42701, month: 'Nov', mal_recp_amt: 140, less_amt: 0, manual_rep_no: '38142' };

check('a normal receipt is saved', receiptProblem(good, cust, nov, []), true);
check('the 38142 case: Dec, no Bill_id', receiptProblem({ ...good, month: 'Dec', bill_no: null }, cust, null, []), false, 'Bill No खाली');
check('a month with no bill (Dec on the Nov bill)', receiptProblem({ ...good, month: 'Dec' }, cust, nov, []), false, 'महीना Dec');
check('long month name of the same bill is fine', receiptProblem({ ...good, month: 'November' }, cust, nov, []), true);
check('customer not found', receiptProblem(good, null, nov, []), false, 'नहीं मिला');
check('bill of another customer (an old answer on screen)', receiptProblem(good, cust, { ...nov, customer_id: 885 }, []), false, '#885');
check('bill number not found', receiptProblem(good, cust, null, []), false, 'बिल 42701 नहीं मिला');
check('amount 0', receiptProblem({ ...good, mal_recp_amt: 0 }, cust, nov, []), false, 'राशि');
check('negative amount', receiptProblem({ ...good, mal_recp_amt: -140 }, cust, nov, []), false, 'राशि');
check('only Less (discount) is fine', receiptProblem({ ...good, mal_recp_amt: 0, less_amt: 5 }, cust, nov, []), true);
check('Mal. Recp already on another customer', receiptProblem(good, cust, nov, [{ customer_id: 1391, name: 'X' }]), false, '#1391 X');
check('... unless "one slip, two customers" is ticked', receiptProblem(good, cust, nov, [{ customer_id: 1391 }], true), true);
check('no Mal. Recp number: nothing to compare', receiptProblem({ ...good, manual_rep_no: '' }, cust, nov, [{ customer_id: 1391 }]), true);
check('Dues bill takes a Dues receipt', receiptProblem({ ...good, month: 'Dues', bill_no: 3650 }, cust, { bill_id: 3650, customer_id: 1122, month: 'Dues' }, []), true);

const eq = (name: string, a: any, b: any) => { const ok = a === b; if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${a}`); };
eq('number from website remarks', manualNoOf('{"bill_no":42701,"manual_rep_no":"38142"}'), '38142');
eq('number from Bank Milan remarks (spaces)', manualNoOf('{"manual_rep_no": "60451", "bank_key": "1517"}'), '60451');
eq('old mal_rep_no key', manualNoOf('{"mal_rep_no":"15768"}'), '15768');
eq('a longer number is not the same', manualNoOf('{"manual_rep_no":"381421"}') === '38142', false);
eq('plain text remarks', manualNoOf('cash'), '');

if (failed) { console.log(`receipt save: ${failed} FAILED`); process.exit(1); }
console.log('receipt save: all checks passed');

// The next Mal. Recp number of a book (36901-37200), as the screen fills it in
import { bookPrefixes, nextInBook } from '../src/lib/receiptSave';
const nb = (used: string[]) => JSON.stringify(nextInBook(36901, 37200, used));
const eq2 = (name: string, a: any, b: any) => { const ok = a === b; if (!ok) { console.log(`FAIL ${name}: ${a}`); process.exit(1); } console.log(`ok   ${name}: ${a}`); };
eq2('new book starts at its first number', nb([]), '{"next":36901,"used":0,"last":null}');
eq2('next after the highest used', nb(['36901', '36903', '36902', '38142', '']), '{"next":36904,"used":3,"last":36903}');
eq2('numbers of other books ignored', nb(['36900', '37201', '1205855']), '{"next":36901,"used":0,"last":null}');
eq2('book used up', nb(['37200']), '{"next":null,"used":1,"last":37200}');
eq2('prefixes cover the book', bookPrefixes(36901, 37200).join(','), Array.from({ length: 31 }, (_, i) => String(3690 + i)).join(','));
