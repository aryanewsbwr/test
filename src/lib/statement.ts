// खाता विवरण (Account Statement) of one customer for a year, as Himanshu's "Statement Sender" (7 Dec 2026):
// पिछले साल का बकाया, its receipts / छूट, then month by month every paper (name, copies x rate), the delivery
// charge, "माह का बिल" with the running बकाया, the जमा राशि and छूट of that month; कुल and शेष बकाया.
// Receipts are placed by their bill month (as his query groups them). A discount given on a bill (Dis_Amt) is
// shown too, so शेष बकाया is exactly the Due List's figure.

export type StatementRow =
  | { kind: 'head'; text: string }                                   // a month's heading
  | { kind: 'line'; text: string; bill?: number; receipt?: number; balance?: number; style?: 'bold' | 'green' | 'plain' };

export interface StatementInput {
  headers: { month: any; due_amt?: any; dis_amt?: any; del_amt?: any }[];       // billno rows
  lines: { month: any; publica_id: any; qty: any; rate: any; total_amt: any }[]; // bill rows
  deliveries: { month: any; dely: any }[];                                         // billdel rows
  receipts: { month: any; mal_recp_amt: any; less_amt: any }[];                    // receipt rows
  paperName: (publicaId: number) => string;
  startYear: number;                                                               // 2026 for 2026-27
}

const FY = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const HINDI = ['अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितम्बर', 'अक्टूबर', 'नवम्बर', 'दिसम्बर', 'जनवरी', 'फरवरी', 'मार्च'];
const code = (m: any) => String(m ?? '').trim().toLowerCase().slice(0, 3);
const num = (v: any) => Number(v) || 0;
const r2 = (n: number) => Math.round(n * 100) / 100;
const rate = (v: any) => String(r2(num(v)));

export function buildStatement(input: StatementInput): { rows: StatementRow[]; totalBill: number; totalReceipt: number; balance: number } {
  const rows: StatementRow[] = [];
  let bal = 0, totalBill = 0, totalReceipt = 0;
  const bill = (text: string, amount: number, style: 'bold' | 'plain' = 'plain', showBalance = false) => {
    if (!amount) return;
    totalBill += amount; bal += amount;
    rows.push({ kind: 'line', text, bill: r2(amount), balance: showBalance ? r2(bal) : undefined, style });
  };
  const paid = (text: string, amount: number) => {
    if (!amount) return;
    totalReceipt += amount; bal -= amount;
    rows.push({ kind: 'line', text, receipt: r2(amount), balance: r2(bal), style: 'green' });
  };

  // पिछले साल का बकाया, and what was paid / let go against it
  const opening = input.headers.filter(h => code(h.month) === 'due').reduce((s, h) => s + num(h.due_amt), 0);
  if (opening) { totalBill += opening; bal += opening; rows.push({ kind: 'line', text: 'पिछले साल का बकाया', bill: r2(opening), balance: r2(bal), style: 'bold' }); }
  const duesReceipts = input.receipts.filter(r => code(r.month) === 'due');
  paid('पिछले बकाये के विरुद्ध जमा', duesReceipts.reduce((s, r) => s + num(r.mal_recp_amt), 0));
  paid('छूट (पिछला बकाया)', duesReceipts.reduce((s, r) => s + num(r.less_amt), 0));

  FY.forEach((m, i) => {
    // Papers in name order, as on Himanshu's statement (DAINIK BHASKAR, Dainik Navajyoti, RAJASTHAN PATRIKA ...)
    const papers = input.lines.filter(l => code(l.month) === m)
      .sort((x, y) => input.paperName(Number(x.publica_id)).localeCompare(input.paperName(Number(y.publica_id)), 'en', { sensitivity: 'base' }) || num(x.rate) - num(y.rate));
    const dely = input.deliveries.filter(d => code(d.month) === m).reduce((s, d) => s + num(d.dely), 0)
      + input.headers.filter(h => code(h.month) === m).reduce((s, h) => s + num(h.del_amt), 0);
    const dis = input.headers.filter(h => code(h.month) === m).reduce((s, h) => s + num(h.dis_amt), 0);
    const recs = input.receipts.filter(r => code(r.month) === m);
    const got = recs.reduce((s, r) => s + num(r.mal_recp_amt), 0);
    const less = recs.reduce((s, r) => s + num(r.less_amt), 0);
    if (!papers.length && !dely && !dis && !got && !less) return;
    rows.push({ kind: 'head', text: `${HINDI[i]} ${i < 9 ? input.startYear : input.startYear + 1}` });
    let month = 0;
    for (const p of papers) {
      const amount = num(p.total_amt);
      month += amount;
      rows.push({ kind: 'line', text: `${input.paperName(Number(p.publica_id))} ${num(p.qty)} x Rs.${rate(p.rate)}`, bill: r2(amount), style: 'plain' });
    }
    if (dely) { month += dely; rows.push({ kind: 'line', text: 'डिलीवरी चार्ज', bill: r2(dely), style: 'plain' }); }
    if (dis) { month -= dis; rows.push({ kind: 'line', text: 'बिल पर छूट', bill: r2(-dis), style: 'plain' }); }
    if (month) { totalBill += month; bal += month; rows.push({ kind: 'line', text: 'माह का बिल', bill: r2(month), balance: r2(bal), style: 'bold' }); }
    paid('जमा राशि', got);
    paid('छूट', less);
  });

  return { rows, totalBill: r2(totalBill), totalReceipt: r2(totalReceipt), balance: r2(bal) };
}
