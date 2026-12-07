// The walk through the UPI receipt books (also made by the database function make_upi_receipts_books)

/** The next number after `last` inside the books (the next book when one is full); null when all are full */
export function nextInBooks(last: number, books: [number, number][]): number | null {
  let best: number | null = null;
  for (const [f, t] of books) { const g = Math.max(f, last + 1); if (g <= t && (best === null || g < best)) best = g; }
  return best;
}

export const inBooks = (n: number, books: [number, number][]) => books.some(([f, t]) => n >= f && n <= t);
