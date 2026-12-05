// Receipt screen name list order: exact ID/Pr. first, then where the typed letters start in the name.
import { rankCustomers } from '../src/lib/customerRank';

let failed = 0;
const eq = (name: string, got: string, want: string) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : `  (want ${want})`}`);
};
const names = (list: any[]) => list.map(c => c.name_eng).join(' | ');

const people = [
  { customer_id: 1270, priority: 89, name_eng: 'Om ji Kaccawha 1' },
  { customer_id: 24669, priority: 1, name_eng: 'Whatsapp Sample' }
];
eq('wha: Whatsapp before Om ji Kaccawha', names(rankCustomers(people, 'wha')), 'Whatsapp Sample | Om ji Kaccawha 1');

const ra = [
  { customer_id: 5, name_eng: 'Om Prakash Sharma' },     // ra at place 6
  { customer_id: 4, name_eng: 'Kiran ji' },              // ra at place 2
  { customer_id: 3, name_eng: 'Braj Mohan' },            // ra at place 1
  { customer_id: 2, name_eng: 'Ramesh ji' },             // ra at place 0
  { customer_id: 1, name_eng: 'Rajendra kumar' },        // ra at place 0
  { customer_id: 6, name_eng: 'Mohan Lal', add1: 'Ravi Nagar' } // only in the address
];
eq('ra: Ra.., then _ra, __ra, then later, then not in the name',
  names(rankCustomers(ra, 'ra')), 'Rajendra kumar | Ramesh ji | Braj Mohan | Kiran ji | Om Prakash Sharma | Mohan Lal');
eq('capital letters do not matter', names(rankCustomers(ra, 'RA')).split(' | ')[0], 'Rajendra kumar');
eq('exact customer number first', names(rankCustomers([{ customer_id: 112, name_eng: 'A 1122 B' }, { customer_id: 1122, name_eng: 'Zz' }], '1122')), 'Zz | A 1122 B');
eq('a name holding the number comes before the same Pr. no.', names(rankCustomers([{ customer_id: 9, name_eng: 'Pr89 shop' }, { customer_id: 1270, priority: 89, name_eng: 'Om' }], '89')), 'Pr89 shop | Om');
eq('same Pr. no. comes before a phone-only match', names(rankCustomers([{ customer_id: 5, name_eng: 'Phone', phone: '98089' }, { customer_id: 6, priority: 89, name_eng: 'Pr' }], '89')), 'Pr | Phone');
eq('"202": names with 202 before 40 customers on Pr. 202', names(rankCustomers([...Array.from({ length: 40 }, (_, i) => ({ customer_id: 1000 + i, priority: 202, name_eng: `Route ${i}` })), { customer_id: 820, name_eng: 'Ajay Rajput 202' }], '202', 3)), 'Ajay Rajput 202 | Route 0 | Route 1');
eq('only the top ones after ranking', names(rankCustomers(ra, 'ra', 2)), 'Rajendra kumar | Ramesh ji');
eq('Hindi name counts too', names(rankCustomers([{ customer_id: 1, name_eng: 'X Y', name_hindi: 'राम' }, { customer_id: 2, name_eng: 'Sita', name_hindi: 'सीताराम' }], 'राम')), 'X Y | Sita');

if (failed) { console.log(`customer rank: ${failed} FAILED`); process.exit(1); }
console.log('customer rank: all checks passed');
