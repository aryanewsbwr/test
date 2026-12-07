// खाता विवरण (Account Statement): lines, running बकाया and totals (made-up customer)
import { buildStatement } from '../src/lib/statement';

let failed = 0;
const eq = (name: string, got: any, want: any) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) failed++;
  console.log(`${a === b ? 'ok  ' : 'FAIL'} ${name}${a === b ? '' : `: ${a} (want ${b})`}`);
};
const names: Record<number, string> = { 1: 'DAINIK BHASKAR', 2: 'RAJASTHAN PATRIKA' };
const s = buildStatement({
  startYear: 2026,
  paperName: id => names[id],
  headers: [{ month: 'Dues', due_amt: 1000 }, { month: 'April', dis_amt: 5 }, { month: 'Jan', del_amt: 0 }],
  lines: [
    { month: 'April', publica_id: 1, qty: 30, rate: 5, total_amt: 150 },
    { month: 'April', publica_id: 2, qty: 30, rate: 4.5, total_amt: 135 },
    { month: 'Jan', publica_id: 1, qty: 31, rate: 5, total_amt: 155 }
  ],
  deliveries: [{ month: 'April', dely: 20 }],
  receipts: [
    { month: 'Dues', mal_recp_amt: 600, less_amt: 400 },
    { month: 'April', mal_recp_amt: 300, less_amt: 0 }
  ]
});
const text = (r: any) => (r.kind === 'head' ? `[${r.text}]` : `${r.text}|${r.bill ?? ''}|${r.receipt ?? ''}|${r.balance ?? ''}`);
eq('rows in order with running बकाया', s.rows.map(text), [
  'पिछले साल का बकाया|1000||1000',
  'पिछले बकाये के विरुद्ध जमा||600|400',
  'छूट (पिछला बकाया)||400|0',
  '[अप्रैल 2026]',
  'DAINIK BHASKAR 30 x Rs.5|150||',
  'RAJASTHAN PATRIKA 30 x Rs.4.5|135||',
  'डिलीवरी चार्ज|20||',
  'बिल पर छूट|-5||',
  'माह का बिल|300||300',
  'जमा राशि||300|0',
  '[जनवरी 2027]',
  'DAINIK BHASKAR 31 x Rs.5|155||',
  'माह का बिल|155||155'
]);
eq('totals: billed, paid, शेष बकाया', [s.totalBill, s.totalReceipt, s.balance], [1455, 1300, 155]);
eq('January is next year', s.rows.some(r => r.kind === 'head' && r.text === 'जनवरी 2027'), true);
eq('a customer with nothing: no rows', buildStatement({ startYear: 2026, paperName: () => '', headers: [], lines: [], deliveries: [], receipts: [] }).rows, []);
if (failed) { console.log(`statement: ${failed} FAILED`); process.exit(1); }
console.log('statement: all checks passed');
