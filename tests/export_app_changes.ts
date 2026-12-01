// Export to the old software carries what the app has now (Himanshu, 1 Dec 2026): a bill made again in
// the app, a receipt corrected or deleted in the app. Rows nobody touched come out exactly as the old
// software had them, with its own numbers. Run: npx tsx tests/export_app_changes.ts
import { oldSoftwarePart, oldRowsOf, OldRows, OldFileCount } from '../src/lib/oldSoftwareExport';

let failed = 0;
const check = (ok: boolean, what: string, extra?: any) => {
  if (!ok) { failed++; console.error('FAIL', what, extra ?? ''); } else console.log('ok  ', what);
};
const Y = '20262027';

// The old software's rows (as in its .sql)
const oldSql: Record<string, string> = {
  [`billno${Y}`]: "INSERT INTO `billno20262027` (`Bill_id`,`Customer_id`,`Region_id`,`Due_Amt`,`Del_Amt`,`Dis_Amt`,`Month`,`year`,`Balance`) VALUES \n" +
    " (1,100,5,50,NULL,NULL,'Dues','2026',NULL),\n" +
    " (44574,100,5,NULL,NULL,NULL,'Nov','2026',-50),\n" +
    " (44575,200,5,NULL,NULL,NULL,'Nov','2026',-10);\n",
  [`bill${Y}`]: "INSERT INTO `bill20262027` (`Bill_id`,`Customer_id`,`Publica_id`,`Region_id`,`Qty`,`Rate`,`D_Charges`,`TotalAmt`,`Month`,`year`,`sno`) VALUES \n" +
    " (44574,100,4,5,28,5,0,140,'Nov','2026',1),\n" +
    " (44575,200,4,5,30,5,0,150,'Nov','2026',1);\n",
  [`receipt${Y}`]: "INSERT INTO `receipt20262027` (`Receipt_id`,`Bill_id`,`ReceiptNo`,`ManualRepNo`,`BillDate`,`BillAmt`,`MalRecpDt`,`Month`,`Year`,`DueAmt`,`MalRecpAmt`,`Balance`,`LessAmt`,`RAmt`,`ChequeNo`,`ChequeDate`,`Debit`,`Credit`,`Cash_Chq`,`Narr`,`customer_id`) VALUES \n" +
    " (26198,44574,2487,NULL,'05/11/2026',190,'05/11/2026','Nov','2026',NULL,161,29,0,161,'','__/__/____',190,161,'Cash','',100),\n" +
    " (26199,44575,2488,NULL,'06/11/2026',160,'06/11/2026','Nov','2026',NULL,160,0,0,160,'','__/__/____',160,160,'Cash','',200),\n" +
    " (26200,44575,2489,NULL,'07/11/2026',160,'07/11/2026','Nov','2026',NULL,5,0,0,5,'','__/__/____',160,5,'Cash','',200);\n"
};
const old = new Map<string, OldRows>(Object.entries(oldSql).map(([k, v]) => [k, oldRowsOf(v)]));

// The app: bill 44574 made again with 30 copies (was 28), receipt 2487 corrected to 41, receipt 2489 deleted,
// customer 200 untouched, one new receipt
const remarks = (bill_no: number, balance: number, r_amt: number) => JSON.stringify({ bill_no, balance, r_amt, mal_recp_dt: '' });
const tables: Record<string, any[]> = {
  [`billno${Y}`]: [
    { bill_id: 1, customer_id: 100, region_id: 5, due_amt: 50, month: 'Dues', year: '2026', balance: null },
    { bill_id: 44574, customer_id: 100, region_id: 5, del_amt: null, dis_amt: null, month: 'Nov', year: '2026', balance: -50 },
    { bill_id: 44575, customer_id: 200, region_id: 5, del_amt: null, dis_amt: null, month: 'Nov', year: '2026', balance: -10 }
  ],
  [`bill${Y}`]: [
    { id: 1, bill_id: 44574, customer_id: 100, publica_id: 4, region_id: 5, qty: 30, rate: 5, d_charges: 0, total_amt: 150, month: 'Nov', year: '2026', sno: 1 },
    { id: 2, bill_id: 44575, customer_id: 200, publica_id: 4, region_id: 5, qty: 30, rate: 5, d_charges: 0, total_amt: 150, month: 'Nov', year: '2026', sno: 1 }
  ],
  [`receipt${Y}`]: [
    { id: 26198, customer_id: 100, recp_no: 2487, recp_date: '2026-11-05', bill_amt: 190, mal_recp_amt: 41, less_amt: 0, month: 'Nov', year: '2026', remarks: remarks(44574, 149, 41) },
    { id: 26199, customer_id: 200, recp_no: 2488, recp_date: '2026-11-06', bill_amt: 160, mal_recp_amt: 160, less_amt: 0, month: 'Nov', year: '2026', remarks: remarks(44575, 0, 160) },
    { id: 60500, customer_id: 200, recp_no: 65001, recp_date: '2026-11-20', bill_amt: 160, mal_recp_amt: 20, less_amt: 0, month: 'Nov', year: '2026', remarks: remarks(44575, 0, 20) }
  ]
};

const run = () => {
  const count: OldFileCount = { filled: [], copied: [], empty: [], notes: [] };
  let text = '';
  for (const piece of oldSoftwarePart(tables, Y, count, () => false, old, '')) if (typeof piece === 'string') text += piece;
  const section = (name: string) => {
    const at = text.indexOf(`Dumping data for table \`test\`.\`${name}\``);
    const end = text.indexOf('ENABLE KEYS', at);
    return oldRowsOf(text.slice(at, end));
  };
  return { count, section };
};
const { count, section } = run();
const val = (t: OldRows, row: string[], n: string) => row[t.columns.indexOf(n.toLowerCase())];

// Bills
const headers = section(`billno${Y}`);
check(headers.rows.length === 3, 'billno: 3 bills, no duplicate', headers.rows.length);
const lines = section(`bill${Y}`);
const lines100 = lines.rows.filter(r => val(lines, r, 'customer_id') === '100');
check(lines100.length === 1, 'bill made again: one line for customer 100 (not old + new)', lines100);
check(val(lines, lines100[0], 'qty') === '30' && val(lines, lines100[0], 'totalamt') === '150', 'bill made again: 30 copies / ₹150 from the app');
check(val(lines, lines100[0], 'bill_id') === '44574', 'bill made again keeps Bill_id 44574');
const lines200 = lines.rows.filter(r => val(lines, r, 'customer_id') === '200');
check(lines200.length === 1 && lines200[0].join(',') === oldRowsOf(oldSql[`bill${Y}`]).rows[1].join(','), 'untouched bill line written exactly as the old software had it');

// Receipts
const rec = section(`receipt${Y}`);
const byNo = (n: string) => rec.rows.filter(r => val(rec, r, 'receiptno') === n);
check(byNo('2487').length === 1 && val(rec, byNo('2487')[0], 'malrecpamt') === '41', 'receipt 2487 corrected in app: ₹41 in export', byNo('2487'));
check(val(rec, byNo('2487')[0], 'receipt_id') === '26198', 'receipt 2487 keeps Receipt_id 26198');
check(byNo('2489').length === 0, 'receipt 2489 deleted in app: not in export');
check(byNo('2488').length === 1 && byNo('2488')[0].join(',') === oldRowsOf(oldSql[`receipt${Y}`]).rows[1].join(','), 'untouched receipt 2488 written exactly as the old software had it');
check(byNo('65001').length === 1 && val(rec, byNo('65001')[0], 'receipt_id') === '26201', 'new app receipt gets the next Receipt_id after the old highest (26201)', byNo('65001'));
check(rec.rows.length === 3, 'receipts: 3 rows', rec.rows.length);
check((count.notes || []).some(n => /receipt20262027: 1 पुरानी लाइन/.test(n)), 'deleted receipt is listed in the export notes', count.notes);
check(!(count.rules || []).some(r => !r.ok), 'VB6 rule check passes', (count.rules || []).filter(r => !r.ok));

// Nothing changed in the app: the file equals the old software's rows exactly
for (const t of [`billno${Y}`, `bill${Y}`]) {
  // (receipts changed above on purpose)
}
const sameTables: Record<string, any[]> = {
  ...tables,
  [`bill${Y}`]: [{ ...tables[`bill${Y}`][0], qty: 28, total_amt: 140 }, tables[`bill${Y}`][1]],
  [`receipt${Y}`]: [
    { ...tables[`receipt${Y}`][0], mal_recp_amt: 161, remarks: remarks(44574, 29, 161) },
    tables[`receipt${Y}`][1],
    { id: 26200, customer_id: 200, recp_no: 2489, recp_date: '2026-11-07', bill_amt: 160, mal_recp_amt: 5, less_amt: 0, month: 'Nov', year: '2026', remarks: remarks(44575, 0, 5) }
  ]
};
{
  const count2: OldFileCount = { filled: [], copied: [], empty: [], notes: [] };
  let text = '';
  for (const piece of oldSoftwarePart(sameTables, Y, count2, () => false, old, '')) if (typeof piece === 'string') text += piece;
  for (const t of Object.keys(oldSql)) {
    const at = text.indexOf(`Dumping data for table \`test\`.\`${t}\``);
    const got = oldRowsOf(text.slice(at, text.indexOf('ENABLE KEYS', at))).rows.map(r => r.join(',')).join('\n');
    const want = oldRowsOf(oldSql[t]).rows.map(r => r.join(',')).join('\n');
    check(got === want, `unchanged app data: ${t} equals the old software's rows exactly`, { got, want });
  }
}

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
