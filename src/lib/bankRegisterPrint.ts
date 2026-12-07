// बैंक जमा रजिस्टर: the day sheet and the full register, printed on A4 exactly as Himanshu's book.py
// ("Bank Milan — Integration Spec", 29-Nov-2026, Reports and prints, 1–2 Register layout).
// A4 portrait, margins 8 mm top, 11 mm bottom, 18 mm left and right; even page count; no agency header;
// rows 7.4 mm so receipt numbers can be written by hand; unconfirmed names small and light grey.

export type RegisterRow = {
  key: string; txn_no?: string | null; credit_date: string; amount: number;
  payer_name?: string | null; payer_mobile?: string | null; phonepe_name?: string | null; parent_key?: string | null;
  status?: string | null; customer_id?: number | null; customer_name?: string | null;
  suggest_id?: number | null; suggest_name?: string | null; note?: string | null; receipt_no?: string | null; hawker?: string | null;
  strict?: boolean;  // the suggestion passes Himanshu's strict rule: counts as पक्का in every print
  narration?: string | null;
  region_id?: number | null;
  region_name?: string | null;
  blank?: boolean;   // an empty line to write in by hand (under a Paytm credit)
};

// Order of the day sheet, chosen before printing
export type SheetOrder = 'old' | 'new' | 'amount' | 'name';
export const SHEET_ORDERS: [SheetOrder, string][] = [
  ['old', 'पुरानी तारीख पहले (बैंक क्रम)'], ['new', 'नई तारीख पहले'], ['amount', 'हर तारीख में राशि बड़ी पहले'], ['name', 'हर तारीख में नाम क्रम से']
];
// A Paytm credit carries several customers and the bank does not say who: 5 lines are left under it to write in
const PAYTM_LINES = 5;
const isPaytm = (r: RegisterRow) => !r.parent_key && /PAYTM/i.test(`${r.payer_name || ''} ${r.narration || ''}`);

// Spec, derived status: confirmed if he chose it, or the matcher's strict rule passes
export const isConfirmed = (r: RegisterRow) => r.status === 'ok' || (r.status !== 'out' && !!r.strict && !!r.suggest_id);
export const confirmedId = (r: RegisterRow) => (r.status === 'ok' ? r.customer_id : r.suggest_id) ?? null;
export const confirmedName = (r: RegisterRow) => (r.status === 'ok' ? r.customer_name : r.suggest_name) || '';

const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const dmy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const dm = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}`;
const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

// Millimetres of the page the table can use (297 - 8 top - 11 bottom, less the title line)
const ROW = 7.4, ROW_MIN = 5.4, BAND = 5.2;

function utrOf(r: RegisterRow) {
  const base = String(r.key).replace(/-\d+$/, '');
  return /^\d{12}$/.test(base) ? base.slice(-6) : (r.txn_no || base.split('_')[0] || '');
}

function nameCell(r: RegisterRow) {
  if (r.status === 'out') return `<span class="grey">डेटाबेस से बाहर${r.note ? ' — ' + esc(r.note) : ''}</span>`;
  // The customer's region in light grey after the name (no column of its own)
  const rg = r.region_id ? ` <span class="rg">· ${r.region_id}${r.region_name ? ' ' + esc(r.region_name) : ''}</span>` : '';
  if (isConfirmed(r) && confirmedId(r)) return `<span class="hn">${esc(confirmedName(r))}</span> <span class="id">#${confirmedId(r)}</span>${rg}`;
  if (r.suggest_id) return `<span class="sug">? ${esc(r.suggest_name || '')} #${r.suggest_id}${r.region_id ? ` · ${r.region_id}${r.region_name ? ' ' + esc(r.region_name) : ''}` : ''}</span>`;
  if (r.phonepe_name) return `<span class="sug">PhonePe: ${esc(r.phonepe_name)}</span>`;
  return '';
}

const incomplete = (r: RegisterRow) => r.status !== 'out' && (!isConfirmed(r) || !r.receipt_no);

function dataRow(r: RegisterRow, h: number) {
  if (r.blank) return `<tr class="paytm" style="height:${h}mm"><td></td><td></td><td>↳</td><td></td><td></td><td></td><td></td><td></td></tr>`;
  const part = !!r.parent_key;
  return `<tr class="${incomplete(r) ? 'todo' : ''}" style="height:${h}mm">
<td>${dm(r.credit_date)}</td><td>${part ? '' : esc(utrOf(r))}</td>
<td>${part ? '↳ ' : ''}${esc(r.payer_name || '')}</td><td>${esc(r.payer_mobile || '')}</td>
<td class="amt">${money(r.amount)}</td><td class="name">${nameCell(r)}</td>
<td class="rec">${esc(r.receipt_no || '')}</td><td class="hk">${esc(r.hawker || '')}</td></tr>`;
}
const bandRow = (iso: string) => `<tr class="band" style="height:${BAND}mm"><td colspan="8">${dmy(iso)}</td></tr>`;

// The bank statement's own order (date, then Txn No letter, then the number, largest first)
const txnOf = (r: RegisterRow) => { const m = /^([A-Z]*)(\d+)/.exec(String(r.txn_no || '')); return m ? [m[1], Number(m[2])] as const : ['~', 0] as const; };
// क्र. first (the PNB file's order, given by the server), then the Txn No as before
const snoCmp = (a: RegisterRow, b: RegisterRow) => ((Number((a as any).sno) || Infinity) - (Number((b as any).sno) || Infinity)) || 0;
const bankOrder = (a: RegisterRow, b: RegisterRow) =>
  a.credit_date.localeCompare(b.credit_date) || snoCmp(a, b) || txnOf(a)[0].localeCompare(txnOf(b)[0]) || txnOf(b)[1] - txnOf(a)[1] || String(a.key).localeCompare(String(b.key));

/**
 * Only the credits that come AFTER the one with this UTR (as the sheet shows it: the last 6 digits, the
 * full UTR, or the Txn No), in the bank's order; a credit's split parts go with it. Error text if the UTR
 * is not found, or fits more than one credit.
 */
export function afterUtr<T extends RegisterRow>(rows: T[], typed: string): { rows: T[]; error?: string; from?: T } {
  const u = String(typed || '').trim().toUpperCase();
  if (!u) return { rows };
  const top = rows.filter(r => !r.parent_key || !rows.some(x => x.key === r.parent_key)).sort(bankOrder);
  const hits = top.filter(r => {
    const base = String(r.key).replace(/-\d+$/, '').toUpperCase();
    return utrOf(r).toUpperCase() === u || base === u || (u.length >= 6 && base.endsWith(u)) || String(r.txn_no || '').toUpperCase() === u;
  });
  if (!hits.length) return { rows: [], error: `UTR ${typed} इन तारीखों में नहीं मिला` };
  if (hits.length > 1) return { rows: [], error: `UTR ${typed} ${hits.length} जमा से मिलता है — पूरा UTR लिखें` };
  const after = new Set(top.slice(top.indexOf(hits[0]) + 1).map(r => r.key));
  const ownerOf = (r: T) => (r.parent_key && rows.some(x => x.key === r.parent_key) ? r.parent_key : r.key);
  return { rows: rows.filter(r => after.has(ownerOf(r))), from: hits[0] };
}

// Credits grouped by day; a split part follows its own credit
function byDay(rows: RegisterRow[], newestFirst: boolean, order: SheetOrder = 'old', paytmLines = false) {
  const parts = new Map<string, RegisterRow[]>();
  for (const r of rows) if (r.parent_key) parts.set(r.parent_key, [...(parts.get(r.parent_key) || []), r]);
  const top = rows.filter(r => !r.parent_key || !rows.some(x => x.key === r.parent_key));
  // Within a day, the bank statement's own order: Txn No letter (S, T, U...), then the number, largest first
  const txn = (r: RegisterRow) => { const m = /^([A-Z]*)(\d+)/.exec(String(r.txn_no || '')); return m ? [m[1], Number(m[2])] as const : ['~', 0] as const; };
  top.sort((a, b) => a.credit_date.localeCompare(b.credit_date) || snoCmp(a, b) || txn(a)[0].localeCompare(txn(b)[0]) || txn(b)[1] - txn(a)[1] || String(a.key).localeCompare(String(b.key)));
  // Within a day: bank order, or the biggest amount first, or by name
  const nameOf = (r: RegisterRow) => String((r.status === 'ok' ? r.customer_name : r.suggest_name) || r.phonepe_name || r.payer_name || '').trim();
  if (order === 'amount') top.sort((a, b) => a.credit_date.localeCompare(b.credit_date) || Number(b.amount) - Number(a.amount));
  else if (order === 'name') top.sort((a, b) => a.credit_date.localeCompare(b.credit_date) || nameOf(a).localeCompare(nameOf(b), 'hi'));
  const days = new Map<string, RegisterRow[]>();
  for (const r of top) {
    const mine = (parts.get(r.key) || []).sort((a, b) => a.key.localeCompare(b.key));
    const blanks = paytmLines && isPaytm(r) ? Math.max(0, PAYTM_LINES - mine.length) : 0;
    const filler: RegisterRow[] = Array.from({ length: blanks }, (_, i) => ({ key: `${r.key}~${i}`, credit_date: r.credit_date, amount: 0, parent_key: r.key, blank: true }));
    days.set(r.credit_date, [...(days.get(r.credit_date) || []), r, ...mine, ...filler]);
  }
  const list = Array.from(days);
  return newestFirst ? list.reverse() : list;
}

// The क्र. is not printed (Rahul, 7 Dec 2026): it is on the screen, to choose what to print
const COLS = '<colgroup><col class="c1"><col class="c2"><col class="c3"><col class="c4"><col class="c5"><col class="c6"><col class="c7"><col class="c8"></colgroup>';
const HEAD = '<thead><tr><th>तारीख</th><th>UTR</th><th>भेजने वाला</th><th>मोबाइल</th><th>राशि ₹</th><th>ग्राहक का नाम</th><th>रसीद नं.</th><th>हॉकर</th></tr></thead>';

/** क्र. range for the day sheet: only the credits numbered from..to (both may be left empty). The numbers are
 *  the credits' क्र. in the financial year (r.sno, as Bank Milan shows them); without it, 1, 2, 3 in sheet order. */
export interface SnoRange { from?: number; to?: number }

export function registerHtml(rows: RegisterRow[], mode: 'day' | 'book', order: SheetOrder = 'old', range: SnoRange = {}): string {
  let days = byDay(rows, mode === 'book' || (mode === 'day' && order === 'new'), mode === 'day' ? order : 'old', mode === 'day');
  // क्र.: the credit's number in the financial year (from Bank Milan); else 1, 2, 3 in the order printed.
  // Split parts and blank lines go with their credit.
  const sno = new Map<string, number>();
  let n = 0;
  for (const [, list] of days) for (const r of list) if (!r.parent_key) { n++; sno.set(r.key, Number((r as any).sno) || n); }
  const highest = Math.max(0, ...Array.from(sno.values()));
  const owner = (r: RegisterRow) => sno.get(r.parent_key ? r.parent_key : r.key) || 0;
  const lo = Number(range.from) || 1, hi = Number(range.to) || Infinity;
  const ranged = lo > 1 || hi < Infinity;
  if (ranged) days = days.map(([d, list]) => [d, list.filter(r => owner(r) >= lo && owner(r) <= hi)] as [string, RegisterRow[]]).filter(([, list]) => list.length);
  const credits = days.flatMap(([, list]) => list.filter(r => !r.parent_key && !r.blank));
  const sortedDays = days.map(([d]) => d).sort();
  const first = sortedDays[0] || '', last = sortedDays[sortedDays.length - 1] || '';
  const lineCount = days.reduce((n, [, list]) => n + list.length, 0);

  // Pages are made here, not by the browser: each page is its own table with the header, rows have fixed
  // heights, so the number of pages (even, for duplex) and the blank rows are exact. A little room is kept
  // for the thin borders.
  const CAP_FIRST = 268 - 9 - 7, CAP_NEXT = 268 - 7;
  type Item = { h: number; html: string };
  const items: Item[] = [];
  let rowH = ROW;
  if (mode === 'day') {
    // Must fit on one page: rows shrink down to 5.4 mm before spilling
    const fixed = days.length * BAND;
    if (lineCount * ROW + fixed > CAP_FIRST) rowH = Math.max(ROW_MIN, Math.floor(((CAP_FIRST - fixed) / lineCount) * 10) / 10);
  }
  const blank = (h: number): Item => ({ h, html: `<tr style="height:${h}mm"><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>` });
  const paginate = (list: Item[]) => {
    const pages: Item[][] = [[]];
    let left = CAP_FIRST;
    for (const it of list) {
      if (it.h > left + 0.01) { pages.push([]); left = CAP_NEXT; }
      pages[pages.length - 1].push(it);
      left -= it.h;
    }
    return { pages, left };
  };
  let fillAt = 0;
  days.forEach(([d, list], i) => {
    items.push({ h: BAND, html: bandRow(d) });
    for (const r of list) items.push({ h: rowH, html: dataRow(r, rowH) });
    if (mode === 'book' && i === 0) fillAt = items.length;      // book: blanks right after the latest day
  });
  // Day sheet: blanks at the end; newest-first order puts them at the top, to write newer credits above
  if (mode === 'day') fillAt = order === 'new' ? 0 : items.length;
  const { left } = paginate(items);
  const blanks = Math.max(0, Math.floor((left + 0.001) / rowH));
  items.splice(fillAt, 0, ...Array.from({ length: blanks }, () => blank(rowH)));
  const { pages } = paginate(items);
  // Duplex: an even number of pages, the last one blank when needed
  const evenPage = mode === 'book' && pages.length % 2 === 1;
  const title = `बैंक जमा रजिस्टर — ${first ? dmy(first) : ''} से ${last ? dmy(last) : ''}${ranged ? ` · क्र. ${lo}–${hi === Infinity ? highest : Math.min(hi, highest)}` : ''}`;

  return `<!doctype html><html lang="hi"><head><meta charset="utf-8"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;700&family=Noto+Sans:ital,wght@0,400;0,700;1,400&display=swap" rel="stylesheet">
<style>
  @page { size: A4 portrait; margin: 8mm 18mm 11mm 18mm; @bottom-center { content: "पेज " counter(page); font: 9pt 'Noto Sans Devanagari', sans-serif; } }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { font-family: 'Noto Sans', 'Noto Sans Devanagari', sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1 { font: 700 13pt 'Noto Sans Devanagari', 'Noto Sans', sans-serif; margin: 0 0 2mm; height: 7mm; }
  h1 small { font-weight: 400; font-size: 7pt; color: #555; margin-left: 4mm; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 8.3pt; }
  thead { display: table-header-group; }
  th { background: #1F4E78; color: #fff; text-align: left; font: 700 8pt 'Noto Sans Devanagari', sans-serif; padding: 1mm; height: 7mm; border: 0.2mm solid #888; }
  td { border: 0.2mm solid #999; padding: 0 1mm; vertical-align: middle; overflow: hidden; white-space: nowrap; text-overflow: clip; max-height: 7.4mm; }
  tr > td { line-height: 1.1; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  tr.todo td { background: #fff9d9; }
  tr.band td { background: #E6EEF7; font-weight: 700; font-size: 7.5pt; }
  td.amt { text-align: right; }
  td.name { vertical-align: top; padding-top: 0.6mm; font-family: 'Noto Sans Devanagari', 'Noto Sans', sans-serif; white-space: nowrap; text-overflow: ellipsis; line-height: 1.15; }
  td.rec { font-weight: 700; font-size: 10pt; }
  .hn { font-size: 9.5pt; }
  .id { color: #777; font-size: 8pt; }
  .rg { color: #9a9a9a; font-size: 7.5pt; }
  .sug { font-size: 6.2pt; color: #aaa; font-style: italic; }
  .grey { color: #888; font-size: 7.5pt; }
  table.brk { break-after: page; }
  .blankpage { height: 5mm; }
  thead tr { height: 7mm; }
  th { height: auto; padding: 0 1mm; }
  col.c1 { width: 6% } col.c2 { width: 7% } col.c3 { width: 10.5% } col.c4 { width: 11% } col.c5 { width: 5.5% }
  col.c6 { width: 40% } col.c7 { width: 13.5% } col.c8 { width: 6.5% }
</style></head><body>
<h1>${esc(title)} <small>हल्के “?” वाले नाम पक्के नहीं · ${credits.length} जमा, ₹${money(credits.reduce((s, r) => s + Number(r.amount), 0))}</small></h1>
${pages.map((pg, i) => `<table class="${i < pages.length - 1 || evenPage ? 'brk' : ''}">${COLS}${HEAD}<tbody>${pg.map(it => it.html).join('')}</tbody></table>`).join('')}${evenPage ? '<div class="blankpage">&nbsp;</div>' : ''}
</body></html>`;
}

// Opens the register in its own window and prints it once the Hindi font has loaded
export function printRegister(rows: RegisterRow[], mode: 'day' | 'book', order: SheetOrder = 'old', range: SnoRange = {}) {
  const html = registerHtml(rows, mode, order, range).replace('</body>', `<script>
  window.onload = function () {
    var go = function () { setTimeout(function () { window.focus(); window.print(); }, 300); };
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(go); else go();
  };
</script></body>`);
  const win = window.open('', '_blank');
  if (!win) { alert('प्रिंट विंडो नहीं खुली — ब्राउज़र में pop-up की अनुमति दें'); return; }
  win.document.open();
  win.document.write(html);
  win.document.close();
}
