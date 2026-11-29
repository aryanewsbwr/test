// Old-software (Susha font) Hindi names decoded to Unicode. Examples from real data (Himanshu, 29 Nov 2026).
// Run: npx tsx tests/hindi_names.ts
import { sushaToUnicode } from '../src/lib/transliteration';

const cases: [string, string, string][] = [
  // î = ॉ on the letter before + ि on the next one
  ['Aaîfsa', 'ऑफिस', 'î gives ऑ and the next ि'],
  // ì = ि
  ['ìsaMh', 'सिंह', 'ì is a short i'],
  // ò = rakar + े
  ['pòmalata', 'प्रेमलता', 'ò is ्रे'],
  // A half letter with a rakar is completed by the a after it (no extra ा)
  ['b`ajamaaohna', 'ब्रजमोहन', 'half letter + rakar + a'],
  ['b`ajakumaar', 'ब्रजकुमार', 'half letter + rakar + a'],
  ['b`adsa-', 'ब्रदर्स', 'half letter + rakar + a, then reph'],
  ['E`avaNa', 'श्रवण', 'श + rakar + a'],
  ['P`aa^D@T', 'प्रॉडक्ट', 'rakar then ॉ'],
  // MU / Mu order is right in the decoder
  ['DMUgar', 'डूंगर', 'ू and ं order']
];

let failed = 0;
for (const [raw, want, why] of cases) {
  const got = sushaToUnicode(raw);
  if (got === want) console.log('ok  ', raw, '=', got);
  else { failed++; console.error('FAIL', raw, 'gave', got, 'want', want, `(${why})`); }
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('hindi names: all checks passed');
