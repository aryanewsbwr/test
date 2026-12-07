// Bank Milan: each credit's क्र. in its financial year, and the दिन की शीट printed by क्र. से–तक (no क्र. column printed)
import { registerHtml } from '../src/lib/bankRegisterPrint';
import { fySerials, fyOf } from '../src/lib/bankSerial';

let failed = 0;
const eq = (name: string, got: any, want: any) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) failed++;
  console.log(`${a === b ? 'ok  ' : 'FAIL'} ${name}${a === b ? '' : `: ${a} (want ${b})`}`);
};

// The numbering: bank order within the financial year, starting again on 1 April
const credits = [
  { key: 'X', credit_date: '2027-03-31', txn_no: 'S100' },
  { key: 'A', credit_date: '2026-04-01', txn_no: 'S200' },
  { key: 'B', credit_date: '2026-04-01', txn_no: 'S300' },
  { key: 'B-1', credit_date: '2026-04-01', txn_no: '', parent_key: 'B' },
  { key: 'C', credit_date: '2026-11-29', txn_no: 'T050' },
  { key: 'D', credit_date: '2027-04-01', txn_no: 'S010' },
  { key: 'E', credit_date: '2027-04-02', txn_no: 'S005' }
];
const s = fySerials(credits);
eq('2026-27: B (larger Txn No first), A, C, X (31 March is still 2026-27)', ['B', 'A', 'C', 'X'].map(k => s.get(k)), [1, 2, 3, 4]);
eq('a split part has no number of its own', s.has('B-1'), false);
eq('2027-28 starts again from 1', ['D', 'E'].map(k => s.get(k)), [1, 2]);
eq('financial year of a date', [fyOf('2026-12-07'), fyOf('2027-02-01'), fyOf('2027-04-01')], [2026, 2026, 2027]);

// The day sheet chooses by those numbers and does not print them
const c = (key: string, day: string, txn: string, sno: number, extra: any = {}) =>
  ({ key, credit_date: day, txn_no: txn, amount: 100, payer_name: `P-${key}`, status: 'ok', customer_id: 1, customer_name: `C-${key}`, sno, ...extra });
const rows: any[] = [
  c('A', '2026-11-28', 'S100', 101), c('B', '2026-11-28', 'S090', 102),
  c('C', '2026-11-29', 'S200', 103), c('D', '2026-11-29', 'S150', 104),
  { ...c('C-1', '2026-11-29', '', 0), parent_key: 'C', sno: undefined }, c('E', '2026-11-30', 'S300', 105)
];
const payers = (html: string) => Array.from(html.matchAll(/<td>(?:↳ )?(P-[A-Z0-9-]+)<\/td>/g)).map(m => m[1]);
eq('all printed in sheet order', payers(registerHtml(rows, 'day')), ['P-A', 'P-B', 'P-C', 'P-C-1', 'P-D', 'P-E']);
eq('क्र. 102-103: only B and C (C keeps its part)', payers(registerHtml(rows, 'day', 'old', { from: 102, to: 103 })), ['P-B', 'P-C', 'P-C-1']);
eq('क्र. से 104: to the end', payers(registerHtml(rows, 'day', 'old', { from: 104 })), ['P-D', 'P-E']);
eq('क्र. तक 101: only the first', payers(registerHtml(rows, 'day', 'old', { to: 101 })), ['P-A']);
eq('title shows the range', /क्र\. 102–103/.test(registerHtml(rows, 'day', 'old', { from: 102, to: 103 })), true);
eq('no क्र. column printed', /<th>क्र\.<\/th>|class="sno"/.test(registerHtml(rows, 'day')), false);

if (failed) { console.log(`day sheet range: ${failed} FAILED`); process.exit(1); }
console.log('day sheet range: all checks passed');
