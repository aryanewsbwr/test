'use client';
// Built-in Bluetooth printing for 58mm thermal printers (MTP-II and the like) from the staff app, without RawBT
// or any other app (Rahul, 7 Dec 2026). Chrome on Android talks to the printer by Web Bluetooth (BLE).
// The bill is drawn as a picture 384 dots wide (58mm paper), so Hindi and ₹ print exactly as on screen, and is
// sent as an ESC/POS raster image (GS v 0) in small pieces.

import { toCanvas } from 'html-to-image';

// The BLE services cheap 58mm printers use for "print data", with their write characteristic
const PRINTER_SERVICES: [string, string][] = [
  ['000018f0-0000-1000-8000-00805f9b34fb', '00002af1-0000-1000-8000-00805f9b34fb'], // MTP-II, PT-210, most "BlueTooth Printer"
  ['e7810a71-73ae-499d-8c15-faa9aef0c3f2', 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f'],
  ['49535343-fe7d-4ae5-8fa9-9fafd205e455', '49535343-8841-43f4-a8d4-ecbe34729bb3'],
  ['0000ff00-0000-1000-8000-00805f9b34fb', '0000ff02-0000-1000-8000-00805f9b34fb'],
  ['0000ae30-0000-1000-8000-00805f9b34fb', '0000ae01-0000-1000-8000-00805f9b34fb']
];
const DOTS = 384;            // 58mm paper: 48mm printable at 8 dots/mm
const PIECE = 180;           // bytes per Bluetooth write (small, so every printer takes them)
const SAVED = 'bt_printer_id';

let device: any = null;
let writer: any = null;

export const bluetoothPossible = () => typeof navigator !== 'undefined' && (!!(navigator as any).bluetooth || !!(navigator as any).serial);

// ---- Classic Bluetooth (serial, "SPP"): how the MTP-II and RawBT talk. Chrome on Android opens it through
// Web Serial; the printer must be paired in the phone's Bluetooth settings. Chrome remembers the printer, so
// after the first time it connects by itself.
const SPP = '00001101-0000-1000-8000-00805f9b34fb';
let port: any = null;
let portWriter: any = null;

async function connectSerial(): Promise<string> {
  const serial = (navigator as any).serial;
  if (!serial) throw new Error('no serial');
  if (port && portWriter) return 'Printer';
  const ports: any[] = await serial.getPorts();
  port = ports.find(p => p.getInfo?.().bluetoothServiceClassId === SPP) || ports[0] || null;
  if (!port) port = await serial.requestPort({ allowedBluetoothServiceClassIds: [SPP], filters: [{ bluetoothServiceClassId: SPP }] });
  let last: any = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      if (!port.writable) await port.open({ baudRate: 9600 });
      portWriter = port.writable.getWriter();
      return 'Printer';
    } catch (e) {
      last = e;
      try { await port.close(); } catch { /* not open */ }
      await new Promise(r => setTimeout(r, 700 * attempt));
    }
  }
  port = null;
  throw last || new Error('serial connection failed');
}

async function sendSerial(data: Uint8Array) {
  for (let i = 0; i < data.length; i += 512) await portWriter.write(data.slice(i, i + 512));
}


async function findWriter(server: any) {
  for (const [svc, chr] of PRINTER_SERVICES) {
    try {
      const service = await server.getPrimaryService(svc);
      try { return await service.getCharacteristic(chr); } catch { /* another characteristic of this service */ }
      const all = await service.getCharacteristics();
      const w = all.find((c: any) => c.properties.write || c.properties.writeWithoutResponse);
      if (w) return w;
    } catch { /* this printer does not have that service */ }
  }
  throw new Error('इस प्रिंटर में प्रिंट वाली Bluetooth सेवा नहीं मिली (BLE नहीं है) — पुराना तरीका (RawBT) इस्तेमाल करें');
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

// Samsung phones (S24 Ultra too) often fail the first Bluetooth connection ("Connection attempt failed",
// "GATT operation failed"): up to 3 tries, a short pause between, and a pause after connecting before asking
// the printer anything
async function open(dev: any) {
  let server: any = null;
  let last: any = null;
  for (let attempt = 1; attempt <= 3 && !server; attempt++) {
    try {
      server = dev.gatt.connected ? dev.gatt : await dev.gatt.connect();
      await wait(400);
      if (!server.connected) { server = null; throw new Error('disconnected right after connecting'); }
    } catch (e) {
      last = e;
      try { dev.gatt.disconnect(); } catch { /* not connected */ }
      await wait(700 * attempt);
    }
  }
  if (!server) throw last || new Error('connection failed');
  writer = await findWriter(server);
  device = dev;
  try { localStorage.setItem(SAVED, dev.id); } catch { /* private mode */ }
  dev.addEventListener?.('gattserverdisconnected', () => { writer = null; });
}

/** Connected to the printer: the same one again without asking when Chrome allows, else the list once */
export async function connectPrinter(): Promise<string> {
  const bt = (navigator as any).bluetooth;
  if (!bt) throw new Error('इस फ़ोन / ब्राउज़र में Bluetooth प्रिंट नहीं चलता — Android पर Chrome इस्तेमाल करें');
  if (device && writer && device.gatt.connected) return device.name || 'Printer';
  if (device) { try { await open(device); return device.name || 'Printer'; } catch { device = null; } }
  // The printer picked before, if Chrome remembers it
  try {
    const saved = localStorage.getItem(SAVED);
    if (saved && bt.getDevices) {
      const known = (await bt.getDevices()).find((d: any) => d.id === saved);
      if (known) { await open(known); return known.name || 'Printer'; }
    }
  } catch { /* ask below */ }
  const dev = await bt.requestDevice({ acceptAllDevices: true, optionalServices: PRINTER_SERVICES.map(([s]) => s) });
  await open(dev);
  return dev.name || 'Printer';
}

/** The picture as ESC/POS: reset, raster image (GS v 0), feed a little paper */
export function rasterBytes(gray: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const bytesPerRow = Math.ceil(width / 8);
  const out: number[] = [0x1b, 0x40]; // ESC @
  // In bands of 128 rows, as some printers cannot take one tall image
  for (let top = 0; top < height; top += 128) {
    const rows = Math.min(128, height - top);
    out.push(0x1d, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, rows & 0xff, rows >> 8);
    for (let y = top; y < top + rows; y++) {
      for (let bx = 0; bx < bytesPerRow; bx++) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) {
          const x = bx * 8 + bit;
          if (x < width && gray[(y * width + x) * 4] < 150) byte |= 0x80 >> bit; // dark pixel = dot
        }
        out.push(byte);
      }
    }
  }
  out.push(0x1b, 0x64, 0x06); // ESC d 6: feed 6 lines so the last line clears the tear bar
  return new Uint8Array(out);
}

/** The bill / slip HTML drawn as a black-and-white picture 384 dots wide */
async function htmlToPicture(innerHtml: string, css: string): Promise<HTMLCanvasElement> {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:420px;height:2000px;border:0;';
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>${css} body{background:#fff!important;padding:0!important;display:block!important} .bill-card{margin:0!important;box-shadow:none!important;border:0!important}</style></head><body>${innerHtml}</body></html>`);
    doc.close();
    await new Promise(r => setTimeout(r, 150));
    const card = (doc.querySelector('.bill-card') || doc.body.firstElementChild) as HTMLElement;
    const w = card.getBoundingClientRect().width || 220;
    return await toCanvas(card, { pixelRatio: DOTS / w, backgroundColor: '#ffffff', skipFonts: true, cacheBust: false });
  } finally {
    frame.remove();
  }
}

/** A Bluetooth error in plain words, with what to do */
export function explainBluetoothError(e: any): string {
  const m = String(e?.message || e || '');
  if (/cancel|chosen|User cancelled/i.test(m)) return 'प्रिंटर नहीं चुना';
  if (/Bluetooth adapter not available|adapter is off|Bluetooth is turned off/i.test(m)) return 'फ़ोन का Bluetooth बंद है — चालू करें';
  if (/permission|not allowed|NotAllowed/i.test(m)) return 'Chrome को Bluetooth / Location की अनुमति दें (Settings › Apps › Chrome › Permissions › Nearby devices)';
  if (/Failed to open serial port|serial connection failed|NetworkError: Failed to open/i.test(m)) {
    return `प्रिंटर से (Classic Bluetooth) नहीं जुड़ पाए (${m}). जाँचें: 1) फ़ोन की Bluetooth Settings में MTP-II "Paired" हो (PIN अक्सर 0000 या 1234), 2) प्रिंटर चालू हो, 3) RawBT बंद हो, फिर दोबारा दबाएँ`;
  }
  if (/Connection attempt failed|connection failed|GATT|NetworkError|disconnected/i.test(m)) {
    return `प्रिंटर से जुड़ नहीं पाए (${m}). जाँचें: 1) प्रिंटर चालू हो, 2) RawBT या कोई दूसरा ऐप उससे जुड़ा न हो — बंद करें, 3) फ़ोन की Bluetooth Settings में MTP-II "Connected" दिखे तो Disconnect करें, फिर दोबारा प्रिंट दबाएँ`;
  }
  return m;
}

/** What the printer reports (its name and Bluetooth services), to find out why printing fails */
export async function checkPrinter(): Promise<string> {
  const bt = (navigator as any).bluetooth;
  const serialLine = `Classic (serial): ${(navigator as any).serial ? 'Chrome में है' : 'Chrome में नहीं (Chrome अपडेट करें)'}${port ? ' · जुड़ा' : ''}`;
  if (!bt) return `${serialLine} · BLE: इस ब्राउज़र में नहीं`;
  const dev = device || await bt.requestDevice({ acceptAllDevices: true, optionalServices: PRINTER_SERVICES.map(([x]) => x) });
  const lines = [serialLine, `BLE नाम: ${dev.name || '(बिना नाम)'}`];
  try {
    const server = dev.gatt.connected ? dev.gatt : await dev.gatt.connect();
    await wait(400);
    lines.push('जुड़ा: हाँ');
    const services = await server.getPrimaryServices().catch(() => []);
    lines.push(`सेवाएँ: ${services.map((x: any) => x.uuid.slice(0, 8)).join(', ') || 'कोई नहीं'}`);
    try { await findWriter(server); lines.push('प्रिंट सेवा: मिली ✓'); } catch (e: any) { lines.push(`प्रिंट सेवा: नहीं मिली`); }
  } catch (e: any) {
    lines.push(`जुड़ा: नहीं — ${e?.message || e}`);
  }
  return lines.join(' · ');
}

/** Prints one bill / receipt (its card HTML and the 58mm CSS) on the Bluetooth printer: Classic (serial) first,
 *  as the MTP-II uses; BLE when Classic is not there or fails */
export async function printOnBluetooth(innerHtml: string, css: string, onStep?: (text: string) => void) {
  onStep?.('प्रिंटर से जुड़ रहे हैं...');
  let name = '';
  let via: 'serial' | 'ble' = 'ble';
  let serialError: any = null;
  if ((navigator as any).serial) {
    try { name = await connectSerial(); via = 'serial'; } catch (e: any) {
      if (/cancel|No port selected|not selected/i.test(String(e?.message || e))) throw new Error('प्रिंटर नहीं चुना');
      serialError = e;
    }
  }
  if (via === 'ble') {
    try { name = await connectPrinter(); }
    catch (e: any) { throw serialError ? new Error(`${serialError?.message || serialError} / ${e?.message || e}`) : e; }
  }
  onStep?.(`${name}: बिल बन रहा है...`);
  const pic = await htmlToPicture(innerHtml, css);
  // Exactly 384 dots wide
  const c = document.createElement('canvas');
  c.width = DOTS;
  c.height = Math.round(pic.height * (DOTS / pic.width));
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(pic, 0, 0, c.width, c.height);
  const data = rasterBytes(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
  onStep?.(`${name}: छप रहा है...`);
  if (via === 'serial') {
    try { await sendSerial(data); }
    catch (e) { try { portWriter?.releaseLock(); await port?.close(); } catch { /* */ } port = null; portWriter = null; throw e; }
    onStep?.(`✓ ${name} पर छप गया (Classic Bluetooth — अगली बार अपने आप जुड़ेगा)`);
    return;
  }
  for (let i = 0; i < data.length; i += PIECE) {
    const part = data.slice(i, i + PIECE);
    if (writer.properties.writeWithoutResponse && writer.writeValueWithoutResponse) await writer.writeValueWithoutResponse(part);
    else await writer.writeValue(part);
    if (i % (PIECE * 20) === 0) await new Promise(r => setTimeout(r, 15)); // let the printer keep up
  }
  onStep?.(`✓ ${name} पर छप गया (BLE)`);
}

/** After a BLE print: true when this Chrome cannot remember the printer (the list will come again after the app
 *  is reopened). Chrome remembers it once "Web Bluetooth new permissions backend" is switched on in chrome://flags. */
export function bleForgets(): boolean {
  const bt = typeof navigator !== 'undefined' ? (navigator as any).bluetooth : null;
  return !!device && !!bt && typeof bt.getDevices !== 'function';
}
