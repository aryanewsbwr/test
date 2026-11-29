// A back-dated bill: later months' Balance worked out again with the shared ledger (customer 24129, Nov 2026).
// Run: npx tsx tests/later_balance.ts
import { customerLedger, FY_MONTH_ORDER } from '../src/lib/billingEngine';
import { ledgerPreviousDue } from '../src/lib/billLedger';

const headers = [
  { bill_id: 5723, customer_id: 24129, due_amt: 179, month: 'Dues' },
  { bill_id: 10641, customer_id: 24129, del_amt: 5, month: 'April', balance: 0 },
  { bill_id: 16082, customer_id: 24129, del_amt: 5, month: 'May', balance: 60 },
  { bill_id: 20215, customer_id: 24129, del_amt: 5, month: 'June', balance: -5 },
  { bill_id: 24859, customer_id: 24129, del_amt: 5, month: 'July', balance: -12 },
  { bill_id: 30863, customer_id: 24129, del_amt: 5, month: 'Aug', balance: -12 },
  { bill_id: 47205, customer_id: 24129, del_amt: 30, month: 'Nov', balance: 108 },
  { bill_id: 47206, customer_id: 24129, del_amt: 30, month: 'Sept', balance: 108 },
  { bill_id: 47207, customer_id: 24129, del_amt: 30, month: 'Oct', balance: -12 }
];
const line = (bill_id: number, total_amt: number) => ({ bill_id, customer_id: 24129, total_amt });
const bills = [line(10641, 180), line(16082, 60), line(20215, 42), line(24859, 24), line(24859, 186), line(30863, 36),
  line(47205, 84), line(47206, 90), line(47207, 93)];
const rec = (id: number, month: string, mal_recp_amt: number) => ({ id, customer_id: 24129, month, mal_recp_amt, less_amt: 0 });
const receipts = [rec(3049, 'Dues', 179), rec(8519, 'April', 245), rec(17373, 'June', 40), rec(21064, 'July', 215), rec(26198, 'August', 41)];

let failed = 0;
const L = customerLedger(24129, headers, bills, true, receipts, FY_MONTH_ORDER['sept']);
for (const [m, want] of [['sept', -12], ['oct', -132], ['nov', -255]] as [string, number][]) {
  const prev = ledgerPreviousDue(L.duesTotal, L.ledgerBills, L.ledgerReceipts, FY_MONTH_ORDER[m]);
  const bal = prev !== 0 ? -prev : 0;
  if (bal === want) console.log('ok  ', m, 'Balance', bal); else { failed++; console.error('FAIL', m, 'Balance', bal, 'want', want); }
}
// An earlier month is never changed by it
const aug = -ledgerPreviousDue(L.duesTotal, L.ledgerBills, L.ledgerReceipts, FY_MONTH_ORDER['aug']);
if (aug === -12) console.log('ok   aug stays -12'); else { failed++; console.error('FAIL aug', aug); }
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('later balance: all checks passed');
