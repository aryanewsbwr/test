// Bank Milan दिन की शीट: क्र. (serial no.) on each credit in printed order, and the क्र. से–तक range
import { registerHtml } from '../src/lib/bankRegisterPrint';

let failed = 0;
const eq = (name: string, got: any, want: any) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) failed++;
  console.log(`${a === b ? 'ok  ' : 'FAIL'} ${name}${a === b ? '' : `: ${a} (want ${b})`}`);
};
const c = (key: string, day: string, txn: string, amount: number, extra: any = {}) =>
  ({ key, credit_date: day, txn_no: txn, amount, payer_name: `P-${key}`, status: 'ok', customer_id: 1, customer_name: `C-${key}`, ...extra });
const rows: any[] = [
  c('A', '2026-11-28', 'S100', 140), c('B', '2026-11-28', 'S090', 155),
  c('C', '2026-11-29', 'S200', 310), c('D', '2026-11-29', 'S150', 100),
  c('C-1', '2026-11-29', '', 150, { parent_key: 'C' }), c('E', '2026-11-30', 'S300', 50)
];
// The serial numbers and payers of the printed rows, in order
const printed = (html: string) => Array.from(html.matchAll(/<td class="sno">(\d*)<\/td><td>[^<]*<\/td><td>[^<]*<\/td>\s*<td>(?:↳ )?([^<]*)<\/td>/g)).map(m => `${m[1] || '-'}:${m[2]}`);

eq('all credits numbered 1-5 in sheet order (part has no number)', printed(registerHtml(rows, 'day')), ['1:P-A', '2:P-B', '3:P-C', '-:P-C-1', '4:P-D', '5:P-E']);
eq('क्र. 2-3: only B and C (C keeps its part)', printed(registerHtml(rows, 'day', 'old', { from: 2, to: 3 })), ['2:P-B', '3:P-C', '-:P-C-1']);
eq('क्र. से 4 (no तक): to the end', printed(registerHtml(rows, 'day', 'old', { from: 4 })), ['4:P-D', '5:P-E']);
eq('क्र. तक 1: only the first', printed(registerHtml(rows, 'day', 'old', { to: 1 })), ['1:P-A']);
eq('title shows the range', /क्र\. 2–3/.test(registerHtml(rows, 'day', 'old', { from: 2, to: 3 })), true);
eq('newest first: numbering follows what is printed', printed(registerHtml(rows, 'day', 'new')).filter(x => !x.startsWith('-'))[0], '1:P-E');

if (failed) { console.log(`day sheet range: ${failed} FAILED`); process.exit(1); }
console.log('day sheet range: all checks passed');
