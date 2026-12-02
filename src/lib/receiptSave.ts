// Saving a receipt from the Receipt screen, checked on the server first (Himanshu, 2 Dec 2026: fast typing
// while a customer was still loading saved receipt 38142 with Month 'Dec' and no Bill_id).
// The receipt is refused with a clear message unless: the customer exists, the bill exists for THAT customer
// and THAT month, the amount is above 0, and the Mal. Recp number is not already used this year.

import { monthCode } from './backupTables';
import { oldMonth } from './oldSoftwareExport';

export type ReceiptInput = {
  customer_id: any;
  bill_no: any;
  month: any;
  mal_recp_amt: any;
  less_amt: any;
  manual_rep_no?: any;
};

/** The Mal. Recp number saved in a receipt's remarks ('' when none) */
export function manualNoOf(remarks: any): string {
  if (!remarks) return '';
  try {
    const x = typeof remarks === 'string' ? JSON.parse(remarks) : remarks;
    return String(x?.manual_rep_no ?? x?.mal_rep_no ?? '').trim();
  } catch {
    return '';
  }
}

/**
 * Why this receipt must not be saved, or null when it is fine.
 * customer: the customer row (null = not found); bill: the billno row with this Bill_id (null = not found);
 * usedBy: receipts this year that already carry the same Mal. Recp number; sameSlip: the operator ticked
 * "one paper receipt for two customers".
 */
export function receiptProblem(
  input: ReceiptInput,
  customer: { customer_id: any; name_eng?: any } | null,
  bill: { bill_id: any; customer_id: any; month: any } | null,
  usedBy: { customer_id: any; name?: string }[],
  sameSlip = false
): string | null {
  const cid = Number(input.customer_id);
  if (!cid || !customer) return `ग्राहक #${input.customer_id || '?'} नहीं मिला — रसीद सेव नहीं हुई`;
  const billNo = Number(input.bill_no);
  if (!billNo) return 'Bill No खाली है — ग्राहक का बिल लोड होने दें, फिर महीना चुनें';
  if (!bill) return `बिल ${billNo} नहीं मिला — रसीद सेव नहीं हुई`;
  if (Number(bill.customer_id) !== cid) return `बिल ${billNo} ग्राहक #${cid} का नहीं है (यह #${bill.customer_id} का है) — फिर से ग्राहक चुनें`;
  if (!monthCode(input.month) || monthCode(input.month) !== monthCode(bill.month)) {
    return `महीना ${input.month || '(खाली)'} का इस ग्राहक का बिल नहीं है (बिल ${billNo} ${oldMonth(bill.month)} का है)`;
  }
  const paid = Number(input.mal_recp_amt) || 0;
  const less = Number(input.less_amt) || 0;
  if (paid < 0 || less < 0 || paid + less <= 0) return 'राशि 0 से ज़्यादा होनी चाहिए';
  const no = String(input.manual_rep_no ?? '').trim();
  if (no && no !== '0' && usedBy.length && !sameSlip) {
    const who = usedBy.map(u => `#${u.customer_id}${u.name ? ` ${u.name}` : ''}`).join(', ');
    return `Mal. Recp ${no} पहले से ${who} पर लगी है। एक ही रसीद दो ग्राहकों की हो तो "एक रसीद, दो ग्राहक" टिक करके फिर Apply करें`;
  }
  return null;
}
