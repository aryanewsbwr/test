// Region / हॉकर वार UPI सूची: Himanshu's final.py sheets ("Bank Milan — Integration Spec", 29-Nov-2026, Reports 7).
// One window with his five views, switched with buttons at the top: सारांश (count and ₹ per region and per
// hawker) · Region वार UPI सूची · Region वार (तारीख से) · हॉकर वार (तारीख से) · हॉकर → Region → तारीख.
// A4, fitted to the width, the header row repeated on every page; "⚠" = the customer also has another receipt since 20-10.

import { isConfirmed, confirmedId, confirmedName, type RegisterRow } from './bankRegisterPrint';
import { HAWKER_CODES } from './bankMilan';

export type SinceReceipt = { no: string; day: string; amount: number; by: string; month: string };
type Line = {
  key: string; day: string; amount: number; cid: number; name: string; sure: boolean; region: string; regionNo: number;
  receipt: string; hawker: string; others: SinceReceipt[]; hw: string;
};

const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const dm = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}`;
const hawkerName = (code: string) => (code ? HAWKER_CODES[code.toLowerCase()] || code : 'ऑफिस (हॉकर तय नहीं)');

// opts: the dates the list covers (as chosen in Bank Milan), and one region only when regionNo is given
export function regionsHtml(rows: RegisterRow[], receipts: Record<string, SinceReceipt[]>, regionOf: (cid: number) => { no: number; name: string }, todayIso: string,
  usual: Record<string, string> = {}, regionUsual: Record<string, string> = {}, opts: { from?: string; to?: string; regionNo?: number } = {}): string {
  // His rule for the हॉकर a payment belongs to (final.py): who usually collects from the customer (not the
  // shop), else the credit's own hawker if not the shop, else who usually collects in the region, else the office
  const OFFICE = 'ऑफिस (हॉकर तय नहीं)';
  const hawkerFor = (cid: number, code: string, reg: number) => {
    if (usual[cid]) return usual[cid];
    const own = code && code !== 'duka' ? HAWKER_CODES[code] || code : '';
    if (own) return own;
    return regionUsual[reg] || OFFICE;
  };
  // Every credit (or split part) that has its customer, confirmed or suggested ("?")
  const lines: Line[] = [];
  const hasParts = new Set(rows.filter(r => r.parent_key).map(r => r.parent_key));
  for (const r of rows) {
    if (r.status === 'out' || hasParts.has(r.key)) continue;
    const sure = isConfirmed(r);
    const cid = Number(sure ? confirmedId(r) : r.suggest_id) || 0;
    if (!cid) continue;
    if (opts.from && r.credit_date < opts.from) continue;
    if (opts.to && r.credit_date > opts.to) continue;
    const rg = regionOf(cid);
    // One region chosen: everything (summary, hawker views) is about that region only
    if (opts.regionNo && rg.no !== opts.regionNo) continue;
    const receipt = String(r.receipt_no || '').trim();
    lines.push({
      key: r.key, day: r.credit_date, amount: Number(r.amount), cid, name: sure ? confirmedName(r) : (r.suggest_name || ''), sure,
      region: rg.name, regionNo: rg.no, receipt, hawker: String(r.hawker || '').toLowerCase(),
      others: (receipts[cid] || []).filter(x => x.no !== receipt),
      hw: hawkerFor(cid, String(r.hawker || '').toLowerCase(), rg.no)
    });
  }
  const other = (l: Line) => l.others.map(o => `${esc(o.no)} ${esc(o.by)} ${dm(o.day)} ₹${money(o.amount)} (${esc(o.month)})`).join('<br>');
  const recCell = (l: Line) => (l.receipt ? `${esc(l.receipt)} (${esc(hawkerName(l.hawker))})` : '<span class="miss">रसीद बाकी</span>');
  const nameCell = (l: Line) => `${l.sure ? '' : '? '}${esc(l.name)}`;
  const stats = (list: Line[]) => ({ n: list.length, amt: list.reduce((s, l) => s + l.amount, 0), done: list.filter(l => l.receipt).length, warn: list.filter(l => l.others.length).length });
  const group = <K,>(list: Line[], key: (l: Line) => K) => { const m = new Map<K, Line[]>(); for (const l of list) m.set(key(l), [...(m.get(key(l)) || []), l]); return m; };
  const byDate = (a: Line, b: Line) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name, 'hi');
  const byName = (a: Line, b: Line) => a.name.localeCompare(b.name, 'hi') || a.day.localeCompare(b.day);
  const regions = Array.from(group(lines, l => l.regionNo)).sort((a, b) => a[0] - b[0]);
  const hawkerOrder = ['Salam', 'Paras', 'Jagdish', 'Nemi Nath Ji', 'PawanKaluDada'];
  const hawkers = Array.from(group(lines, l => l.hw)).sort((a, b) => {
    const i = hawkerOrder.indexOf(a[0]), j = hawkerOrder.indexOf(b[0]);
    const ai = a[0] === OFFICE ? 999 : i < 0 ? 99 : i, bj = b[0] === OFFICE ? 999 : j < 0 ? 99 : j;
    return ai - bj || String(a[0]).localeCompare(String(b[0]));
  });

  // 1 सारांश
  const sumRow = (label: string, name: string, list: Line[]) => { const s = stats(list); return `<tr><td>${esc(label)}</td><td>${esc(name)}</td><td class="r">${s.n}</td><td class="r">${money(s.amt)}</td><td class="r">${s.done}</td><td class="r">${s.n - s.done}</td><td class="r">${s.warn}</td></tr>`; };
  const all = stats(lines);
  const summary = `<table><thead><tr><th>Region</th><th>नाम</th><th>UPI भुगतान</th><th>राशि ₹</th><th>रसीद कटी</th><th>रसीद बाकी</th><th>⚠ दूसरी रसीद भी</th></tr></thead><tbody>
${regions.map(([no, list]) => sumRow(String(no || ''), list[0].region || '(Region नहीं)', list)).join('')}
<tr class="tot"><td>कुल</td><td></td><td class="r">${all.n}</td><td class="r">${money(all.amt)}</td><td class="r">${all.done}</td><td class="r">${all.n - all.done}</td><td class="r">${all.warn}</td></tr>
</tbody></table>
<table style="margin-top:5mm"><thead><tr><th>हॉकर</th><th></th><th>UPI भुगतान</th><th>राशि ₹</th><th>रसीद कटी</th><th>रसीद बाकी</th><th>⚠ दूसरी रसीद भी</th></tr></thead><tbody>
${hawkers.map(([hw, list]) => sumRow(hw, '', list)).join('')}</tbody></table>`;

  // 2 and 3: Region वार (by name / by date)
  const regionView = (sorter: (a: Line, b: Line) => number) => regions.map(([no, list]) => {
    const s = stats(list);
    return `<div class="block"><h2>Region ${esc(no || '')} ${esc(list[0].region)} — UPI भुगतान: ${s.n}, कुल ₹${money(s.amt)}, रसीद बाकी: ${s.n - s.done}</h2>
<table><colgroup><col style="width:5%"><col style="width:33%"><col style="width:8%"><col style="width:8%"><col style="width:8%"><col style="width:16%"><col style="width:22%"></colgroup>
<thead><tr><th>क्र.</th><th>ग्राहक का नाम</th><th>ID</th><th>UPI तारीख</th><th>राशि ₹</th><th>रसीद (हॉकर)</th><th>⚠ हॉकर ने भी रसीद काटी?</th></tr></thead><tbody>
${[...list].sort(sorter).map((l, i) => `<tr><td>${i + 1}</td><td class="hn">${nameCell(l)}</td><td>${l.cid}</td><td>${dm(l.day)}</td><td class="r">${money(l.amount)}</td><td>${recCell(l)}</td><td class="warn">${other(l)}</td></tr>`).join('')}
</tbody></table></div>`;
  }).join('');

  // 4: हॉकर वार (by date)
  const hawkerTable = (list: Line[], withRegion: boolean) => `<table><colgroup><col style="width:5%"><col style="width:7%"><col style="width:${withRegion ? 27 : 35}%"><col style="width:7%">${withRegion ? '<col style="width:10%">' : ''}<col style="width:7%"><col style="width:15%"><col style="width:22%"></colgroup>
<thead><tr><th>क्र.</th><th>UPI तारीख</th><th>ग्राहक का नाम</th><th>ID</th>${withRegion ? '<th>Region</th>' : ''}<th>राशि ₹</th><th>रसीद (हॉकर)</th><th>⚠ दूसरी रसीद भी?</th></tr></thead><tbody>
${[...list].sort(byDate).map((l, i) => `<tr><td>${i + 1}</td><td>${dm(l.day)}</td><td class="hn">${nameCell(l)}</td><td>${l.cid}</td>${withRegion ? `<td>${l.regionNo || ''} ${esc(l.region)}</td>` : ''}<td class="r">${money(l.amount)}</td><td>${recCell(l)}</td><td class="warn">${other(l)}</td></tr>`).join('')}
</tbody></table>`;
  const hawkerHead = (hw: string, list: Line[]) => { const s = stats(list); return `हॉकर: ${esc(hw)} — UPI भुगतान: ${s.n}, कुल ₹${money(s.amt)}, रसीद बाकी: ${s.n - s.done}`; };
  const hawkerView = hawkers.map(([code, list]) => `<div class="block"><h2>${hawkerHead(code, list)}</h2>${hawkerTable(list, true)}</div>`).join('');

  // 5: हॉकर → Region → तारीख
  const nested = hawkers.map(([code, list]) => `<div class="block"><h2>${hawkerHead(code, list)}</h2>${
    Array.from(group(list, l => l.regionNo)).sort((a, b) => a[0] - b[0]).map(([no, rl]) => {
      const s = stats(rl);
      return `<h3>Region ${no || ''} ${esc(rl[0].region)} — ${s.n} भुगतान, ₹${money(s.amt)}, रसीद बाकी: ${s.n - s.done}</h3>${hawkerTable(rl, false)}`;
    }).join('')}</div>`).join('');

  const d = `${todayIso.slice(8, 10)}-${todayIso.slice(5, 7)}-${todayIso.slice(0, 4)}`;
  const dmyOf = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
  const period = `${opts.from ? dmyOf(opts.from) : '27-10-2026'} से ${opts.to ? dmyOf(opts.to) : d}`;
  const regionTitle = opts.regionNo ? ` · Region ${opts.regionNo} ${lines[0]?.region || ''}` : '';
  const views: [string, string][] = [
    ['सारांश', summary], ['Region वार UPI सूची', regionView(byName)], ['Region वार (तारीख से)', regionView(byDate)],
    ['हॉकर वार (तारीख से)', hawkerView], ['हॉकर → Region → तारीख', nested]
  ];
  return `<!doctype html><html lang="hi"><head><meta charset="utf-8"><title>Region हॉकर UPI सूची ${d}</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;700&family=Noto+Sans:wght@400;700&display=swap" rel="stylesheet">
<style>
  @page { size: A4 portrait; margin: 9mm 9mm 11mm 9mm; @bottom-right { content: "पेज " counter(page) " / " counter(pages); font: 8pt 'Noto Sans Devanagari', sans-serif; } }
  body { margin: 0; font-family: 'Noto Sans', 'Noto Sans Devanagari', sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .bar { position: sticky; top: 0; background: #ECE9D8; padding: 6px; border-bottom: 1px solid #888; display: flex; flex-wrap: wrap; gap: 6px; z-index: 5; }
  .bar button { font: 700 12px 'Noto Sans Devanagari', sans-serif; padding: 4px 10px; border: 1px solid #1F4E78; background: #fff; color: #1F4E78; cursor: pointer; }
  .bar button.on { background: #1F4E78; color: #fff; }
  .bar .print { margin-left: auto; background: #0A246A; color: #fff; }
  @media print { .bar { display: none; } }
  .view { display: none; padding: 0; } .view.on { display: block; }
  h1 { font: 700 12.5pt 'Noto Sans Devanagari', sans-serif; margin: 2mm 0 2mm; }
  h2 { font: 700 9.5pt 'Noto Sans Devanagari', sans-serif; margin: 3.5mm 0 1mm; background: #E6EEF7; padding: 1mm 1.5mm; break-after: avoid; }
  h3 { font: 700 8.5pt 'Noto Sans Devanagari', sans-serif; margin: 2mm 0 1mm; color: #1F4E78; break-after: avoid; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 7.8pt; }
  thead { display: table-header-group; }
  th { background: #1F4E78; color: #fff; text-align: left; font: 700 7.6pt 'Noto Sans Devanagari', sans-serif; padding: 0.8mm; border: 0.2mm solid #888; }
  td { border: 0.2mm solid #aaa; padding: 0.6mm 0.8mm; vertical-align: top; }
  tr { break-inside: avoid; }
  tr.tot td { font-weight: 700; background: #F2F2F2; }
  .r { text-align: right; } .hn { font-family: 'Noto Sans Devanagari', 'Noto Sans', sans-serif; }
  .miss { color: #C00000; font-weight: 700; font-family: 'Noto Sans Devanagari', sans-serif; }
  .warn { color: #C00000; font-size: 7.2pt; }
  /* Region वार views: each region starts on a new page when printed, so each can be handed out on its own */
  @media print { .byregion .block + .block { break-before: page; page-break-before: always; } }
</style></head><body>
<div class="bar">${views.map(([t], i) => `<button data-v="${i}" class="${i === 0 ? 'on' : ''}">${esc(t)}</button>`).join('')}<button class="print" onclick="window.print()">🖨 यह सूची छापें</button></div>
${views.map(([t, html], i) => `<div class="view${i === 0 ? ' on' : ''}${i === 1 || i === 2 ? ' byregion' : ''}" data-v="${i}"><h1>${esc(t)} — बैंक UPI जमा (${esc(period)})${esc(regionTitle)}</h1>${lines.length ? html : '<p>इन तारीखों में कोई UPI जमा नहीं।</p>'}</div>`).join('')}
<script>
  document.querySelectorAll('.bar button[data-v]').forEach(function (b) {
    b.onclick = function () {
      document.querySelectorAll('.bar button[data-v]').forEach(function (x) { x.classList.toggle('on', x === b); });
      document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('on', v.getAttribute('data-v') === b.getAttribute('data-v')); });
    };
  });
</script>
</body></html>`;
}
