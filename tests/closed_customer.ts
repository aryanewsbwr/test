// Closed customers (Z in front of the name) are left out of pick lists. Run: npx tsx tests/closed_customer.ts
import { isClosedCustomer, wantsClosed } from '../src/lib/closedCustomer';
let failed = 0;
const eq = (got: any, want: any, what: string) => { if (got === want) console.log('ok  ', what); else { failed++; console.error('FAIL', what, 'got', got); } };
for (const n of ['ZVijay Kumar ji Jain 5', 'ZVijay ji Maratha 1', 'ZS K Gupta D41', 'zKishore Kumar Ashok Kumar ji 3I', 'Zkamal ji 1', 'Z Ramesh', 'Z4 Sharma'])
  eq(isClosedCustomer(n), true, `closed: ${n}`);
for (const n of ['Vijay Shrivastava 192', 'Zakir Hussain ji(DR)', 'Zemini Photo Studio 1', 'Zenith Pipe Factory 5', 'Zim 2I', 'Zorz ji 4', 'Zahoor ji Ahamed 1', '', 'Raj'])
  eq(isClosedCustomer(n), false, `running: ${n || '(empty)'}`);
eq(wantsClosed('vijay'), false, 'a name search leaves closed ones out');
eq(wantsClosed('11466'), true, 'a customer number finds a closed one too');
eq(wantsClosed('zvij'), true, 'typing z first finds closed ones');
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('closed customer: all checks passed');
