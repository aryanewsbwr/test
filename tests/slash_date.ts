// The dd/mm/yyyy box keeps its slashes. Run: npx tsx tests/slash_date.ts
import { dateDigits, slashDate, maskedDate, caretAfter, nextDigits } from '../src/components/SlashDateInput';
let failed = 0;
const eq = (got: any, want: any, what: string) => { if (got === want) console.log('ok  ', what); else { failed++; console.error('FAIL', what, 'got', JSON.stringify(got), 'want', JSON.stringify(want)); } };

// Typing 0 1 1 2 2 0 2 6 one by one, as the box sees it (each new digit typed at the cursor)
let d = '';
for (const k of '01122026') {
  const shown = d ? maskedDate(d) : '';
  const at = caretAfter(d.length);
  const raw = shown.slice(0, at) + k + shown.slice(at);
  d = nextDigits(raw, d);
}
eq(slashDate(d), '01/12/2026', 'typing 01122026 gives 01/12/2026');
eq(maskedDate('011'), '01/1_/____', 'slashes shown while typing');
eq(slashDate('011'), '01/1', 'the form gets only what is typed');

// Backspace right after a slash: the slash stays, the digit before it goes
const shown = maskedDate('0112'); // 01/12/____ , cursor after "12" is position 5, before the 2nd slash
const afterBackspaceOnSlash = shown.slice(0, 5) + shown.slice(6); // the slash at index 5 deleted
eq(slashDate(nextDigits(afterBackspaceOnSlash, '0112')), '01/1', 'Backspace on a slash removes the digit, not the slash');
// Backspace on a digit
eq(slashDate(nextDigits('01/1_/____', '0112'.slice(0, 3)) ), '01/1', 'unchanged when nothing was removed');
eq(slashDate(nextDigits('01/_/____', '011')), '01', 'Backspace on the 3rd digit');
// Select all + type
eq(slashDate(nextDigits('5', '01122026')), '5', 'select all and type replaces the date');
eq(slashDate(nextDigits('', '01122026')), '', 'select all and Backspace clears it');
// Paste and saved values
eq(slashDate(dateDigits('2026-12-01')), '01/12/2026', 'a saved yyyy-mm-dd shows as dd/mm/yyyy');
eq(slashDate(dateDigits('1/12/2026')), '01/12/2026', 'a saved 1/12/2026 shows as 01/12/2026');
eq(slashDate(dateDigits('01/12/20')), '01/12/20', 'while typing the year it stays as typed');
eq(slashDate(nextDigits('01.12.2026', '')), '01/12/2026', 'pasting 01.12.2026 gives 01/12/2026');
eq(slashDate(nextDigits('01/12/20261', '01122026')), '01/12/2026', 'a 9th digit is not taken');
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('slash date: all checks passed');
