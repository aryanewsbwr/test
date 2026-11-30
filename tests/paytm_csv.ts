// Paytm report reader: columns found by heading, failed payments left out. Run: npx tsx tests/paytm_csv.ts
import { parsePaytmStatement } from '../src/lib/bankMilan';
let failed = 0;
const eq = (got: any, want: any, what: string) => { if (JSON.stringify(got) === JSON.stringify(want)) console.log('ok  ', what); else { failed++; console.error('FAIL', what, JSON.stringify(got), 'want', JSON.stringify(want)); } };
const a = parsePaytmStatement([
  'Transaction Date,Order ID,Customer Name,Customer VPA,Amount,Status,Settlement Date,Settlement UTR',
  "'29/11/2026 10:12:01,ORD1,Girish Vijayvargiya,9414000001@paytm,295.00,SUCCESS,30/11/2026,AXNPM1",
  "29/11/2026 11:20:00,ORD2,Ramesh K,ramesh@ybl,360.00,SUCCESS,30/11/2026,AXNPM1",
  "29/11/2026 12:00:00,ORD3,Fail Man,x@ybl,100.00,FAILED,,"
].join('\n'));
eq(a.payments.length, 2, 'failed payment left out');
eq([a.payments[0].date, a.payments[0].amount, a.payments[0].name, a.payments[0].mobile, a.payments[0].settle, a.payments[0].settle_date], ['2026-11-29', 295, 'Girish Vijayvargiya', '9414000001', 'AXNPM1', '2026-11-30'], 'first payment read');
const b = parsePaytmStatement(['Date,Payer Name,UPI ID,Txn Amount (₹),Mobile No', '"Nov 29, 2026",Sita,sita@okaxis,"1,050.00",9876543210'].join('\n'));
eq([b.payments[0].date, b.payments[0].amount, b.payments[0].vpa, b.payments[0].mobile], ['2026-11-29', 1050, 'sita@okaxis', '9876543210'], 'other layout, "Nov 29, 2026", 1,050');
const c = parsePaytmStatement('Name,Phone\nX,1');
eq(!!c.problem, true, 'no amount/date columns: a clear message');
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('paytm csv: all checks passed');
