// A long list sent as column names once + plain rows (the names repeated 24,000 times were half the size)
export function compactRows(rows: any[], cols: string[]) {
  return { cols, rows: rows.map(r => cols.map(c => (r[c] === undefined ? null : r[c]))) };
}

// Back to objects on the other side; an older reply already holding objects passes through
export function expandRows(data: any, key = 'customers'): any[] {
  if (Array.isArray(data?.[key])) return data[key];
  const cols: string[] = data?.cols || [];
  return (data?.rows || []).map((row: any[]) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}
