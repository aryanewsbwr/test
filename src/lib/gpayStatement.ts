// Google Pay statement (PDF, "Transaction statement" from the Google Pay app) for Bank Milan (6 Dec 2026).
// Each money received reads:
//   02 Nov, 2026 · 10:43 AM · Received from VIMAL SONI · UPI Transaction ID: 726505146240 · Paid to Punjab National Bank 2358 · ₹155
// The UPI Transaction ID is the UTR on the PNB statement, so the sender's full name is added to that bank credit
// (as the PhonePe statement does). Money paid out ("Paid to Airtel ... Paid by ...") is left out.
// The PDF is read on the server (unpdf, part of the website), in /api/bank-milan action "gpay".

export interface GpayCredit { utr: string; name: string; amount: number; date: string }

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

/** The money received in the statement's text (all pages joined) */
export function parseGpayText(text: string): GpayCredit[] {
  const t = String(text || '').replace(/\u00a0/g, ' ');
  const out: GpayCredit[] = [];
  const seen = new Set<string>();
  // From each "Received from" to its amount; the date is the last one written before it
  const re = /Received from\s+([\s\S]+?)\s+UPI Transaction ID:\s*(\d{6,})[\s\S]*?₹\s*([\d,]+(?:\.\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const name = m[1].replace(/\s+/g, ' ').replace(/[\s·•|]+$/, '').trim();
    const utr = m[2];
    const amount = Number(m[3].replace(/,/g, ''));
    if (!name || !utr || seen.has(utr)) continue;
    seen.add(utr);
    const before = t.slice(Math.max(0, m.index - 80), m.index);
    const dates = Array.from(before.matchAll(/(\d{1,2}) ([A-Za-z]{3})[a-z]*,? (\d{4})/g));
    const d = dates[dates.length - 1];
    const date = d && MONTHS[d[2].toLowerCase()] ? `${d[3]}-${MONTHS[d[2].toLowerCase()]}-${d[1].padStart(2, '0')}` : '';
    out.push({ utr, name, amount, date });
  }
  return out;
}

/**
 * A Google Pay statement as a table (CSV / Excel, or a PDF read as rows): the columns are found by their headings
 * (UPI Transaction ID / UTR, payer name, Amount, and Type or Status when there). Paid-out, failed and refunded rows are left out.
 */
export function parseGpayRows(rows: string[][]): GpayCredit[] {
  const clean = rows.map(r => r.map(c => String(c ?? '').replace(/^'+/, '').replace(/\s+/g, ' ').trim()));
  const hi = clean.findIndex(r => r.some(c => /upi.*(id|ref)|utr|rrn/i.test(c)) && r.some(c => /amount/i.test(c)));
  if (hi < 0) {
    // No table: the "Received from ... UPI Transaction ID ... ₹" text, line after line
    return parseGpayText(clean.map(r => r.join(' ')).join('\n'));
  }
  const head = clean[hi].map(h => h.toLowerCase());
  const col = (...res: RegExp[]) => { for (const re of res) { const i = head.findIndex(h => re.test(h)); if (i >= 0) return i; } return -1; };
  const utr = col(/upi.*transaction.*id/, /upi.*(id|ref)/, /utr/, /rrn/);
  const amount = col(/^amount/, /amount/);
  const name = col(/payer|sender|received from|from|customer name/, /^name$/, /details|description|name/);
  const type = col(/^(txn |transaction )?type$/, /credit ?\/ ?debit|debit ?\/ ?credit|direction/);
  const status = col(/status/);
  const date = col(/date/);
  const out: GpayCredit[] = [];
  const seen = new Set<string>();
  for (const r of clean.slice(hi + 1)) {
    const u = String(r[utr] || '').replace(/\D/g, '');
    if (u.length < 6 || seen.has(u)) continue;
    if (type >= 0 && /debit|paid|sent|dr\b/i.test(r[type] || '')) continue;
    if (status >= 0 && r[status] && !/success|complete|paid|received|credited/i.test(r[status])) continue;
    const who = String(name >= 0 ? r[name] || '' : '').replace(/^(Received from)\s+/i, '').trim();
    if (!who || /^paid to\b/i.test(r[name] || '')) continue;
    seen.add(u);
    const d = String(date >= 0 ? r[date] || '' : '');
    const m = d.match(/(\d{1,2})[\s/-]([A-Za-z]{3})[a-z]*,?[\s/-](\d{4})/) || null;
    const n = d.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
    const iso = m && MONTHS[m[2].toLowerCase()] ? `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}` : n ? `${n[3]}-${n[2].padStart(2, '0')}-${n[1].padStart(2, '0')}` : '';
    out.push({ utr: u, name: who, amount: Number(String(r[amount] || '').replace(/[^\d.]/g, '')) || 0, date: iso });
  }
  return out;
}
