// UPI receipt numbers walk through the books allotted to dukan (the database function does the same walk)
import { nextInBooks, roomInBooks, booksToMake } from '../src/lib/upiBookNumbers';

let failed = 0;
const eq = (name: string, got: any, want: any) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) failed++;
  console.log(`${a === b ? 'ok  ' : 'FAIL'} ${name}${a === b ? '' : `: ${a} (want ${b})`}`);
};
const books: [number, number][] = [[60001, 60300], [60301, 60600], [60601, 60900]];
eq('nothing used yet: the first book\'s first number', nextInBooks(0, books), 60001);
eq('inside a book: one more', nextInBooks(60459, books), 60460);
eq('book 60001-60600 full: the new book 60601', nextInBooks(60600, books), 60601);
eq('a gap between books is jumped over', nextInBooks(60300, [[60001, 60300], [60701, 61000]]), 60701);
eq('all books full: none', nextInBooks(60900, books), null);
eq('no books: none', nextInBooks(0, []), null);
// A new book of 300 when the old ones are full
eq('room left in 60001-60600 after 60590', roomInBooks(60590, [[60001, 60300], [60301, 60600]]), 10);
eq('3 receipts, 10 free: no new book', booksToMake(60590, [[60001, 60600]], 3, 60600), []);
eq('all full (60900 used): next book 60901-61200', booksToMake(60900, books, 2, 60900), [[60901, 61200]]);
eq('5 free, 7 needed: one new book after the highest book anyone holds', booksToMake(60895, books, 7, 61500), [[61501, 61800]]);
eq('a big batch needs two books', booksToMake(60900, books, 450, 60900), [[60901, 61200], [61201, 61500]]);
eq('never past the UPI series (65001+ is the staff app)', booksToMake(64990, [[64701, 64999]], 50, 64999), []);
if (failed) { console.log(`upi books: ${failed} FAILED`); process.exit(1); }
console.log('upi books: all checks passed');
