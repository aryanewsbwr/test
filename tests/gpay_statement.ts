// Google Pay PDF statement text -> money received (made-up entries in the statement's own layout)
import { parseGpayText } from '../src/lib/gpayStatement';

let failed = 0;
const eq = (name: string, got: any, want: any) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) failed++;
  console.log(`${a === b ? 'ok  ' : 'FAIL'} ${name}${a === b ? '' : `: ${a} (want ${b})`}`);
};

const text = [
  'Transaction statement', 'Sent', '₹2,500', 'Received', '₹1,295', 'Date & time', 'Transaction details', 'Amount',
  '02 Nov, 2026', '10:43 AM', 'Received from RAM KUMAR', 'UPI Transaction ID: 012345678901', 'Paid to Punjab National Bank 2358', '₹155',
  '02 Nov, 2026', '11:35 AM', 'Paid to Airtel', 'UPI Transaction ID: 999999999999', 'Paid by Punjab National Bank 2358', '₹2,500',
  '29 Nov, 2026', '07:50 PM', 'Received from Sita Devi Sharma', 'UPI Transaction ID: 123456789012', 'Paid to Punjab National Bank 2358', '₹1,140.50'
].join('\n');

const c = parseGpayText(text);
eq('two received, the paid-out one left out', c.map(x => x.name), ['RAM KUMAR', 'Sita Devi Sharma']);
eq('UTR keeps its leading zero', c[0].utr, '012345678901');
eq('amount with comma and paise', c[1].amount, 1140.5);
eq('dates', c.map(x => x.date), ['2026-11-02', '2026-11-29']);
eq('same from text joined by spaces', parseGpayText(text.replace(/\n/g, ' ')).map(x => x.utr), ['012345678901', '123456789012']);
eq('no statement: nothing', parseGpayText('hello'), []);

if (failed) { console.log(`gpay statement: ${failed} FAILED`); process.exit(1); }
console.log('gpay statement: all checks passed');
