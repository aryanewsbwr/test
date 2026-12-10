// Any statement file to rows of cells, for the Bank Milan uploads (PNB, PhonePe, Paytm, Google Pay), 10 Dec 2026:
// CSV / TXT (comma, tab or semicolon), Excel .xlsx, an "Excel" .xls that is really an HTML table, and PDF (read on the
// server, rows rebuilt from where the words sit). The rows then go to the same readers that find columns by heading.
import { parseCsv, rowsToCsv } from './bankMilan';
import { htmlTableRows, readXlsx } from './xlsxRead';

export type StatementKind = 'csv' | 'excel' | 'pdf';

const toBase64 = (bytes: Uint8Array) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...Array.from(bytes.subarray(i, i + 0x8000)));
  return btoa(bin);
};

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  const utf8 = new TextDecoder('utf-8').decode(bytes);
  // Not UTF-8 (an old Windows file): read as Windows-1252 so ₹ and names are not lost
  return utf8.includes('�') ? new TextDecoder('windows-1252').decode(bytes) : utf8;
}

/** Text with commas, tabs or semicolons between the cells */
export function textRows(text: string): string[][] {
  const t = text.replace(/^﻿/, '');
  const sample = t.split(/\r?\n/).slice(0, 30).join('\n');
  const count = (ch: string) => sample.split(ch).length - 1;
  const commas = count(','), tabs = count('\t'), semis = count(';');
  if (tabs > commas && tabs >= semis) return t.split(/\r?\n/).map(l => l.split('\t').map(c => c.replace(/^"(.*)"$/, '$1').trim()));
  if (semis > commas * 2) return parseCsv(t.replace(/;/g, ','));
  return parseCsv(t);
}

/** The rows of a statement file, whatever its format */
export async function statementRows(file: File): Promise<{ rows: string[][]; kind: StatementKind }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) throw new Error('फाइल खाली है');
  const head = String.fromCharCode(...Array.from(bytes.subarray(0, 8)));
  if (head.startsWith('%PDF')) {
    if (bytes.length > 6_000_000) throw new Error('PDF बहुत बड़ी है (6 MB से ज़्यादा) — कम तारीखों का स्टेटमेंट डाउनलोड करें');
    const res = await fetch('/api/bank-milan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'pdf_rows', pdf_base64: toBase64(bytes) }) });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || 'PDF नहीं पढ़ी गई');
    return { rows: out.rows || [], kind: 'pdf' };
  }
  if (head.startsWith('PK')) return { rows: await readXlsx(bytes), kind: 'excel' };
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0)
    throw new Error('यह पुरानी Excel (.xls) फाइल है — इसे Excel में खोलकर "Save As → Excel Workbook (.xlsx)" या "CSV" करें, फिर डालें।');
  const text = decodeText(bytes);
  if (/<table\b/i.test(text.slice(0, 200000))) return { rows: htmlTableRows(text), kind: 'excel' };
  return { rows: textRows(text), kind: 'csv' };
}

/** The statement as CSV text (for the readers that take text) */
export async function statementCsv(file: File): Promise<{ csv: string; kind: StatementKind }> {
  const { rows, kind } = await statementRows(file);
  return { csv: rowsToCsv(rows), kind };
}

export const STATEMENT_ACCEPT = '.csv,.txt,.xls,.xlsx,.pdf,text/csv,text/plain,application/pdf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
