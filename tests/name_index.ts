// The PhonePe-name shortcut finds exactly the customers the full scan finds. Run: npx tsx tests/name_index.ts
import { nameFit } from '../src/lib/bankMilan';
import { matchCredit } from '../src/lib/bankMilanMatch';

const first = ['Ramesh', 'Rameshwar', 'Suresh', 'Mukesh', 'Vijay', 'Vijaykumar', 'Anil', 'Sunil', 'Raj', 'Rajesh', 'Om', 'Shyam', 'Shyamlal', 'Gopal', 'Kailash', 'Dinesh', 'Mahesh', 'Prakash'];
const last = ['Sharma', 'Jain', 'Agarwal', 'Goyal', 'Kumar', 'Mittal', 'Soni', 'Gupta', 'Bansal', 'Singh'];
const byId = new Map<number, any>();
let id = 1;
for (const f of first) for (const l of last) for (const extra of ['ji', 'ji 3I', 'Kirana']) byId.set(id, { customer_id: id++, name_eng: `${f} ${extra.startsWith('K') ? l + ' ' + extra : extra + ' ' + l}`, region_id: 1 });

let failed = 0;
const payers = ['RAMESH SHARMA', 'RAMESHWAR JAIN', 'Vijay Kumar Goyal', 'VIJAYKUMAR', 'Raj Gupta', 'RAJ', 'Om Prakash Soni', 'SHYAM LAL', 'Dinesh Kirana', 'MAHE', 'Gopal Ji Mittal', 'Unknown Person'];
for (const p of payers) {
  // The full scan, as before
  let best: number[] = [], bestFit = 0;
  for (const [cid, c] of Array.from(byId)) {
    const f = nameFit(p, c.name_eng);
    if (f.fit > bestFit) { best = [cid]; bestFit = f.fit; } else if (f.fit === bestFit && f.fit > 0) best.push(cid);
  }
  const m = matchCredit({ key: 'k', credit_date: '2026-11-20', amount: 100, phonepe_name: p } as any, { byId, byMobile: new Map(), confirmedVpa: new Map(), credits: [], receipts: [] } as any);
  const got = m.suggest_id ? [m.suggest_id] : m.alternatives;
  const want = best.length === 1 && bestFit >= 2 ? best : (best.length > 1 && bestFit >= 2 ? best.slice(0, 6) : []);
  const same = JSON.stringify(got) === JSON.stringify(want);
  if (!same) { failed++; console.error('FAIL', p, 'got', got, 'want', want); } else console.log('ok  ', p, '->', got.length ? got.join(',') : 'none');
}
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('name index: same as the full scan');
