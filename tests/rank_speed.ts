// Speed of the Receipt screen's name list ranking on 24,000 customers (one letter matches thousands)
import { rankCustomers } from '../src/lib/customerRank';
const names = Array.from({ length: 24000 }, (_, i) => ({ customer_id: i, name_eng: `Name ${(i * 7919) % 24000}${i % 3 ? ' ram' : ' shyam'}`, priority: i % 900 }));
const t = performance.now();
const m = names.filter(c => c.name_eng.toLowerCase().includes('r'));
rankCustomers(m, 'r');
const ms = Math.round(performance.now() - t);
console.log(`letter r: ${m.length} matches ranked in ${ms} ms`);
if (ms > 150) { console.log('rank speed: TOO SLOW'); process.exit(1); }
console.log('rank speed: ok');
