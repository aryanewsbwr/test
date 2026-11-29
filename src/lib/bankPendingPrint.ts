// Bank Milan pending lists, printed as Himanshu's unfilled.py / pending.py
// ("Bank Milan — Integration Spec", 29-Nov-2026, Reports and prints 3 and 4). A4 landscape.
//  3 नाम / रसीद बाकी सूची: not बाहर, and customer not confirmed or receipt empty; newest date first,
//    full PNB text + UPI ID + mobile + PhonePe name, what is missing in red, blank columns to write in.
//  4 बाकी जाँच सूची: customer not confirmed; oldest date first; suggestion small grey; blank columns.

import { isConfirmed, confirmedId, confirmedName, type RegisterRow } from './bankRegisterPrint';

export type PendingRow = RegisterRow & { narration?: string | null; payer_vpa?: string | null };

const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const dmy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const dm = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}`;
const money = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

const utrOf = (r: PendingRow) => {
  const base = String(r.key).replace(/-\d+$/, '');
  return /^\d{12}$/.test(base) ? base.slice(-6) : (r.txn_no || base.split('_')[0] || '');
};
// Within a day the bank statement's order (Txn No letter, then the number, largest first)
const txn = (r: PendingRow) => { const m = /^([A-Z]*)(\d+)/.exec(String(r.txn_no || '')); return m ? [m[1], Number(m[2])] as const : ['~', 0] as const; };
const byStatement = (a: PendingRow, b: PendingRow) => txn(a)[0].localeCompare(txn(b)[0]) || txn(b)[1] - txn(a)[1] || String(a.key).localeCompare(String(b.key));

// A NEFT credit's sender is the last part of the bank text (PAYTM PAYMENTS SERVICES -> PAYTM (NEFT))
const senderOf = (r: PendingRow) => {
  const n = String(r.payer_name || '');
  if (!/^NEFT/i.test(n)) return n;
  const last = n.split('/').map(x => x.trim()).filter(Boolean).pop() || n;
  return `${last.split(/\s+/)[0]} (NEFT)`;
};

function groups(rows: PendingRow[], newestFirst: boolean) {
  const days = new Map<string, PendingRow[]>();
  for (const r of rows) days.set(r.credit_date, [...(days.get(r.credit_date) || []), r]);
  const list = Array.from(days).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [, l] of list) l.sort(byStatement);
  return newestFirst ? list.reverse() : list;
}

const page = (title: string, head: string, cols: string, body: string, footer: string) => `<!doctype html><html lang="hi"><head><meta charset="utf-8"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;700&family=Noto+Sans:ital,wght@0,400;0,700;1,400&family=Noto+Sans+Mono&display=swap" rel="stylesheet">
<style>
  @page { size: A4 landscape; margin: 9mm 12mm 11mm 12mm; @bottom-right { content: ${footer}; font: 8pt 'Noto Sans Devanagari', sans-serif; } }
  html, body { margin: 0; background: #fff; }
  body { font-family: 'Noto Sans', 'Noto Sans Devanagari', sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1 { font: 700 12pt 'Noto Sans Devanagari', 'Noto Sans', sans-serif; margin: 0 0 3mm; }
  h1.center { text-align: center; font-size: 10pt; }
  h1 small { font-weight: 400; font-size: 8.5pt; color: #444; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 8.5pt; }
  thead { display: table-header-group; }
  th { background: #1F4E78; color: #fff; text-align: left; font: 700 8pt 'Noto Sans Devanagari', 'Noto Sans', sans-serif; padding: 1mm; border: 0.2mm solid #888; }
  td { border: 0.2mm solid #999; padding: 0.8mm 1mm; vertical-align: top; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  tr.band td { background: #E6EEF7; font-weight: 700; }
  .r { text-align: right; } .c { text-align: center; } .b { font-weight: 700; }
  .mono { font-family: 'Noto Sans Mono', monospace; font-size: 7.3pt; word-break: break-all; }
  .sub { font-size: 8pt; } .sub b { font-weight: 700; }
  .sug { color: #888; font-style: italic; font-size: 8pt; }
  .tag { color: #999; font-size: 7.5pt; }
  .miss { color: #C00000; font-weight: 700; text-align: center; font-family: 'Noto Sans Devanagari', sans-serif; }
  .hn { font-family: 'Noto Sans Devanagari', 'Noto Sans', sans-serif; }
</style></head><body>
${head}
<table>${cols}<tbody>${body}</tbody></table>
</body></html>`;

// 3 नाम / रसीद बाकी सूची
export function nameReceiptHtml(all: PendingRow[]): string {
  const rows = all.filter(r => r.status !== 'out' && (!isConfirmed(r) || !r.receipt_no));
  const noName = rows.filter(r => !isConfirmed(r)).length;
  const noRec = rows.filter(r => !r.receipt_no).length;
  const total = rows.reduce((s, r) => s + Number(r.amount), 0);
  let body = '';
  for (const [d, list] of groups(rows, true)) {
    body += `<tr class="band"><td colspan="8">${dmy(d)} (${list.length})</td></tr>`;
    for (const r of list) {
      const bits = [
        r.payer_vpa ? `UPI: <b>${esc(r.payer_vpa)}</b>` : '',
        r.payer_mobile ? `मो.: <b>${esc(r.payer_mobile)}</b>` : '',
        r.phonepe_name ? `PhonePe: <b>${esc(r.phonepe_name)}</b>` : ''
      ].filter(Boolean).join(' · ');
      const now = isConfirmed(r) && confirmedId(r)
        ? `<span class="hn">${esc(confirmedName(r))} #${confirmedId(r)}</span>`
        : r.suggest_id ? `<span class="hn">${esc(r.suggest_name || '')} #${r.suggest_id}</span> <span class="tag">(सुझाव)</span>` : '';
      const missing = !isConfirmed(r) && !r.receipt_no ? 'नाम + रसीद' : !isConfirmed(r) ? 'नाम' : 'रसीद';
      body += `<tr><td class="c">${dm(r.credit_date)}</td><td class="r b">${money(r.amount)}</td>
<td><div class="mono">${esc(r.narration || r.payer_name || '')}</div>${bits ? `<div class="sub">${bits}</div>` : ''}</td>
<td>${now}</td><td class="miss">${missing}</td><td></td><td></td><td></td></tr>`;
    }
  }
  const cols = `<colgroup><col style="width:5%"><col style="width:5%"><col style="width:36%"><col style="width:16%"><col style="width:6%"><col style="width:17%"><col style="width:8%"><col style="width:7%"></colgroup>
<thead><tr><th>तारीख</th><th>₹</th><th>बैंक विवरण (पूरा) / UPI ID / मोबाइल / PhonePe नाम</th><th>अभी भरा / सुझाव</th><th>क्या बाकी</th><th>ग्राहक का नाम / ID</th><th>रसीद नं.</th><th>हॉकर</th></tr></thead>`;
  const head = `<h1>नाम / रसीद नंबर बाकी — बैंक जमा <small>(${rows.length} एंट्री, ₹${money(total)} · नाम बाकी ${noName} · रसीद बाकी ${noRec} · नई तारीख पहले)</small></h1>`;
  return page('नाम रसीद बाकी सूची', head, cols, body, `"पेज " counter(page) " / " counter(pages)`);
}

// 4 बाकी जाँच सूची
export function pendingCheckHtml(all: PendingRow[]): string {
  const rows = all.filter(r => r.status !== 'out' && !isConfirmed(r) && !r.parent_key);
  const days = groups(rows, false);
  let body = '';
  for (const [d, list] of days) {
    body += `<tr class="band"><td colspan="8">${dmy(d)}</td></tr>`;
    for (const r of list) {
      const hint = [
        r.suggest_id ? `? <span class="hn">${esc(r.suggest_name || '')}</span> #${r.suggest_id}` : '',
        r.phonepe_name ? `PhonePe: ${esc(r.phonepe_name)}` : ''
      ].filter(Boolean).join(' | ');
      body += `<tr><td class="c">${esc(utrOf(r))}</td><td>${esc(senderOf(r))}</td><td>${esc(r.payer_mobile || '')}</td>
<td class="r">${money(r.amount)}</td><td class="sug">${hint}</td><td></td><td></td><td></td></tr>`;
    }
  }
  const first = days.length ? days[0][0] : '', last = days.length ? days[days.length - 1][0] : '';
  const cols = `<colgroup><col style="width:6.5%"><col style="width:9.5%"><col style="width:7%"><col style="width:4.5%"><col style="width:25.5%"><col style="width:23.5%"><col style="width:8.8%"><col style="width:9.7%"></colgroup>
<thead><tr><th>UTR</th><th>भेजने वाला</th><th>मोबाइल</th><th>राशि ₹</th><th>सुझाव / PhonePe नाम</th><th>ग्राहक का नाम / ID (यहाँ लिखें)</th><th>रसीद नं.</th><th>हॉकर</th></tr></thead>`;
  const head = `<h1 class="center">आर्यन न्यूज़ एजेंसी — बैंक जमा: ग्राहक अभी तय नहीं (${first ? dmy(first) : ''} से ${last ? dmy(last) : ''}) <small>· ${rows.length} जमा</small></h1>`;
  return page('बाकी जाँच सूची', head, cols, body, `"पेज " counter(page)`);
}

export function printHtml(html: string) {
  const withPrint = html.replace('</body>', `<script>
  window.onload = function () {
    var go = function () { setTimeout(function () { window.focus(); window.print(); }, 300); };
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(go); else go();
  };
</script></body>`);
  const win = window.open('', '_blank');
  if (!win) { alert('प्रिंट विंडो नहीं खुली — ब्राउज़र में pop-up की अनुमति दें'); return; }
  win.document.open();
  win.document.write(withPrint);
  win.document.close();
}

// Opens a page in its own window without printing (it has its own print button)
export function openHtml(html: string) {
  const win = window.open('', '_blank');
  if (!win) { alert('विंडो नहीं खुली — ब्राउज़र में pop-up की अनुमति दें'); return; }
  win.document.open();
  win.document.write(html);
  win.document.close();
}
