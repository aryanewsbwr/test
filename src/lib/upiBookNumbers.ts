// The walk through the UPI receipt books (also made by the database function make_upi_receipts_books)

/** The next number after `last` inside the books (the next book when one is full); null when all are full */
export function nextInBooks(last: number, books: [number, number][]): number | null {
  let best: number | null = null;
  for (const [f, t] of books) { const g = Math.max(f, last + 1); if (g <= t && (best === null || g < best)) best = g; }
  return best;
}

export const inBooks = (n: number, books: [number, number][]) => books.some(([f, t]) => n >= f && n <= t);

/** How many numbers are still free in the books after `last` */
export function roomInBooks(last: number, books: [number, number][]): number {
  return books.reduce((sum, [f, t]) => sum + Math.max(0, t - Math.max(f, last + 1) + 1), 0);
}

export const UPI_BOOK_SIZE = 300;
/** The next book(s) of 300 to make so that `count` more numbers fit, starting after the highest UPI-series
 *  book anyone holds (`highestTo`), so a new book never overlaps another */
export function booksToMake(last: number, books: [number, number][], count: number, highestTo: number, seriesTo = 64999): [number, number][] {
  const made: [number, number][] = [];
  let room = roomInBooks(last, books);
  let start = Math.max(highestTo, last) + 1;
  while (room < count && start + UPI_BOOK_SIZE - 1 <= seriesTo) {
    made.push([start, start + UPI_BOOK_SIZE - 1]);
    room += UPI_BOOK_SIZE;
    start += UPI_BOOK_SIZE;
  }
  return made;
}
