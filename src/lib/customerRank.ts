// Order of the customer name lists (Rahul, 2 Dec 2026): the exact customer no. first, then by WHERE the typed
// text starts in the name - "Ra..." first, then "_ra...", "__ra...", "___ra..." - alphabetical when the place
// is the same; then the same Pr. no. (it repeats in every region: ~40 customers have Pr. 202, and they must not
// push out names holding "202"); a match only in the address or phone comes last.

const NOT_IN_NAME = 100000;
const SAME_PR = 50000;

/** Smaller = higher in the list */
export function matchRank(c: { customer_id?: any; priority?: any; name_eng?: any; name_hindi?: any }, typed: string): number {
  const q = String(typed || '').trim().toLowerCase();
  if (!q) return NOT_IN_NAME;
  if (String(c.customer_id ?? '') === q) return -1;
  const places = [String(c.name_eng ?? '').toLowerCase().indexOf(q), String(c.name_hindi ?? '').toLowerCase().indexOf(q)].filter(i => i >= 0);
  if (places.length) return Math.min(...places);
  return String(c.priority ?? '') === q ? SAME_PR : NOT_IN_NAME;
}

/** The matches put in that order (all of them ranked first, then the top ones taken). Fast enough for every
 * key typed: each name is lower-cased once and compared as plain text (a language-aware compare per pair took
 * about a second for one letter, which matches thousands of customers). */
export function rankCustomers<T extends { customer_id?: any; priority?: any; name_eng?: any; name_hindi?: any }>(list: T[], typed: string, limit = 30): T[] {
  const rows = list.map(c => ({ c, r: matchRank(c, typed), n: String(c.name_eng ?? '').toLowerCase(), id: Number(c.customer_id) || 0 }));
  rows.sort((a, b) => a.r - b.r || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0) || a.id - b.id);
  return rows.slice(0, limit).map(x => x.c);
}
