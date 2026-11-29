// WhatsApp bill picture fonts: the trimmed font block must keep every font the bill can use.
// Run: npx tsx tests/font_trim.ts
import { trimFontEmbedCSS } from '../src/lib/fontEmbedTrim';

let failed = 0;
const check = (ok: boolean, what: string) => { if (ok) console.log('ok  ', what); else { failed++; console.error('FAIL', what); } };

// Same shape the browser gives html-to-image: one rule per weight, the same file (data url with ';') each time
const face = (fam: string, w: number, file: string, range: string) =>
  `@font-face { font-family: "${fam}"; font-style: normal; font-weight: ${w}; font-display: swap; src: url("data:font/woff2;base64,${file}") format("woff2"); unicode-range: ${range}; }`;
const LATIN = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';
const LATIN_EXT = 'U+0100-02BA, U+20A0-20AB, U+20AD-20C4, U+A720-A7FF';
const CYR = 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116';
const DEVA = 'U+0900-097F, U+1CD0-1CF4, U+200C-200D, U+20A8, U+20B9, U+25CC, U+A830-A839, U+A8E0-A8FF';
const css: string[] = [];
for (const w of [400, 500, 600, 700, 800]) {
  css.push(face('Inter', w, 'INTERCYR', CYR), face('Inter', w, 'INTERLATEXT', LATIN_EXT), face('Inter', w, 'INTERLATIN', LATIN));
}
for (const w of [400, 500, 600, 700]) css.push(face('Noto Sans Devanagari', w, 'NOTODEVA', DEVA), face('Noto Sans Devanagari', w, 'NOTOLATIN', LATIN));
const full = css.join('\n');

const out = trimFontEmbedCSS(full, 'राम जी शर्मा  Bill No 123  ₹ 155.00 Scan & Pay');
const count = (s: string, t: string) => s.split(t).length - 1;
check(count(out, 'INTERLATIN') === 1, 'Inter latin kept once');
check(count(out, 'INTERLATEXT') === 1, 'Inter latin-ext kept once (₹ is in it)');
check(count(out, 'NOTODEVA') === 1, 'Hindi font kept once');
check(count(out, 'NOTOLATIN') === 1, 'Noto latin kept once');
check(count(out, 'INTERCYR') === 0, 'Russian letters dropped (not on any bill)');
check(out.includes('font-weight: 400 800') && out.includes('font-weight: 400 700'), 'weight ranges cover every weight that was listed');
check(out.includes('data:font/woff2;base64,INTERLATIN'), 'data url kept whole');
check(out.length < full.length / 3, `much smaller (${full.length} -> ${out.length} chars)`);

// Gaps in the weights: keep each listing as it was
const gappy = [face('Inter', 400, 'A', LATIN), face('Inter', 700, 'A', LATIN)].join('\n');
check(trimFontEmbedCSS(gappy, 'abc') === gappy, 'weights with a gap are left as they were');
// Unknown text or broken input: unchanged
check(trimFontEmbedCSS('.x { color: red }', 'a') === '.x { color: red }', 'non-font text left alone');
check(trimFontEmbedCSS('', 'a') === '', 'empty stays empty');

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('font trim: all checks passed');
