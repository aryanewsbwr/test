// The compact customer list expands back to exactly the same objects. Run: npx tsx tests/compact_rows.ts
import { compactRows, expandRows } from '../src/lib/compactRows';
const list = [
  { customer_id: 1, name_eng: 'A', add1: '', phone: null, cbal: -5.5, name_hindi: 'ए' },
  { customer_id: 2, name_eng: "O'Neil \"x\"", add1: 'x', phone: '98290', cbal: 0, name_hindi: '' }
];
const cols = ['customer_id', 'name_eng', 'add1', 'phone', 'cbal', 'name_hindi'];
const back = expandRows(JSON.parse(JSON.stringify(compactRows(list, cols))));
const ok = JSON.stringify(back) === JSON.stringify(list) && JSON.stringify(expandRows({ customers: list })) === JSON.stringify(list);
console.log(ok ? 'compact rows: same objects back (and old replies pass through)' : 'FAIL compact rows');
if (!ok) process.exit(1);
