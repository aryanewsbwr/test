// A statement PDF's table rebuilt from where its words sit on the page (10 Dec 2026), for the Bank Milan uploads.
// Words on one height make a line; under a heading line (Date ... Amount/Credit ...) each word goes to the heading
// column above it, and a line with no date that only carries words (a long description going on) is added to the
// row above. The rows then go through the same readers as a CSV file.

export interface PdfItem { str: string; x: number; y: number; w: number }

interface Cell { text: string; x0: number; x1: number }

function lineCells(items: PdfItem[]): Cell[] {
  const cells: Cell[] = [];
  for (const it of items.slice().sort((a, b) => a.x - b.x)) {
    const s = it.str.replace(/\s+/g, ' ');
    if (!s.trim()) continue;
    const last = cells[cells.length - 1];
    const gap = last ? it.x - last.x1 : Infinity;
    // Letters about 5 units wide: a gap under ~2 letters is the same cell
    if (last && gap < 8) { last.text += (gap > 1 && !last.text.endsWith(' ') && !s.startsWith(' ') ? ' ' : '') + s; last.x1 = Math.max(last.x1, it.x + it.w); }
    else cells.push({ text: s, x0: it.x, x1: it.x + it.w });
  }
  for (const c of cells) c.text = c.text.trim();
  return cells.filter(c => c.text);
}

function lines(items: PdfItem[]): { y: number; cells: Cell[] }[] {
  const sorted = items.filter(i => i.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x);
  const out: PdfItem[][] = [];
  for (const it of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0].y - it.y) <= 3) last.push(it); else out.push([it]);
  }
  return out.map(l => ({ y: l[0].y, cells: lineCells(l) })).filter(l => l.cells.length);
}

const isHeading = (cells: Cell[]) => {
  const t = cells.map(c => c.text.toLowerCase());
  return cells.length >= 3 && t.some(x => /date/.test(x)) && t.some(x => /amount|credit|deposit|\bcr\b|withdraw|debit|balance/.test(x));
};
const looksDate = (s: string) => /^\d{1,2}[/.\- ](\d{1,2}|[A-Za-z]{3,9})[/.\-, ]+\d{2,4}/.test(s.trim()) || /^\d{4}-\d{2}-\d{2}/.test(s.trim());
const looksNumber = (s: string) => /^[\s₹(]*-?[\d,]+(\.\d+)?\s*(cr|dr)?\.?\)?$/i.test(s.trim());

// A cell cut by the page width: "UPI/CR/7265051" + "46240/VIMAL" joins without a space (a long word with '/')
const joinWrapped = (a: string, b: string) => {
  if (!a) return b;
  const tail = a.split(' ').pop() || '';
  return tail.length >= 12 && tail.includes('/') && !/^\s/.test(b) ? a + b : `${a} ${b}`;
};

/** Rows of cells, page after page */
export function pdfItemsToRows(pages: PdfItem[][]): string[][] {
  const rows: string[][] = [];
  // The heading is kept for the next pages too (many statements print it only once)
  let head: Cell[] | null = null;
  let dateCol = -1;
  type Line = { y: number; kind: 'text' | 'dated' | 'more'; row: string[]; before: string[][]; after: string[][]; used?: boolean };
  for (const page of pages) {
    const ls: Line[] = [];
    for (const { y, cells } of lines(page)) {
      if (isHeading(cells)) {
        head = cells; dateCol = cells.findIndex(c => /date/i.test(c.text));
        ls.push({ y, kind: 'text', row: cells.map(c => c.text), before: [], after: [] });
        continue;
      }
      if (!head) { ls.push({ y, kind: 'text', row: cells.map(c => c.text), before: [], after: [] }); continue; }
      const row: string[] = head.map(() => '');
      for (const c of cells) {
        // The heading column it overlaps most; else the nearest one
        let best = -1, bestOverlap = 0, near = 0, nearDist = Infinity;
        head.forEach((h, i) => {
          const overlap = Math.min(c.x1, h.x1) - Math.max(c.x0, h.x0);
          if (overlap > bestOverlap) { bestOverlap = overlap; best = i; }
          const dist = Math.abs((c.x0 + c.x1) / 2 - (h.x0 + h.x1) / 2);
          if (dist < nearDist) { nearDist = dist; near = i; }
        });
        const i = best >= 0 ? best : near;
        row[i] = row[i] ? `${row[i]} ${c.text}` : c.text;
      }
      const filled = row.filter(Boolean);
      const kind = dateCol >= 0 && looksDate(row[dateCol]) ? 'dated'
        : dateCol >= 0 && !row[dateCol] && filled.length && filled.every(v => !looksNumber(v) && !looksDate(v)) ? 'more' : 'text';
      ls.push({ y, kind, row, before: [], after: [] });
    }
    // A line with only words and no date is part of the dated row nearest to it (above it when text starts at the
    // top of the row, below it when the row's text is centred and its first line is printed above the date)
    ls.forEach((l, i) => {
      if (l.kind !== 'more') return;
      let up = i - 1; while (up >= 0 && ls[up].kind === 'more') up--;
      let down = i + 1; while (down < ls.length && ls[down].kind === 'more') down++;
      const above = up >= 0 && ls[up].kind === 'dated' ? ls[up] : null;
      const below = down < ls.length && ls[down].kind === 'dated' ? ls[down] : null;
      const target = below && (!above || l.y - below.y < above.y - l.y - 0.5) ? below : above;
      if (!target) return;
      (target === below ? target.before : target.after).push(l.row);
      l.used = true;
    });
    for (const l of ls) {
      if (l.used) continue;
      if (l.kind !== 'dated') { rows.push(l.row); continue; }
      rows.push(l.row.map((own, c) => [...l.before.map(r => r[c]), own, ...l.after.map(r => r[c])].reduce((a, b) => (b ? joinWrapped(a, b) : a), '')));
    }
  }
  return rows;
}
