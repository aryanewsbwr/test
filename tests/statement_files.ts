// Statement uploads in any format (10 Dec 2026): CSV layouts by heading, tab/semicolon text, HTML "xls",
// .xlsx (zip built here), PDF rows rebuilt from word positions. Made-up data only.
import { parsePnbStatement, parsePhonePeStatement, parsePaytmStatement, parsePaytmUpiRows, rowsToCsv } from '../src/lib/bankMilan';
import { parseGpayRows } from '../src/lib/gpayStatement';
import { htmlTableRows, readXlsx, serialToDmy } from '../src/lib/xlsxRead';
import { pdfItemsToRows, type PdfItem } from '../src/lib/pdfRows';
import { textRows } from '../src/lib/statementFile';

let failed = 0;
const check = (name: string, ok: boolean, got?: unknown) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`); if (!ok) failed++; };

// ---- PNB-like layouts
{
  const csv = rowsToCsv([
    ['Statement of account'],
    ['Transaction Date', 'Value Date', 'Particulars', 'Cheque No.', 'Withdrawals', 'Deposits', 'Balance'],
    ['05/12/26', '05/12/26', 'UPI/CR/611111111111/TEST ONE/PUNB/9000000001@ybl/pay', '', '', '1,250.00', '9,999.00'],
    ['05/12/26', '05/12/26', 'ATM WDL', '', '500.00', '', '9,499.00'],
  ]);
  const c = parsePnbStatement(csv);
  check('Deposits heading, 2-digit year', c.length === 1 && c[0].amount === 1250 && c[0].credit_date === '2026-12-05' && c[0].key === '611111111111', c);
}
{
  const csv = rowsToCsv([
    ['Txn Date & Time', 'Description', 'Amount (INR)', 'Dr/Cr', 'Balance'],
    ['06-Dec-2026 10:15', 'UPI/CR/622222222222/TEST TWO/SBIN/two@okaxis/x', '300.00', 'CR', '1'],
    ['06-Dec-2026 11:00', 'UPI/DR/633333333333/SHOP/x/y/z', '90.00', 'DR', '1'],
  ]);
  const c = parsePnbStatement(csv);
  check('one Amount column + Dr/Cr column', c.length === 1 && c[0].amount === 300 && c[0].credit_date === '2026-12-06', c);
}
{
  const csv = rowsToCsv([
    ['Date', 'Narration', 'Amount'],
    ['07/12/2026', 'NEFT/ABC/TEST THREE', '1,000.00 Cr'],
    ['07/12/2026', 'NEFT/ABC/TEST THREE', '1,000.00 Dr'],
    ['07/12/2026', 'NEFT/XYZ/TEST FOUR', '1,000.00 Cr'],
  ]);
  const c = parsePnbStatement(csv);
  check('amount with Cr written after it', c.length === 2 && c.every(x => x.amount === 1000), c);
  check('no Txn No: two credits of the same amount keep different keys', c.length === 2 && c[0].key !== c[1].key, c.map(x => x.key));
}
{
  const csv = rowsToCsv([['Txn No.', 'Txn Date', 'Description', 'Branch Name', 'Cheque Number', 'Dr Amount', 'Cr Amount', 'Balance'],
    ['S1', '08/12/2026', 'UPI/CR/644444444444/TEST FIVE/PUNB/x@y/z', 'B', '', '', '155.00', '1']]);
  const c = parsePnbStatement(csv);
  check('the ONE BIZ layout still works', c.length === 1 && c[0].key === '644444444444' && c[0].txn_no === 'S1', c);
}

// ---- PhonePe other layout
{
  const csv = rowsToCsv([
    ['Date', 'Transaction Details', 'Type', 'UTR No', 'Amount'],
    ['08 Dec 2026', 'Received from TEST SIX', 'Credit', "'0655555555555", '₹200'],
    ['08 Dec 2026', 'Paid to SHOP', 'Debit', '666666666666', '₹50'],
  ]);
  const r = parsePhonePeStatement(csv);
  check('PhonePe by headings', r.length === 1 && r[0].utr === '655555555555' && r[0].name === 'TEST SIX' && r[0].amount === 200, r);
}

// ---- Google Pay table
{
  const r = parseGpayRows([
    ['Date', 'Payer name', 'UPI Transaction ID', 'Amount', 'Status'],
    ['09/12/2026', 'TEST SEVEN', '677777777777', '₹ 1,155.00', 'Success'],
    ['09/12/2026', 'TEST EIGHT', '688888888888', '₹ 20.00', 'Failed'],
  ]);
  check('GPay by headings, failed left out', r.length === 1 && r[0].utr === '677777777777' && r[0].amount === 1155 && r[0].date === '2026-12-09', r);
  const t = parseGpayRows([['02 Nov, 2026 · 10:43 AM · Received from TEST NINE · UPI Transaction ID: 699999999999 · Paid to Punjab National Bank 2358 · ₹155']]);
  check('GPay text lines (no table)', t.length === 1 && t[0].name === 'TEST NINE' && t[0].amount === 155, t);
}

// ---- Paytm through Excel-like rows
{
  const p = parsePaytmStatement(rowsToCsv([['Transaction Date', 'Customer Name', 'Amount', 'Status', 'RRN'], ['09/12/2026 10:00', 'TEST TEN', '120', 'SUCCESS', '1']]));
  check('Paytm rows', p.payments.length === 1 && p.payments[0].amount === 120, p);
}

// ---- Paytm app UPI statement: Excel table and PDF lines
{
  const x = parsePaytmUpiRows([['Paytm Statement for :', "9 SEP'26 - 8 DEC'26"], ['Money Received (Amount in Rs.)', '+500.00'],
    ['Date', 'Time', 'Transaction Details', 'Other Transaction Details (UPI ID or A/c No)', 'Your Account', 'Amount', 'UPI Ref No.', 'Order ID'],
    ['14/09/2026', '12:06:33', 'Test Sixteen', '******1111@ptyes on Paytm', 'Other UPI App - PhonePe', '+375.00', '611100022233', ''],
    ['15/09/2026', '10:00:00', 'Shop', 'x', 'Other UPI App - PhonePe', '-50.00', '611100022244', ''],
    ['16/09/2026', '10:00:00', 'Test Seventeen', 'y', 'Other UPI App - PhonePe', '+1,125.00', '611100022255', '']]);
  check('Paytm app Excel: received only, UPI Ref No = UTR', x.length === 2 && x[0].utr === '611100022233' && x[0].name === 'Test Sixteen' && x[1].amount === 1125, x);
  const p = parsePaytmUpiRows([['Date &'], ['Transaction Details', 'Notes & Tags', 'Your Account', 'Amount'], ['Time'],
    ['08 Dec', 'Test Eighteen', 'Tag:', 'Other UPI', '+ Rs.180'], ['5:17 PM'], ['UPI ID: ******1355@ptsbi on', '# Money Received', 'App -'], ['UPI Ref No: 634400011122', 'PhonePe'],
    ['07 Dec', 'Some Shop', 'Tag:', 'Other UPI', '- Rs.90'], ['UPI Ref No: 634400011133', 'PhonePe'],
    ['06 Dec', 'Test Nineteen', 'Tag:', 'Other UPI', '+ Rs.1,140'], ['2:02 PM'], ['UPI Ref No: 634400011144', 'PhonePe'], ['Page 1 of 4']]);
  check('Paytm app PDF lines', p.length === 2 && p[0].utr === '634400011122' && p[0].name === 'Test Eighteen' && p[0].amount === 180 && p[1].amount === 1140, p);
}

// ---- text with tabs / semicolons
check('tab text', JSON.stringify(textRows('a\tb\tc\n1\t2\t3')) === JSON.stringify([['a', 'b', 'c'], ['1', '2', '3']]), textRows('a\tb\tc\n1\t2\t3'));
check('semicolon text', textRows('a;b;c\n1;2;3\n4;5;6')[2][2] === '6', textRows('a;b;c\n1;2;3\n4;5;6'));

// ---- HTML "xls"
{
  const rows = htmlTableRows('<html><table><tr><th>Txn Date</th><th>Description</th><th>Cr Amount</th></tr><tr><td>10/12/2026</td><td>UPI/CR/611112222333/A &amp; B/X/y@z/r</td><td>1,000.00</td></tr></table></html>');
  const c = parsePnbStatement(rowsToCsv(rows));
  check('HTML table .xls', c.length === 1 && c[0].payer_name === 'A & B' && c[0].amount === 1000, { rows, c });
}

// ---- dates from Excel serial numbers
check('Excel serial 46361 = 05/12/2026', serialToDmy(46361) === '05/12/2026', serialToDmy(46361));

// ---- .xlsx (a real zip, deflated)
async function deflate(s: string) {
  const cs = new (globalThis as any).CompressionStream('deflate-raw');
  return new Uint8Array(await new Response(new Blob([new TextEncoder().encode(s)]).stream().pipeThrough(cs)).arrayBuffer());
}
async function zip(files: Record<string, string>): Promise<Uint8Array> {
  const parts: number[] = [], central: number[] = [];
  const le = (n: number, b: number) => Array.from({ length: b }, (_, i) => (n >>> (8 * i)) & 255);
  let count = 0;
  for (const [name, body] of Object.entries(files)) {
    const data = await deflate(body);
    const nm = Array.from(new TextEncoder().encode(name));
    const offset = parts.length;
    parts.push(...le(0x04034b50, 4), ...le(20, 2), 0, 0, ...le(8, 2), 0, 0, 0, 0, ...le(0, 4), ...le(data.length, 4), ...le(body.length, 4), ...le(nm.length, 2), 0, 0, ...nm, ...data);
    central.push(...le(0x02014b50, 4), ...le(20, 2), ...le(20, 2), 0, 0, ...le(8, 2), 0, 0, 0, 0, ...le(0, 4), ...le(data.length, 4), ...le(body.length, 4), ...le(nm.length, 2), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...le(offset, 4), ...nm);
    count++;
  }
  const cdStart = parts.length;
  return new Uint8Array([...parts, ...central, ...le(0x06054b50, 4), 0, 0, 0, 0, ...le(count, 2), ...le(count, 2), ...le(central.length, 4), ...le(cdStart, 4), 0, 0]);
}

(async () => {
  const x = await zip({
    'xl/workbook.xml': '<workbook/>',
    'xl/styles.xml': '<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="dd\\-mmm\\-yyyy"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>',
    'xl/sharedStrings.xml': '<sst><si><t>Txn Date</t></si><si><t>Description</t></si><si><t>Cr Amount</t></si><si><r><t>UPI/CR/622223333444/</t></r><r><t>TEST &amp; CO/PUNB/a@b/c</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row>' +
      '<row r="2"><c r="A2" s="1"><v>46361</v></c><c r="B2" t="s"><v>3</v></c><c r="D2"><v>1250.5</v></c></row>' +
      '<row r="3"><c r="A3" s="2"><v>46362</v></c><c r="B3" t="inlineStr"><is><t>UPI/CR/655556666777/INLINE/X/y@z/r</t></is></c><c r="D3"><v>99</v></c></row>' +
      '</sheetData></worksheet>'
  });
  const rows = await readXlsx(x);
  check('xlsx rows (dates, shared + inline text, empty column kept)', rows[1][0] === '05/12/2026' && rows[2][0] === '06/12/2026' && rows[1][2] === '' && rows[1][3] === '1250.5', rows);
  const c = parsePnbStatement(rowsToCsv(rows));
  check('xlsx → PNB credits', c.length === 2 && c[0].amount === 1250.5 && c[0].payer_name === 'TEST & CO' && c[1].credit_date === '2026-12-06', c);

  // ---- PDF rows from word positions (a heading, a description that goes to a second line, a wrapped UTR, a footer)
  const W = (str: string, x: number, y: number) => ({ str, x, y, w: str.length * 5 });
  const page: PdfItem[] = [
    W('Statement', 40, 800),
    W('Txn Date', 40, 700), W('Description', 120, 700), W('Debit', 380, 700), W('Credit', 450, 700), W('Balance', 520, 700),
    W('01/12/2026', 40, 680), W('UPI/CR/6111222333', 120, 680), W('500.00', 452, 680), W('1,500.00', 520, 680),
    W('44/TEST ELEVEN/PUNB/x@y/z', 120, 670),
    W('02/12/2026', 40, 650), W('NEFT/BANK/TEST', 120, 650), W('200.00', 382, 650), W('1,300.00', 520, 650),
    W('TWELVE', 120, 640),
    W('Page 1 of 2', 260, 40),
  ];
  const page2: PdfItem[] = [W('03/12/2026', 40, 780), W('UPI/CR/699988877766/TEST THIRTEEN/SBIN/a@b/c', 120, 780), W('75.00', 455, 780), W('1,375.00', 520, 780)];
  const pr = pdfItemsToRows([page, page2]);
  const pc = parsePnbStatement(rowsToCsv(pr));
  check('PDF: credits found, debit left out, heading kept for page 2', pc.length === 2 && pc[0].amount === 500 && pc[1].amount === 75 && pc[1].credit_date === '2026-12-03', { pr, pc });
  check('PDF: wrapped UTR joined, name read', pc[0]?.key === '611122233344' && pc[0]?.payer_name === 'TEST ELEVEN', pc[0]);

  // ---- PDF with the description centred in its row: its first line is printed above the date
  const centred: PdfItem[] = [
    W('Txn Date', 40, 700), W('Description', 120, 700), W('Cr Amount', 450, 700), W('Balance', 520, 700),
    W('UPI/CR/622211100099/TEST FOURTEEN', 120, 685),
    W('01/12/2026', 40, 678), W('LONG NAME/PUNB/a@b/c', 120, 675), W('155.00', 452, 678), W('1.00', 520, 678),
    W('UPI/CR/633322211100/TEST FIFTEEN', 120, 655),
    W('02/12/2026', 40, 648), W('/SBIN/c@d/e', 120, 645), W('20.00', 455, 648), W('2.00', 520, 648),
  ];
  const cc = parsePnbStatement(rowsToCsv(pdfItemsToRows([centred])));
  check('PDF centred rows: first line above the date joins its own row', cc.length === 2 && cc[0].key === '622211100099' && cc[0].payer_name === 'TEST FOURTEEN LONG NAME' && cc[1].key === '633322211100' && cc[1].payer_name === 'TEST FIFTEEN', cc);

  if (failed) { console.log(`statement files: ${failed} FAILED`); process.exit(1); }
  console.log('statement files: all checks passed');
})();
