import { cleanOrTransliterateHindi } from '@/lib/transliteration';
import { isDue, dueTotal, byPriority, byRegionThenPriority } from '@/lib/dueRule';

// The due list as it is printed for a region, in two layouts chosen before printing (Detail / Short).
// Short: one line per customer who owes (Amt | name - mobile, two columns), in
// priority order, so the collector can walk the route. Opened in its own window so only the list prints,
// not the screen around it.

function esc(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export interface DueListOptions {
  regionName: string;
  regionId?: string | number;
  // Region shown on each line when the list covers all regions
  showRegion?: boolean;
  // Detail: the old list (Amt, Customer, Address, one column); Short: 'Amt | name - mobile', two columns
  layout?: 'detail' | 'short';
}

function shortHtml(rows: any[], opts: DueListOptions, today = new Date()): string {
  // All regions: region by region, each in priority order; one region: priority order
  const due = rows.filter(c => isDue(c.final_balance)).sort(opts.showRegion ? byRegionThenPriority : byPriority);
  const date = `${String(today.getDate()).padStart(2, '0')}/${String(today.getMonth() + 1).padStart(2, '0')}/${today.getFullYear()}`;

  // One line per customer: "145 | नाम - 9461203345" (Rahul, 8 Dec 2026), two columns a page, like the
  // region's paper sheet. The number is the customer's first mobile (from Phone, else from the address).
  const mobileOf = (c: any) => {
    const m = /(?:^|\D)([6-9]\d{9})(?!\d)/.exec(String(c.phone || '')) || /(?:^|\D)([6-9]\d{9})(?!\d)/.exec(String(c.address || ''))
      || /(?:^|\D)(\d{6,11})(?!\d)/.exec(String(c.phone || ''));
    return m ? m[1] : '';
  };
  const line = (c: any) => {
    const english = String(c.name || '').trim();
    const hindi = c.name_hindi ? cleanOrTransliterateHindi(c.name_hindi, english) : '';
    // The last word of the English name (2III, NN, Automobiles) helps tell similar names apart
    const tag = hindi ? english.split(/\s+/).pop() || '' : '';
    const mobile = mobileOf(c);
    return `<div class="row"><span class="amt">${Math.round(Number(c.final_balance))}</span><span class="who"><span class="name">${esc(hindi || english)}</span>${tag ? ` <span class="tag">${esc(tag)}</span>` : ''}${mobile ? ` <span class="mob">- ${esc(mobile)}</span>` : ''}</span></div>`;
  };

  // Each region is its own block, starting on a new page, with its own header and total
  const groups: { name: string; rows: any[] }[] = [];
  for (const c of due) {
    const name = opts.showRegion ? String(c.region_name || '-') : opts.regionName;
    if (!groups.length || groups[groups.length - 1].name !== name) groups.push({ name, rows: [] });
    groups[groups.length - 1].rows.push(c);
  }
  if (!groups.length) groups.push({ name: opts.regionName, rows: [] });
  // The region name once at the top of the region's first page, the total once after its last customer. The date (top
  // left) and page number (top right) are in the page margin of every page.
  const block = (g: { name: string; rows: any[] }) => `
  <div class="region-block">
  <div class="head"><span class="region">${esc(g.name)}</span></div>
  <div class="cols">${g.rows.map(line).join('') || '<div class="row"><span class="who">कोई बकाया नहीं</span></div>'}</div>
  <div class="sum">कुल बकाया ${dueTotal(g.rows.map(c => c.final_balance))} <span>(${g.rows.length} ग्राहक)</span></div>
  </div>`;
  const grand = groups.length > 1
    ? `<div class="grand">सभी क्षेत्र: ${groups.length} क्षेत्र, ${due.length} ग्राहक, कुल बकाया ${dueTotal(due.map(c => c.final_balance))}</div>`
    : '';

  return `<!doctype html>
<html lang="hi"><head><meta charset="utf-8">
<title>बकाया सूची - ${esc(opts.regionName)} - ${date.replace(/\//g, '-')}</title>
<style>
  /* Every page: the date top left and the page number top right, in the page margin */
  @page { size: A4; margin: 11mm 14mm 6mm;
    @top-left { content: "${date}"; font-family: Arial, sans-serif; font-size: 12px; font-weight: 700; vertical-align: bottom; }
    @top-right { content: "पेज " counter(page) " / " counter(pages); font-family: 'Mangal', 'Nirmala UI', Arial, sans-serif; font-size: 12px; font-weight: 700; vertical-align: bottom; } }
  body { font-family: 'Mangal', 'Nirmala UI', 'Noto Sans Devanagari', Arial, sans-serif; color: #000; margin: 0; }
  /* The region name once, big and in the middle, at the top of the region's first page only */
  .head { text-align: center; border-bottom: 2px solid #000; padding-bottom: 2px; }
  .head .region { font-size: 36px; font-weight: 900; line-height: 1; }
  /* The total once, after the last customer */
  .sum { border-top: 2px solid #000; margin-top: 2px; padding: 3px 4px; font-size: 15px; font-weight: 800; break-inside: avoid; }
  .sum span { font-size: 13px; }
  /* Two columns: down the left, then down the right, then the next page */
  .cols { column-count: 2; column-gap: 0; column-rule: 1.5px solid #000; margin-top: 2px; }
  .row { display: flex; align-items: center; break-inside: avoid; border-bottom: 1px solid #999; padding: 1.5px 4px; font-size: 13.5px; line-height: 1.3; white-space: nowrap; overflow: hidden; }
  .row .amt { flex: 0 0 44px; text-align: right; font-weight: 800; font-size: 14px; padding-right: 5px; margin-right: 5px; border-right: 1.5px solid #000; }
  .row .who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  /* About half as bold: the Hindi font has only normal and bold, so normal with a thin outline */
  .name { font-weight: 400; -webkit-text-stroke: 0.3px #000; }
  .tag { font-size: 10px; }
  .mob { font-family: Arial, sans-serif; font-size: 12.5px; font-weight: 700; }
  /* A new region always starts on a new page */
  .region-block + .region-block { break-before: page; page-break-before: always; }
  .grand { font-size: 16px; font-weight: 800; padding: 6px; border: 2px solid #000; }
</style></head>
<body>
${groups.map(block).join('')}
  ${grand}
  <script>window.onload = function () { setTimeout(function () { window.focus(); window.print(); }, 300); };</script>
</body></html>`;
}

// The old list, as it was before 8 Dec 2026: Amt, Customer, Address in one column
function detailHtml(rows: any[], opts: DueListOptions, today = new Date()): string {
  // All regions: region by region, each in priority order; one region: priority order
  const due = rows.filter(c => isDue(c.final_balance)).sort(opts.showRegion ? byRegionThenPriority : byPriority);
  const date = `${String(today.getDate()).padStart(2, '0')}/${String(today.getMonth() + 1).padStart(2, '0')}/${today.getFullYear()}`;

  const line = (c: any) => {
    const english = String(c.name || '').trim();
    const hindi = c.name_hindi ? cleanOrTransliterateHindi(c.name_hindi, english) : '';
    // The last word of the English name (2III, NN, Automobiles) helps tell similar names apart
    const tag = hindi ? english.split(/\s+/).pop() || '' : '';
    const address = cleanOrTransliterateHindi(c.address || '', '');
    return `<tr>
      <td class="amt">${Math.round(Number(c.final_balance))}</td>
      <td class="name">${esc(hindi || english)}${tag ? ` <span class="tag">${esc(tag)}</span>` : ''}</td>
      <td class="addr">${esc(address)}</td>
    </tr>`;
  };

  // Each region is its own block, starting on a new page, with its own header and total
  const groups: { name: string; rows: any[] }[] = [];
  for (const c of due) {
    const name = opts.showRegion ? String(c.region_name || '-') : opts.regionName;
    if (!groups.length || groups[groups.length - 1].name !== name) groups.push({ name, rows: [] });
    groups[groups.length - 1].rows.push(c);
  }
  if (!groups.length) groups.push({ name: opts.regionName, rows: [] });
  // The big region name once, at the top of the region's first page; later pages repeat only the column
  // headings. The date (top left) and page number (top right) are in the page margin of every page.
  const block = (g: { name: string; rows: any[] }) => `
  <div class="region-block">
  <div class="head"><div class="region">${esc(g.name)}</div></div>
  <table><colgroup><col style="width:70px"><col><col style="width:40%"></colgroup>
    <thead>
      <tr><th class="amt">Amt.</th><th>Customer</th><th>Address</th></tr>
    </thead>
    <tbody>${g.rows.map(line).join('') || '<tr><td colspan="3" style="text-align:center">कोई बकाया नहीं</td></tr>'}
      <tr class="total"><td class="amt">${dueTotal(g.rows.map(c => c.final_balance))}</td><td colspan="2">कुल बकाया (${g.rows.length} ग्राहक)</td></tr>
    </tbody>
  </table>
  </div>`;
  const grand = groups.length > 1
    ? `<div class="grand">सभी क्षेत्र: ${groups.length} क्षेत्र, ${due.length} ग्राहक, कुल बकाया ${dueTotal(due.map(c => c.final_balance))}</div>`
    : '';

  return `<!doctype html>
<html lang="hi"><head><meta charset="utf-8">
<title>बकाया सूची - ${esc(opts.regionName)} - ${date.replace(/\//g, '-')}</title>
<style>
  /* Every page: the date top left and the page number top right, in the page margin */
  @page { size: A4; margin: 11mm 14mm 6mm;
    @top-left { content: "${date}"; font-family: Arial, sans-serif; font-size: 12px; font-weight: 700; vertical-align: bottom; }
    @top-right { content: "पेज " counter(page) " / " counter(pages); font-family: 'Mangal', 'Nirmala UI', Arial, sans-serif; font-size: 12px; font-weight: 700; vertical-align: bottom; } }
  body { font-family: 'Mangal', 'Nirmala UI', 'Noto Sans Devanagari', Arial, sans-serif; color: #000; margin: 0; }
  .head { text-align: center; border-bottom: 2px solid #000; padding-bottom: 2px; }
  .head .region { font-size: 30px; font-weight: 900; line-height: 1; }
  table { width: 100%; border-collapse: collapse; margin-top: 4px; table-layout: fixed; }
  thead th { font-size: 13px; text-align: left; border-bottom: 1.5px solid #000; padding: 4px 6px; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  /* Tight rows (about 6.5 mm) so 38-40 customers fit on a page; long text stays on one line */
  td { border-bottom: 1px solid #999; padding: 2px 6px; font-size: 14px; line-height: 1.3; vertical-align: middle; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* About half as bold as before: the Hindi font has only normal and bold, so normal with a thin outline */
  .name { font-weight: 400; -webkit-text-stroke: 0.3px #000; }
  .tag { font-size: 10px; font-weight: 400; }
  .addr { font-size: 12.5px; width: 40%; }
  .amt { width: 70px; text-align: right; font-weight: 800; font-size: 15px; }
  th.amt { text-align: right; }
  /* The total once, after the last customer, not repeated on every page */
  tr.total td { border-top: 2px solid #000; border-bottom: none; font-weight: 800; font-size: 15px; }
  /* A new region always starts on a new page */
  .region-block + .region-block { break-before: page; page-break-before: always; }
  .grand { font-size: 16px; font-weight: 800; padding: 6px; border: 2px solid #000; }
</style></head>
<body>
${groups.map(block).join('')}
  ${grand}
  <script>window.onload = function () { setTimeout(function () { window.focus(); window.print(); }, 300); };</script>
</body></html>`;
}

export function dueListHtml(rows: any[], opts: DueListOptions, today = new Date()): string {
  return opts.layout === 'detail' ? detailHtml(rows, opts, today) : shortHtml(rows, opts, today);
}

// Opens the list in its own window and prints it
export function printDueList(rows: any[], opts: DueListOptions): void {
  const html = dueListHtml(rows, opts);
  const win = window.open('', '_blank');
  if (win) {
    win.document.open();
    win.document.write(html);
    win.document.close();
    return;
  }
  // A blocked pop-up: print from a hidden frame instead
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:210mm;height:297mm';
  document.body.appendChild(frame);
  const doc = frame.contentDocument || frame.contentWindow?.document;
  if (!doc) return;
  doc.open();
  doc.write(html.replace(/<script>[\s\S]*?<\/script>/, ''));
  doc.close();
  setTimeout(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 2000);
  }, 500);
}
