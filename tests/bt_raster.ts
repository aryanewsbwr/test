// Bluetooth 58mm printing: the picture becomes the printer's raster command (ESC/POS GS v 0) correctly
import { rasterBytes } from '../src/lib/btPrinter';

let failed = 0;
const eq = (name: string, got: any, want: any) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) failed++;
  console.log(`${a === b ? 'ok  ' : 'FAIL'} ${name}${a === b ? '' : `: ${a} (want ${b})`}`);
};
// A 16 x 2 picture: row 0 = first 8 dots black; row 1 = only the last dot black (RGBA, red channel is read)
const w = 16, h = 2;
const px = new Uint8ClampedArray(w * h * 4).fill(255);
for (let x = 0; x < 8; x++) px[(0 * w + x) * 4] = 0;
px[(1 * w + 15) * 4] = 0;
const b = Array.from(rasterBytes(px, w, h));
eq('starts with ESC @ (reset)', b.slice(0, 2), [0x1b, 0x40]);
eq('GS v 0, 2 bytes per row, 2 rows', b.slice(2, 10), [0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0]);
eq('row 0: 11111111 00000000', b.slice(10, 12), [0xff, 0x00]);
eq('row 1: 00000000 00000001', b.slice(12, 14), [0x00, 0x01]);
eq('ends with ESC d 4 (feed to tear)', b.slice(-3), [0x1b, 0x64, 0x04]);
// A tall picture is sent in bands of 128 rows
const tall = new Uint8ClampedArray(8 * 300 * 4).fill(255);
const t = Array.from(rasterBytes(tall, 8, 300));
const bands = t.reduce((n, v, i) => n + (v === 0x1d && t[i + 1] === 0x76 && t[i + 2] === 0x30 ? 1 : 0), 0);
eq('300 rows -> 3 bands (128 + 128 + 44)', bands, 3);
eq('size: 2 + 3 headers + 300 rows + 3', t.length, 2 + 3 * 8 + 300 + 3);
if (failed) { console.log(`bt raster: ${failed} FAILED`); process.exit(1); }
console.log('bt raster: all checks passed');
