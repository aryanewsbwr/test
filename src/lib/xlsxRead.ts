// Small spreadsheet readers for the Bank Milan uploads (10 Dec 2026), with no extra package:
//  - .xlsx (a zip of XML files): unzipped with the browser's DecompressionStream, every sheet's rows as text
//  - "Excel" files that are really an HTML table (many bank downloads named .xls are)
// Dates come out as dd/mm/yyyy. An old binary .xls cannot be read here; the caller tells the user to save it as .xlsx or CSV.

type Files = (name: string) => Promise<Uint8Array | null>;

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const ds = new (globalThis as any).DecompressionStream('deflate-raw');
  const out = new Response(new Blob([data as BlobPart]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}

/** The files of a zip, read when asked for */
export function unzip(buf: Uint8Array): { names: string[]; get: Files } {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (u32(buf, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('zip नहीं पढ़ी गई');
  const count = u16(buf, eocd + 10);
  let p = u32(buf, eocd + 16);
  const entries = new Map<string, { method: number; size: number; local: number }>();
  for (let n = 0; n < count && u32(buf, p) === 0x02014b50; n++) {
    const method = u16(buf, p + 10), size = u32(buf, p + 20);
    const nameLen = u16(buf, p + 28), extra = u16(buf, p + 30), comment = u16(buf, p + 32);
    const local = u32(buf, p + 42);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { method, size, local });
    p += 46 + nameLen + extra + comment;
  }
  const get: Files = async name => {
    const e = entries.get(name);
    if (!e) return null;
    const start = e.local + 30 + u16(buf, e.local + 26) + u16(buf, e.local + 28);
    const data = buf.subarray(start, start + e.size);
    if (e.method === 0) return data;
    if (e.method === 8) return inflateRaw(data);
    throw new Error('zip का यह तरीका नहीं पढ़ा जाता');
  };
  return { names: Array.from(entries.keys()), get };
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decodeXml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m);
const attr = (attrs: string, name: string) => attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? '';

// Number formats that are dates: the built-in ones, or a format with d / m / y (not only a time)
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const isDateCode = (code: string) => /[dy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
const two = (n: number) => String(n).padStart(2, '0');
export function serialToDmy(serial: number, date1904 = false): string {
  const ms = Math.round((serial + (date1904 ? 1462 : 0)) * 86400) * 1000 + Date.UTC(1899, 11, 30);
  const d = new Date(ms);
  return `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}

const colNo = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+$/, '').toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
const text = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : '');

/** Every sheet's rows (sheets one after the other), as text */
export async function readXlsx(buf: Uint8Array): Promise<string[][]> {
  const zip = unzip(buf);
  const shared = Array.from(text(await zip.get('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g))
    .map(m => decodeXml(Array.from(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)).map(t => t[1]).join('')));
  const styles = text(await zip.get('xl/styles.xml'));
  const codes = new Map<number, string>(Array.from(styles.matchAll(/<numFmt\b([^>]*)\/?>/g)).map(m => [Number(attr(m[1], 'numFmtId')), decodeXml(attr(m[1], 'formatCode'))]));
  const xfs = Array.from((styles.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] || '').matchAll(/<xf\b([^>]*)/g)).map(m => Number(attr(m[1], 'numFmtId')) || 0);
  const isDateStyle = (s: number) => { const id = xfs[s]; if (id === undefined) return false; return DATE_IDS.has(id) || (codes.has(id) && isDateCode(codes.get(id)!)); };
  const date1904 = /date1904="(1|true)"/.test(text(await zip.get('xl/workbook.xml')));

  const sheets = zip.names.filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  const out: string[][] = [];
  for (const name of sheets) {
    const xml = text(await zip.get(name));
    for (const rm of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const row: string[] = [];
      let next = 0;
      for (const cm of (rm[1] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const a = cm[1], body = cm[2] || '';
        const ref = attr(a, 'r');
        const at = ref ? colNo(ref) : next;
        next = at + 1;
        const t = attr(a, 't');
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let val = '';
        if (t === 's') val = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') val = decodeXml(Array.from(body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)).map(x => x[1]).join(''));
        else if (v !== undefined) {
          val = decodeXml(v);
          if ((t === '' || t === 'n') && isDateStyle(Number(attr(a, 's')) || 0) && Number.isFinite(Number(val))) val = serialToDmy(Number(val), date1904);
          else if (t === 'd') val = /^(\d{4})-(\d{2})-(\d{2})/.test(val) ? val.replace(/^(\d{4})-(\d{2})-(\d{2}).*/, '$3/$2/$1') : val;
        }
        while (row.length < at) row.push('');
        row[at] = val.replace(/\s+/g, ' ').trim();
      }
      out.push(row);
    }
  }
  return out;
}

/** The rows of every HTML table in the text (cells' tags removed) */
export function htmlTableRows(html: string): string[][] {
  const out: string[][] = [];
  for (const tr of html.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/table>|$)/gi)) {
    const cells = Array.from(tr[1].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)(?=<t[dh]\b|<\/tr>|$)/gi)).flatMap(c => {
      const v = decodeXml(c[2].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
      const span = Math.min(Number(attr(c[1], 'colspan')) || 1, 50);
      return [v, ...Array(span - 1).fill('')];
    });
    if (cells.length) out.push(cells);
  }
  return out;
}
