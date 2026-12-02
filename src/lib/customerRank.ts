// Order of the Receipt screen's name list (Rahul, 2 Dec 2026): the exact customer ID / Pr. number first,
// then by WHERE the typed letters start in the name - "Ra..." first, then "_ra...", "__ra...", "___ra..." -
// and alphabetical when the place is the same. A match only in the address or phone comes last.

const NOT_IN_NAME = 100000;

/** Smaller = higher in the list */
export function matchRank(c: { customer_id?: any; priority?: any; name_eng?: any; name_hindi?: any }, typed: string): number {
  const q = String(typed || '').trim().toLowerCase();
  if (!q) return NOT_IN_NAME;
  if (String(c.customer_id ?? '') === q || String(c.priority ?? '') === q) return -1;
  const places = [String(c.name_eng ?? '').toLowerCase().indexOf(q), String(c.name_hindi ?? '').toLowerCase().indexOf(q)].filter(i => i >= 0);
  return places.length ? Math.min(...places) : NOT_IN_NAME;
}

/** The matches put in that order (all of them ranked first, then the top ones taken). Fast enough for every
 * key typed: each name is lower-cased once and compared as plain text (a language-aware compare per pair took
 * about a second for one letter, which matches thousands of customers). */
export function rankCustomers<T extends { customer_id?: any; priority?: any; name_eng?: any; name_hindi?: any }>(list: T[], typed: string, limit = 30): T[] {
  const rows = list.map(c => ({ c, r: matchRank(c, typed), n: String(c.name_eng ?? '').toLowerCase(), id: Number(c.customer_id) || 0 }));
  rows.sort((a, b) => a.r - b.r || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0) || a.id - b.id);
  return rows.slice(0, limit).map(x => x.c);
}
