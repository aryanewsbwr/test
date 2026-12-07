// Bank Milan क्र. (Rahul, 7 Dec 2026): every bank credit gets a number in its financial year - 1, 2, 3 ... from
// 1 April to 31 March in the PNB file's own order (date, then the place in the uploaded file), starting again at 1 in the next financial year. A split part has no number of
// its own (it goes with its credit). The number stays the same whatever dates are shown, so the दिन की शीट can be
// printed by it (क्र. से–तक).

export interface SerialCredit { key: string; credit_date: string; txn_no?: string | null; parent_key?: string | null; file_pos?: number | null }

const txnOf = (r: SerialCredit) => { const m = /^([A-Z]*)(\d+)/.exec(String(r.txn_no || '')); return m ? [m[1], Number(m[2])] as const : ['~', 0] as const; };
// The PNB file's own order (file_pos, written at every upload; Rahul 7 Dec 2026); a credit not yet in an
// uploaded file goes after them, by its Txn No
const posOf = (r: SerialCredit) => (r.file_pos === null || r.file_pos === undefined ? Infinity : Number(r.file_pos));
export const bankOrder = (a: SerialCredit, b: SerialCredit) =>
  a.credit_date.localeCompare(b.credit_date) || (posOf(a) - posOf(b) || 0) || txnOf(a)[0].localeCompare(txnOf(b)[0]) || txnOf(b)[1] - txnOf(a)[1] || String(a.key).localeCompare(String(b.key));

/** The financial year a date (yyyy-mm-dd) falls in, by its starting year: 2026-12-07 -> 2026, 2027-02-01 -> 2026 */
export const fyOf = (iso: string) => { const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)); return m >= 4 ? y : y - 1; };

/** key -> क्र. within its financial year (credits only, not their split parts) */
export function fySerials(credits: SerialCredit[]): Map<string, number> {
  const keys = new Set(credits.map(c => c.key));
  const top = credits.filter(c => !c.parent_key || !keys.has(c.parent_key)).filter(c => /^\d{4}-\d{2}-\d{2}/.test(c.credit_date)).sort(bankOrder);
  const out = new Map<string, number>();
  let year = -1, n = 0;
  for (const c of top) {
    const fy = fyOf(c.credit_date);
    if (fy !== year) { year = fy; n = 0; }
    out.set(c.key, ++n);
  }
  return out;
}

/** Each credit's place in an uploaded PNB file. A file that lists the newest date first is counted from its
 *  bottom, so क्र. still runs from 1 April upwards and reads straight down (or up) the file. */
export function filePositions(credits: { key: string; credit_date: string }[]): { key: string; pos: number }[] {
  const newestFirst = credits.length > 1 && credits[0].credit_date > credits[credits.length - 1].credit_date;
  const list = newestFirst ? [...credits].reverse() : credits;
  return list.map((c, i) => ({ key: c.key, pos: i + 1 }));
}
