// dd-mm-yyyy date box: typed text <-> stored yyyy-mm-dd. Run: npx tsx tests/date_input.ts
import { dmyToIso, isoToDmy } from '../src/components/DateInput';
let failed = 0;
const eq = (got: any, want: any, what: string) => { if (got === want) console.log('ok  ', what); else { failed++; console.error('FAIL', what, 'got', got, 'want', want); } };
eq(dmyToIso('05-11-2026'), '2026-11-05', 'dd-mm-yyyy');
eq(dmyToIso('5/11/2026'), '2026-11-05', 'd/mm/yyyy');
eq(dmyToIso('05.11.2026'), '2026-11-05', 'dots');
eq(dmyToIso('05112026'), '2026-11-05', 'digits only');
eq(dmyToIso('31-02-2026'), null, '31 Feb does not exist');
eq(dmyToIso('29-02-2028'), '2028-02-29', 'leap day');
eq(dmyToIso('29-02-2027'), null, 'no leap day in 2027');
eq(dmyToIso('11-13-2026'), null, 'month 13 (mm-dd typed by mistake)');
eq(dmyToIso('05-11-26'), '2026-11-05', 'dd-mm-yy');
eq(dmyToIso('221126'), '2026-11-22', 'ddmmyy typed short');
eq(dmyToIso('310226'), null, '31 Feb in short form');
eq(dmyToIso(''), null, 'empty');
eq(isoToDmy('2026-07-01'), '01-07-2026', 'shown as dd-mm-yyyy');
eq(isoToDmy(''), '', 'empty shows empty');
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('date input: all checks passed');
