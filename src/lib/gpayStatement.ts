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
    const name = m[1].replace(/\s+/g, ' ').trim();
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
