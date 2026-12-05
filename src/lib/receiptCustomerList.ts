'use client';
import { expandRows } from './compactRows';

// Every customer (24,000+, about 3 MB) for the Payment Receipt name search. Loaded in the background as soon as
// the website opens, so the first Payment Receipt opens with the list already there. Afterwards the screen
// always gets the list at once; when it is more than 10 minutes old a fresh copy is fetched in the background.
const REFRESH_AFTER_MS = 10 * 60_000;
let list: any[] | null = null;
let at = 0;
let loading: Promise<any[]> | null = null;

function fetchList(): Promise<any[]> {
  if (!loading) {
    loading = fetch('/api/customers?all=true&compact=1')
      .then(res => res.json())
      .then(data => {
        const rows = expandRows(data);
        if (rows.length) { list = rows; at = Date.now(); }
        return list || rows;
      })
      .finally(() => { loading = null; });
  }
  return loading;
}

/** The list if it is already here (shown at once), otherwise null */
export function customerListNow(): any[] | null { return list; }

/** The list: at once when it is here (refreshed in the background when old), otherwise fetched */
export function loadCustomerList(): Promise<any[]> {
  if (list) {
    if (Date.now() - at > REFRESH_AFTER_MS) fetchList().catch(() => { /* the old list stays */ });
    return Promise.resolve(list);
  }
  return fetchList();
}

/** Called when the website opens: fetches the list in the background */
export function preloadCustomerList() { loadCustomerList().catch(() => { /* fetched again when needed */ }); }

/** A fresh copy fetched in the background (list kept until it comes); returns the fresh list */
export function refreshCustomerList(): Promise<any[]> { return fetchList(); }
