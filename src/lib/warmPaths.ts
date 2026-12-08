// The server parts woken by the keep-awake calls (?warm=1); see lib/warm. Plain list, also used in the browser.
export const WARM_PATHS = [
  '/api/customers', '/api/receipts', '/api/collection-agents', '/api/reports', '/api/reports/statement', '/api/reports/table',
  '/api/regions', '/api/publications', '/api/subscriptions', '/api/receipt-allotment', '/api/bank-milan', '/api/billing',
  '/api/m/me', '/api/m/search', '/api/m/dues', '/api/m/bill'
];
