// What a staff member may see (Read) and do (Write) in the staff app (/m phone, /t tablet), set per part in
// Master > User Account (Rahul, 4 Dec 2026). Kept inside the user's permissions as app_access.

export type AppPart = 'customers' | 'dues' | 'bills' | 'payments' | 'papers';
export interface Access { read: boolean; write: boolean }
export type AppAccess = Record<AppPart, Access>;

export const APP_PARTS: { key: AppPart; label: string; read: string; write?: string }[] = [
  { key: 'customers', label: 'ग्राहक खोज व जानकारी', read: 'खोजें, पता, फ़ोन, बकाया देखें' },
  { key: 'dues', label: 'बकाया सूची', read: 'लाइन की बकाया सूची देखें' },
  { key: 'bills', label: 'बिल', read: 'बिल देखें / 58mm प्रिंट' },
  { key: 'payments', label: 'पैसे जमा', read: 'आखिरी जमा देखें', write: 'रसीद काटें' },
  { key: 'papers', label: 'अखबार', read: 'चालू अखबार देखें', write: 'चालू / बंद / अतिरिक्त करें' }
];

const NONE: Access = { read: false, write: false };
const ALL: AppAccess = {
  customers: { read: true, write: false }, dues: { read: true, write: false }, bills: { read: true, write: false },
  payments: { read: true, write: true }, papers: { read: true, write: true }
};

/** Cleaned access: only parts that can be written keep a write; anything to do with one customer
 *  (bill, receipt, paper change) needs that customer to be found, so it turns customer search on */
export function cleanAccess(raw: any): AppAccess {
  const out = {} as AppAccess;
  for (const p of APP_PARTS) {
    const v = raw?.[p.key] || NONE;
    out[p.key] = { read: !!v.read, write: !!p.write && !!v.write };
  }
  if (out.bills.read || out.payments.read || out.payments.write || out.papers.read || out.papers.write) out.customers.read = true;
  return out;
}

/** The app access of a user: an admin has everything; a user saved before this screen existed gets what
 *  its old two switches allowed (collect money, start/stop papers) and can see everything */
export function appAccessOf(user: { role?: string; permissions?: any } | null | undefined): AppAccess {
  if (!user) return cleanAccess({});
  if (user.role === 'admin') return ALL;
  const saved = user.permissions?.app_access;
  if (saved && typeof saved === 'object') return cleanAccess(saved);
  return cleanAccess({
    customers: { read: true }, dues: { read: true }, bills: { read: true },
    payments: { read: true, write: !!user.permissions?.can_collect },
    papers: { read: true, write: !!user.permissions?.can_mark_discontinue }
  });
}
