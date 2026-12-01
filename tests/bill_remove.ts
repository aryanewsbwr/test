// Re-running a month: a customer whose paper closed before the month gets no bill, and the bill saved
// earlier for that month is removed (as the old software's re-run does); everyone else is untouched.
// Run: npx tsx tests/bill_remove.ts
import { replaceMonthBills } from '../src/lib/billCommit';

let failed = 0;
const check = (ok: boolean, what: string, extra?: any) => { if (!ok) { failed++; console.error('FAIL', what, extra ?? ''); } else console.log('ok  ', what); };

// A tiny stand-in for the database: select / delete / insert / upsert with .in() and .or(month.ilike...)
function fakeDb(tables: Record<string, any[]>) {
  return {
    from(name: string) {
      const filters: ((r: any) => boolean)[] = [];
      let action: 'select' | 'delete' = 'select';
      const q: any = {
        select() { return q; },
        delete() { action = 'delete'; return q; },
        in(col: string, values: any[]) { const set = new Set(values.map(Number)); filters.push(r => set.has(Number(r[col]))); return q; },
        or(expr: string) {
          const pats = expr.split(',').map(p => p.replace(/^month\.ilike\./, '').toLowerCase());
          filters.push(r => pats.some(p => (p.endsWith('%') ? String(r.month).toLowerCase().startsWith(p.slice(0, -1)) : String(r.month).toLowerCase() === p)));
          return q;
        },
        insert(rows: any[]) { tables[name].push(...rows.map(r => ({ ...r }))); return Promise.resolve({ data: rows, error: null }); },
        upsert(rows: any[]) { tables[name].push(...rows.map(r => ({ ...r }))); return Promise.resolve({ data: rows, error: null }); },
        then(resolve: any) {
          const hit = tables[name].filter(r => filters.every(f => f(r)));
          if (action === 'delete') tables[name] = tables[name].filter(r => !hit.includes(r));
          return Promise.resolve({ data: hit, error: null }).then(resolve);
        }
      };
      return q;
    }
  };
}

const tables: Record<string, any[]> = {
  billno: [
    { bill_id: 42458, customer_id: 23205, month: 'Nov', balance: -150 },
    { bill_id: 42459, customer_id: 100, month: 'Nov', balance: 0 },
    { bill_id: 37000, customer_id: 23205, month: 'Oct', balance: -10 }
  ],
  bill: [
    { id: 1, bill_id: 42458, customer_id: 23205, month: 'Nov', qty: 28, total_amt: 140 },
    { id: 2, bill_id: 42459, customer_id: 100, month: 'Nov', qty: 30, total_amt: 150 },
    { id: 3, bill_id: 37000, customer_id: 23205, month: 'Oct', qty: 31, total_amt: 155 }
  ],
  billdel: []
};
const db = fakeDb(tables);
const T = { billno: 'billno', bill: 'bill', billdel: 'billdel' };

(async () => {
  // One customer, paper closed 1 Nov: no bill now
  let threw = '';
  try { await replaceMonthBills(db, T, 'Nov', [23205], { headers: [], lines: [], deliveries: [] }); } catch (e: any) { threw = e.message; }
  check(threw !== '', 'without the remove flag, an empty run still refuses (old behaviour kept for "nothing to bill")');
  check(tables.billno.some(h => h.bill_id === 42458), '...and the bill is still there');

  await replaceMonthBills(db, T, 'Nov', [23205], { headers: [], lines: [], deliveries: [] }, true);
  check(!tables.billno.some(h => h.customer_id === 23205 && h.month === 'Nov'), 'Nov bill of #23205 removed');
  check(!tables.bill.some(l => l.customer_id === 23205 && l.month === 'Nov'), 'its 28-day line removed too');
  check(tables.billno.some(h => h.bill_id === 37000) && tables.bill.some(l => l.id === 3), 'its October bill untouched');
  check(tables.billno.some(h => h.bill_id === 42459) && tables.bill.some(l => l.id === 2), "another customer's Nov bill untouched");

  // A region run: one customer re-billed, one removed
  tables.billno.push({ bill_id: 42460, customer_id: 300, month: 'Nov', balance: 0 });
  tables.bill.push({ id: 4, bill_id: 42460, customer_id: 300, month: 'Nov', qty: 30, total_amt: 150 });
  await replaceMonthBills(db, T, 'Nov', [100, 300], {
    headers: [{ bill_id: 42459, customer_id: 100, month: 'Nov', balance: 0 }],
    lines: [{ bill_id: 42459, customer_id: 100, month: 'Nov', qty: 29, total_amt: 145 }],
    deliveries: []
  }, true);
  const lines100 = tables.bill.filter(l => l.customer_id === 100 && l.month === 'Nov');
  check(lines100.length === 1 && lines100[0].qty === 29, '#100 re-billed once (no duplicate line)', lines100);
  check(!tables.billno.some(h => h.customer_id === 300 && h.month === 'Nov'), '#300 bill removed');

  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log('\nbill remove: all checks passed');
})();
