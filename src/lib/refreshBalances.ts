// After a receipt is made, changed or deleted for an earlier month, the Balance of that customer's bills
// for later months is worked out again with the VB6 ledger (Balance = -previous due), so the app, the
// prints and the export show the same figure. Bills of the receipt's own month and before do not change
// (a receipt of month M is "paid after the bill" of M). Never rounds what it writes.
import { customerLedger, FY_MONTH_ORDER } from './billingEngine';
import { ledgerPreviousDue } from './billLedger';

export interface BalanceChange { customer_id: number; bill_id: number; month: string; from: number; to: number }

const monthIndex = (m: any) => FY_MONTH_ORDER[String(m ?? '').toLowerCase().trim()];

/** What each later bill's Balance should be. Pure, for tests. */
export function laterBalances(customerId: number, headers: any[], lines: any[], receipts: any[], fromMonth: number): BalanceChange[] {
  const ledger = customerLedger(customerId, headers, lines, true, receipts, fromMonth);
  const changes: BalanceChange[] = [];
  for (const h of headers) {
    if (Number(h.customer_id ?? h.Customer_id) !== customerId) continue;
    const i = monthIndex(h.month ?? h.Month);
    // Dues (-1) is the opening row, not a bill
    if (i === undefined || i < 0 || i <= fromMonth) continue;
    const prev = ledgerPreviousDue(ledger.duesTotal, ledger.ledgerBills, ledger.ledgerReceipts, i);
    const to = prev !== 0 ? -prev : 0;
    const from = Number(h.balance ?? h.Balance ?? 0);
    if (Math.abs(to - from) > 0.005) changes.push({ customer_id: customerId, bill_id: Number(h.bill_id ?? h.Bill_id), month: String(h.month ?? h.Month), from, to });
  }
  return changes;
}

/**
 * Brings later bills' Balance up to date for these customers. `months` are the receipt months touched
 * (the earliest counts). Cbal is left to the screen that saved the receipt (it sets it already).
 */
export async function refreshBalances(db: any, fy: string, customerId: number, months: any[]): Promise<BalanceChange[]> {
  // A month that is not a month name is left alone (the bill run reports such a receipt)
  const known = months.map(monthIndex).filter((i): i is number => i !== undefined);
  if (!known.length) return [];
  const fromMonth = Math.min(...known);
  const [h, l, r] = await Promise.all([
    db.from(`billno${fy}`).select('bill_id, customer_id, due_amt, del_amt, dis_amt, month, balance').eq('customer_id', customerId),
    db.from(`bill${fy}`).select('id, bill_id, customer_id, total_amt').eq('customer_id', customerId),
    db.from(`receipt${fy}`).select('id, customer_id, month, mal_recp_amt, less_amt').eq('customer_id', customerId)
  ]);
  const failed = h.error || l.error || r.error;
  if (failed) throw new Error(`Balance not updated: ${failed.message}`);
  const headers = h.data || [];
  const changes = laterBalances(customerId, headers, l.data || [], r.data || [], fromMonth);
  for (const c of changes) {
    const { error } = await db.from(`billno${fy}`).update({ balance: c.to }).eq('bill_id', c.bill_id).eq('customer_id', customerId);
    if (error) throw new Error(`Balance of the ${c.month} bill not updated: ${error.message}`);
  }
  return changes;
}
