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

/** The matches put in that order (all of them ranked first, then the top ones taken) */
export function rankCustomers<T extends { customer_id?: any; priority?: any; name_eng?: any; name_hindi?: any }>(list: T[], typed: string, limit = 30): T[] {
  return list
    .map(c => ({ c, r: matchRank(c, typed) }))
    .sort((a, b) => a.r - b.r
      || String(a.c.name_eng ?? '').localeCompare(String(b.c.name_eng ?? ''), 'en', { sensitivity: 'base' })
      || Number(a.c.customer_id) - Number(b.c.customer_id))
    .slice(0, limit)
    .map(x => x.c);
}
