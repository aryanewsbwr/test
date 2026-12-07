// 4-in-1 / pre-printed bills: a bill with more than 11 paper lines goes on two boxes, totals on the last
import { preprintedBillsHtml, preprintedPageCount, boxesFor } from '../src/lib/billPreprintedExport';
import { writeFileSync } from 'fs';

let failed = 0;
const eq = (name: string, got: any, want: any) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const bill = (id: number, n: number): any => ({
  bill_no: 1000 + id, customer_id: id, priority: id, customer_name: `Customer ${id}`, region_id: 1, region_name: 'Ngate',
  month: 'Nov', year: 2026, paper_amount: n * 10, delivery_charge: 0, previous_due: 0, net_payable: n * 10,
  items: Array.from({ length: n }, (_, i) => ({ pub_name: `Paper ${String.fromCharCode(65 + i)}`, qty: 1, days: 1, rate: 10, amount: 10 }))
});
const bills = [bill(1, 3), bill(2, 15), bill(3, 11), bill(4, 2)];
eq('boxes per bill', bills.map(b => boxesFor(b, 'detail')), [1, 2, 1, 1]);
eq('pages', preprintedPageCount(bills, 'detail'), 2);
const html = preprintedBillsHtml(bills, 't', 'detail', { sheet: true });
const papers = Array.from(html.matchAll(/class="v paper"[^>]*>([^<]*)</g)).map(m => m[1]);
eq('every line printed once', papers.length, 3 + 15 + 11 + 2);
eq('second box carries on with line 12', papers.slice(14, 18), ['Paper L', 'Paper M', 'Paper N', 'Paper O']);
eq('first box says it carries on', (html.match(/>आगे →</g) || []).length, 1);
eq('both boxes marked', /Customer 2 \(1\/2\)/.test(html) && /Customer 2 \(2\/2\)/.test(html), true);
eq('grand total once for the long bill', (html.match(/amt grand[^>]*>150\.00/g) || []).length, 1);
eq('preview page 2 only', (preprintedBillsHtml(bills, 't', 'detail', { sheet: true, page: 1 }).match(/class="page/g) || []).length, 1);
if (process.argv[2]) writeFileSync(process.argv[2], html);
if (failed) { console.log(`preprinted split: ${failed} FAILED`); process.exit(1); }
console.log('preprinted split: all checks passed');
