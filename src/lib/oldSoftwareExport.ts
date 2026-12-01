import { fyLabel, fySuffix } from './financialYear';
import { monthCode } from './backupTables';
import { unicodeToSusha } from './sushaEncode';
import { sushaToUnicode } from './transliteration';
import schema from './oldSoftwareSchema.json';

// Writes this website's data as a MySQL file the old software (MySQL Administrator, MySQL 5.0)
// can restore. It is the reverse of oldSoftwareFile.ts, and follows the old software's own rules:
// - opening dues sit only on the 'Dues' bill row, and a bill's Balance is the due before that month
// - each customer's subscriptions are numbered 1, 2, 3 and bill lines point at that number
// - dates are dd/mm/yyyy where the old software keeps them as text
// - a customer's inactive mark and a hawker's region come from columns old_software_marks.sql adds

type Kind = 'n' | 's' | 'hindi' | 'dmy' | 'date';
type Column = [oldName: string, kind: Kind, value: (row: any) => any];

interface OldTableSpec {
  name: string;
  create: string;
  mode: 'replace';
  columns: Column[];
  rows: any[];
}

const FY_MONTHS = ['due', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const BATCH = 400;

// The website's column name is the old name in small letters, unless a table says otherwise.
// Older years kept the old software's own names, so capitals and underscores do not matter.
const squash = (name: string) => name.toLowerCase().replace(/_/g, '');
function pick(row: any, name: string) {
  if (row[name] !== undefined) return row[name];
  const lower = name.toLowerCase();
  if (row[lower] !== undefined) return row[lower];
  const wanted = squash(name);
  for (const key in row) if (squash(key) === wanted) return row[key];
  return undefined;
}
const first = (...values: any[]) => values.find(v => v !== undefined && v !== null && v !== '');

// The old software spells bill months its own way; bills made here say "August", "September"
export const OLD_MONTH: Record<string, string> = {
  due: 'Dues', apr: 'April', may: 'May', jun: 'June', jul: 'July', aug: 'Aug', sep: 'Sept', oct: 'Oct',
  nov: 'Nov', dec: 'Dec', jan: 'Jan', feb: 'Feb', mar: 'March'
};
// The old software's month text (Nov, Oct, Sept, April...) for any spelling (November, Nove, nov)
export const oldMonth = (month: any) => OLD_MONTH[monthCode(month)] ?? month;
// Its year is the year the month falls in; some of this website's tables left it empty
const yearOf = (row: any, startYear: number) =>
  first(pick(row, 'year'), ['jan', 'feb', 'mar'].includes(monthCode(pick(row, 'month'))) ? String(startYear + 1) : String(startYear));
// Nothing charged is NULL in the old software, not 0
const orNull = (value: any) => (value === null || value === undefined || value === '' || Number(value) === 0 ? null : value);
const col = (oldName: string, kind: Kind = 'n', from?: string): Column => [oldName, kind, row => pick(row, from || oldName)];

function isoDate(value: any): string | null {
  const text = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10) === '0000-00-00' ? null : text.slice(0, 10);
  const parts = text.split(/[/\-.]/);
  if (parts.length === 3 && parts[2].length === 4) return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
  return null;
}

// A date the old software typed wrongly ("03/07/201 ") goes back as it was
function dmy(value: any): string {
  const iso = isoDate(value);
  if (iso) return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  // One kept here year first (204-01-01) is still written day first, as the old software typed it
  const parts = String(value ?? '').match(/^(\d{1,3})-(\d{1,2})-(\d{1,2})$/);
  return parts ? `${parts[3]}/${parts[2]}/${parts[1]}` : String(value ?? '');
}

function sqlValue(value: any, kind: Kind): string {
  if (kind === 'dmy') return quote(dmy(value));
  if (kind === 'date') {
    const iso = isoDate(value);
    return iso ? quote(iso) : 'NULL';
  }
  if (value === null || value === undefined) return 'NULL';
  if (kind === 'n') {
    if (value === true) return '-1';
    if (value === false) return '0';
    if (String(value).trim() === '') return 'NULL';
    const n = Number(value);
    return Number.isFinite(n) ? String(Math.round(n * 10000) / 10000) : 'NULL';
  }
  return quote(kind === 'hindi' ? unicodeToSusha(String(value)) : String(value));
}

function quote(text: string): string {
  return "'" + text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\0/g, '\\0') + "'";
}

const money = (v: any) => Number(v) || 0;
const round2 = (n: number) => {
  const r = Math.round(n * 100) / 100;
  return r === 0 ? 0 : r;
};

// ---- The old software's own rows, from its history kept on the website ----

// One table's rows from an old software dump, each value exactly as the dump wrote it ('text', 12, NULL)
export interface OldRows {
  columns: string[];
  rows: string[][];
}

export function oldRowsOf(text: string): OldRows {
  let columns: string[] = [];
  const rows: string[][] = [];
  const INSERT = /INSERT INTO `[^`]+` \(([^)]*)\) VALUES/g;
  for (let m = INSERT.exec(text); m; m = INSERT.exec(text)) {
    if (!columns.length) columns = Array.from(m[1].matchAll(/`([^`]+)`/g), c => c[1].toLowerCase());
    let pos = INSERT.lastIndex;
    while (pos < text.length) {
      while (pos < text.length && text[pos] !== '(' && text[pos] !== ';') pos++;
      if (pos >= text.length || text[pos] === ';') break;
      const tokens: string[] = [];
      pos++;
      while (pos < text.length) {
        while (text[pos] === ' ') pos++;
        const begin = pos;
        if (text[pos] === "'") {
          pos++;
          while (pos < text.length) {
            if (text[pos] === '\\') pos += 2;
            else if (text[pos] === "'" && text[pos + 1] === "'") pos += 2;
            else if (text[pos] === "'") { pos++; break; }
            else pos++;
          }
          tokens.push(text.slice(begin, pos));
        } else {
          while (pos < text.length && text[pos] !== ',' && text[pos] !== ')') pos++;
          tokens.push(text.slice(begin, pos).trim());
        }
        while (text[pos] === ' ') pos++;
        if (text[pos] === ')') { pos++; break; }
        pos++;
      }
      rows.push(tokens);
    }
    INSERT.lastIndex = pos;
  }
  return { columns, rows };
}

const UNESCAPE: Record<string, string> = { n: '\n', r: '\r', t: '\t', '0': '\0', Z: '\x1a' };
function tokenValue(token: string): any {
  if (token === 'NULL') return null;
  if (token[0] !== "'") return token;
  return token.slice(1, -1).replace(/\\([\s\S])|''/g, (all, ch) => (ch === undefined ? "'" : UNESCAPE[ch] ?? ch));
}

// The same meaning written two ways counts as the same: NULL, '' and 0; 'As Per Norm' and 'AsPerNorm'; 02/04/2026 and 2026-04-02
function sameMeaning(value: any): string {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  if (s === '' || s === '__/__/____') return '';
  const n = Number(s);
  if (!Number.isNaN(n)) return n === 0 ? '' : String(Math.round(n * 100) / 100);
  if (/^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(s)) {
    const iso = isoDate(s);
    return iso && Number(iso.slice(0, 4)) >= 1900 ? iso : s.split(/[/.-]/).map(Number).sort((a, b) => a - b).join('.');
  }
  return s.toLowerCase().replace(/\s+/g, '');
}

// How each column of a row the old software already has is written. By default a value with the same
// meaning is written exactly as the old software has it, and a changed value is the website's.
// - OLD_ONLY: the website never kept it truly; the old software's value stays while the rest of the row is unchanged
// - ALWAYS_OLD: the website holds only a default for it (every customer 'P'); the old software's value stays
// - FILL_FROM_OLD: lost on the way to the website; an empty value here takes the old software's
// - SAME_AS: two values the website and the old software use for the same thing
const OLD_ONLY: Record<string, string[]> = {
  receipt: ['debit', 'credit'], bill: ['sno'], billdel: ['sno'],
  customer_detail: ['dis'], discontinue: ['hawker_id'], receiptissue: ['sno']
};
// A customer's Cbal and dueamount are the old software's own figures (the last bill's balance); the
// website works balances out its own way, so for a customer the old software has, its values stay
const ALWAYS_OLD: Record<string, string[]> = { customer: ['paid', 'cbal', 'dueamount'], holiday: ['occasion'] };
const FILL_FROM_OLD: Record<string, string[]> = {
  receipt: ['narr', 'ramt'], customer_detail: ['s_date', 'hawker_id'], discontinue: ['s_date'], customer: ['phone']
};
const SAME_AS: Record<string, Record<string, string[]>> = {
  customer_detail: { from_day: ['', '1-7'] },
  publication: { circulation: ['', 'morning'] }
};
// Still empty after that: the value of another column (a receipt's RAmt is what was received)
const OR_ELSE: Record<string, Record<string, string>> = { receipt: { ramt: 'malrecpamt' } };
// What makes a row the same row when its number differs (renumbered on the website)
// Failing that, the same line changed on the website (a free paper billed as rate 5 less 100%)
const CHANGED_ROW: Record<string, string[]> = { bill: ['customer_id', 'publica_id', 'month'] };
const SAME_ROW: Record<string, string[]> = {
  receipt: ['customer_id', 'receiptno', 'malrecpdt', 'malrecpamt'],
  billno: ['customer_id', 'month'],
  bill: ['customer_id', 'publica_id', 'month', 'qty', 'totalamt'],
  billdel: ['customer_id', 'publica_id', 'month'],
  customer_detail: ['customer_id', 'publica_id', 'sno'],
  rate: ['publica_id', 'dayofweek'],
  ratechange: ['publica_id', 'dayofweek', 'dated'],
  holiday: ['oc_date', 'publica_id'],
  discontinue: ['customer_id', 'publica_id', 'temp_from'],
  receiptissue: ['collect_id', 'receiptfrom', 'receiptto', 'issuedate'],
  retailsale: ['customer_id', 'vr_date', 'publica_id', 'copies', 'amt']
};

// Money tables: the website's rows are what the file carries (a bill made again, a receipt corrected or
// deleted in the app goes across as the app has it - Himanshu, 1 Dec 2026). A row the old software has
// keeps its own number; a row the app no longer has is left out and listed.
const OLD_SOFTWARE_OWNS = new Set(['receipt', 'bill', 'billno', 'billdel', 'retailsale']);
// The same payment or sale typed into both softwares, each with its own number: the old software's stands
// (tried in turn: the same receipt number, corrected there afterwards; then the same month and amount)
const SAME_ENTRY: Record<string, string[][]> = {
  receipt: [['customer_id', 'receiptno'], ['customer_id', 'month', 'malrecpamt']],
  retailsale: [['customer_id', 'vr_date', 'publica_id']]
};
// A month the old software has billed is its bill as it stands: no website line or header is added to it
const BILLED_MONTH: Record<string, string[]> = { bill: ['customer_id', 'month'], billno: ['customer_id', 'month'], billdel: ['customer_id', 'month'] };
// The old software numbers these itself from MAX(id)+1 of its own table, and nothing else points to
// them: a row new on the website takes the next number after the old software's highest, never the
// website's own (Himanshu, 22 Nov 2026), so the numbers can't clash on the next round trip
const NEXT_AFTER_OLD = new Set(['receipt', 'retailsale', 'discontinue', 'customer_mobile']);

/**
 * Finds, for each website row, the same row in the old software's table: by its number when the rest
 * agrees, otherwise by what makes it the same row. A row the old software has keeps the old software's
 * number; a new row keeps the website's, or gets the next free one if the old software uses it already.
 */
function matchOldRows(name: string, body: string, columns: Column[], rows: any[], old: OldRows) {
  const base = name.toLowerCase().replace(/\d{8}$/, '');
  const names = columns.map(c => c[0].toLowerCase());
  const at = new Map(old.columns.map((c, i) => [c, i]));
  const found = body.match(/PRIMARY KEY\s*\(`([^`]+)`\)/)?.[1]?.toLowerCase();
  const pk = found && at.has(found) && names.includes(found) ? found : undefined;
  const oldOnly = new Set(OLD_ONLY[base] || []);
  const alwaysOld = new Set(ALWAYS_OLD[base] || []);
  const fill = new Set(FILL_FROM_OLD[base] || []);
  const sameAs = SAME_AS[base] || {};
  // A table with its own number (customer, hawker...) is matched by that number alone
  const identity = (SAME_ROW[base] || (pk ? [] : names)).filter(n => at.has(n) && names.includes(n));
  const rest = names.filter(n => at.has(n) && n !== pk && n !== 'bill_id' && !oldOnly.has(n) && !alwaysOld.has(n) && !fill.has(n));
  const decoded = old.rows.map(r => r.map(tokenValue));
  const plain = (n: string, v: string) => (sameAs[n]?.includes(v) ? sameAs[n][0] : v);
  const meaning = (row: any[], n: string) => plain(n, sameMeaning(row[at.get(n)!]));
  const key = (get: (n: string) => string) => identity.map(get).join('|');

  const byPk = new Map<string, number>();
  const byKey = new Map<string, number[]>();
  decoded.forEach((r, i) => {
    if (pk) byPk.set(meaning(r, pk), i);
    const k = key(n => meaning(r, n));
    byKey.set(k, [...(byKey.get(k) || []), i]);
  });
  const used = new Set<number>();

  const list = rows.map(row => {
    const values = columns.map(([, , value]) => value(row));
    const tokens = values.map((v, i) => sqlValue(v, columns[i][1]));
    // The website's value read back as the file has it, so both are compared the same way
    const mine = (n: string) => {
      const i = names.indexOf(n);
      return plain(n, sameMeaning(columns[i][1] === 'hindi' ? values[i] : tokenValue(tokens[i])));
    };
    const theirs = (r: any[], n: string) =>
      columns[names.indexOf(n)][1] === 'hindi' ? sameMeaning(sushaToUnicode(String(r[at.get(n)!] ?? ''))) : meaning(r, n);
    // Hindi is the same when either way of reading it agrees
    const same = (o: any[], n: string) => {
      if (mine(n) === theirs(o, n)) return true;
      const i = names.indexOf(n);
      return columns[i][1] === 'hindi' && sameMeaning(tokenValue(tokens[i])) === meaning(o, n);
    };
    let match = pk ? byPk.get(mine(pk)) : undefined;
    if (match !== undefined && (used.has(match) || !identity.every(n => same(decoded[match!], n)))) match = undefined;
    if (match === undefined && identity.length) match = (byKey.get(key(mine)) || []).find(i => !used.has(i));
    if (match !== undefined) used.add(match);
    return { values, tokens, match, mine, same };
  });

  // Second look, once every exact match is taken: the same line, changed here
  const loose = (CHANGED_ROW[base] || []).filter(n => at.has(n) && names.includes(n));
  if (loose.length) {
    const byLoose = new Map<string, number[]>();
    decoded.forEach((r, i) => {
      if (used.has(i)) return;
      const k = loose.map(n => meaning(r, n)).join('|');
      byLoose.set(k, [...(byLoose.get(k) || []), i]);
    });
    for (const x of list) {
      if (x.match !== undefined) continue;
      const i = (byLoose.get(loose.map(n => x.mine(n)).join('|')) || []).find(j => !used.has(j));
      if (i !== undefined) { x.match = i; used.add(i); }
    }
  }

  // Numbers: the old software's for its rows; a new row's own unless the old software already uses it
  const numbers = new Map<number, string>();
  if (pk) {
    const p = names.indexOf(pk);
    const taken = new Set(list.filter(x => x.match !== undefined).map(x => meaning(decoded[x.match!], pk)));
    const afterOld = NEXT_AFTER_OLD.has(base);
    const all = [...decoded.map(r => Number(r[at.get(pk)!]) || 0), ...(afterOld ? [] : list.map(x => Number(tokenValue(x.tokens[p])) || 0))];
    let next = all.reduce((a, b) => Math.max(a, b), 0);
    list.forEach((x, i) => {
      if (x.match !== undefined) numbers.set(i, old.rows[x.match][at.get(pk)!]);
      else if (afterOld || x.mine(pk) === '' || taken.has(x.mine(pk))) numbers.set(i, String(++next));
      else taken.add(x.mine(pk));
    });
  }
  return { names, at, pk, decoded, list, numbers, rest, oldOnly, alwaysOld, fill, base };
}

/**
 * Each website row written the old software's way (see OLD_ONLY and the rest above), in the old
 * software's order: its rows first as it has them, then the rows new on the website.
 */
function withOldValues(name: string, body: string, columns: Column[], rows: any[], old: OldRows) {
  const m = matchOldRows(name, body, columns, rows, old);
  const orElse = OR_ELSE[m.base] || {};
  const owns = OLD_SOFTWARE_OWNS.has(m.base);
  const used = new Set(m.list.filter(x => x.match !== undefined).map(x => x.match!));

  // The same payment typed into both softwares: the website's copy is the old software's row
  for (const wanted of owns ? SAME_ENTRY[m.base] || [] : []) {
    const entry = wanted.filter(n => m.at.has(n) && m.names.includes(n));
    if (entry.length !== wanted.length) continue;
    const free = new Map<string, number[]>();
    m.decoded.forEach((r, i) => {
      if (used.has(i)) return;
      const k = entry.map(n => sameMeaning(r[m.at.get(n)!])).join('|');
      free.set(k, [...(free.get(k) || []), i]);
    });
    for (const x of m.list) {
      if (x.match !== undefined) continue;
      const i = (free.get(entry.map(n => x.mine(n)).join('|')) || []).find(j => !used.has(j));
      if (i !== undefined) { x.match = i; used.add(i); }
    }
  }
  const billed = new Set<string>();
  const monthKey = (BILLED_MONTH[m.base] || []).filter(n => m.at.has(n) && m.names.includes(n));
  if (owns && monthKey.length) m.decoded.forEach(r => billed.add(monthKey.map(n => sameMeaning(r[m.at.get(n)!])).join('|')));

  let added = 0, kept = 0, left = 0;
  const newIds: string[] = [];
  // A new receipt or retail sale continues from the old software's highest number (MAX+1)
  let nextOld = NEXT_AFTER_OLD.has(m.base) && m.pk
    ? m.decoded.reduce((highest, r) => Math.max(highest, Number(r[m.at.get(m.pk!)!]) || 0), 0)
    : -1;
  let changed = 0;
  // New and changed rows as written, for the rule check
  const checked: { tokens: string[]; isNew: boolean; was?: string[] }[] = [];
  const lines: { order: number | undefined; line: string }[] = [];
  m.list.forEach((x, r) => {
    const o = x.match === undefined ? null : m.decoded[x.match];
    // A second bill header for a month the old software has billed (its own is matched already)
    if (owns && !o && m.base === 'billno' && monthKey.length && billed.has(monthKey.map(n => x.mine(n)).join('|'))) { left++; return; }
    const unchanged = !!o && m.rest.every(n => x.same(o, n));
    const tokens = m.names.map((n, i) => {
      // A row the old software has keeps its number (found by its receipt number when the amount was corrected)
      if (n === m.pk && o && m.at.has(n)) return old.rows[x.match!][m.at.get(n)!];
      if (n === m.pk && m.numbers.has(r)) return m.numbers.get(r)!;
      if (!o || !m.at.has(n)) return x.tokens[i];
      const oldToken = old.rows[x.match!][m.at.get(n)!];
      if (m.alwaysOld.has(n)) return oldToken;
      if (m.oldOnly.has(n)) return unchanged || x.same(o, n) ? oldToken : x.tokens[i];
      if (x.same(o, n)) return oldToken;
      if (m.fill.has(n) && x.mine(n) === '') return oldToken;
      return x.tokens[i];
    });
    // Only for a row the old software does not have; its own value (even 0) stands
    if (o && m.names.some((n, i) => m.at.has(n) && tokens[i] !== old.rows[x.match!][m.at.get(n)!])) { changed++; checked.push({ tokens, isNew: false, was: m.names.map(n => (m.at.has(n) ? old.rows[x.match!][m.at.get(n)!] : '')) }); }
    if (!o) {
      added++;
      // Numbered only now, once every row the old software has is found, so no number is skipped
      if (nextOld >= 0) tokens[m.names.indexOf(m.pk!)] = String(++nextOld);
      if (m.pk) newIds.push(tokens[m.names.indexOf(m.pk)]);
      m.names.forEach((n, i) => {
        if (orElse[n] && sameMeaning(tokenValue(tokens[i])) === '') tokens[i] = tokens[m.names.indexOf(orElse[n])];
      });
      checked.push({ tokens, isNew: true });
    }
    lines.push({ order: x.match, line: ' (' + tokens.join(',') + ')' });
  });
  // Money rows the app no longer has (deleted, or replaced when a bill was made again) are left out
  const gone: string[] = [];
  if (owns) {
    const show = ['receipt_id', 'receiptno', 'bill_id', 'retail_id', 'customer_id', 'month'].filter(n => m.at.has(n)).slice(0, 2);
    m.decoded.forEach((r, i) => {
      if (used.has(i)) return;
      kept++;
      gone.push(show.map(n => r[m.at.get(n)!]).join('/'));
    });
  }
  // A row the old software lacks goes right after the row before it here, not to the end
  let previous = -1;
  const placed = lines.map((l, i) => {
    if (l.order !== undefined) previous = l.order;
    return { line: l.line, order: l.order ?? previous + 0.5, i };
  });
  const out = placed.sort((a, b) => a.order - b.order || a.i - b.i).map(l => l.line);
  return { out, fromOld: m.list.filter(x => x.match !== undefined).length, added, kept, left, changed, newIds, names: m.names, checked, gone };
}

/**
 * A year's bills numbered as the old software has them, and every receipt and bill line pointed at the
 * right one: a website bill the old software has takes its number. A receipt keeps pointing at its own
 * customer's bill, whether it carries the website's number or the old software's (restored from it).
 */
function billNumbers(specs: Map<string, OldTableSpec>, year: string, old: OldRows, lost: Set<string>) {
  const headers = specs.get(`billno${year}`);
  if (!headers) return;
  const m = matchOldRows(headers.name, headers.create, headers.columns, headers.rows, old);
  const value = (spec: OldTableSpec, column: string) => {
    const c = spec.columns.find(x => x[0].toLowerCase() === column);
    return (row: any) => (c ? c[2](row) : undefined);
  };
  const id = value(headers, 'bill_id'), customer = value(headers, 'customer_id'), month = value(headers, 'month');
  // A bill new on the website takes the next number after the old software's highest (MAX+1), as the old
  // software numbers its own (Himanshu, 23 Nov 2026). A bill for a month the old software has billed is
  // left out of the file, so it takes no number.
  const [cAt, mAt, pAt] = ['customer_id', 'month', m.pk || ''].map(n => m.at.get(n));
  if (cAt !== undefined && mAt !== undefined && pAt !== undefined) {
    const billedThere = new Set(m.decoded.map(r => `${sameMeaning(r[cAt])}|${sameMeaning(r[mAt])}`));
    let next = m.decoded.reduce((highest, r) => Math.max(highest, Number(r[pAt]) || 0), 0);
    headers.rows.forEach((row, i) => {
      if (m.list[i].match !== undefined || billedThere.has(`${sameMeaning(customer(row))}|${sameMeaning(month(row))}`)) return;
      m.numbers.set(i, String(++next));
    });
  }
  const website = new Map<number, { to: number; customer: number }>();
  const written = new Map<number, number>();
  const byMonth = new Map<string, number>();
  headers.rows.forEach((row, i) => {
    const mine = Number(id(row));
    const to = Number(m.numbers.get(i) ?? mine);
    website.set(mine, { to, customer: Number(customer(row)) });
    written.set(to, Number(customer(row)));
    byMonth.set(`${Number(customer(row))}|${sameMeaning(month(row))}`, to);
  });
  const point = (spec: OldTableSpec | undefined) => {
    if (!spec) return;
    const cId = value(spec, 'customer_id'), cMonth = value(spec, 'month');
    spec.columns = spec.columns.map(c => {
      if (c[0].toLowerCase() !== 'bill_id') return c;
      const before = c[2];
      return [c[0], c[1], (row: any) => {
        const bill = Number(before(row));
        const who = Number(cId(row));
        if (website.get(bill)?.customer === who) return website.get(bill)!.to;
        if (written.get(bill) === who) return bill;
        const found = byMonth.get(`${who}|${sameMeaning(cMonth(row))}`);
        if (found === undefined) lost.add(`${spec.name}: customer ${who}, bill ${bill}`);
        return found ?? before(row);
      }] as Column;
    });
  };
  point(headers);
  point(specs.get(`bill${year}`));
  point(specs.get(`receipt${year}`));
}

// A receipt edited before the receipt screen was fixed kept its saved details inside the narration, again and again
function plainNarration(value: any): string {
  let text = String(value ?? '');
  while (text.trim().startsWith('{')) {
    try {
      text = String(JSON.parse(text).narr ?? '');
    } catch {
      break;
    }
  }
  return text;
}

// One saved detail of a receipt, looking also inside a narration an earlier edit filled with the details
function savedDetail(r: any, key: string): any {
  let details = remarksOf(r);
  for (let depth = 0; depth < 20 && details && typeof details === 'object'; depth++) {
    if (details[key] !== undefined && details[key] !== null && details[key] !== '') return details[key];
    try {
      details = typeof details.narr === 'string' && details.narr.trim().startsWith('{') ? JSON.parse(details.narr) : null;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function remarksOf(r: any): any {
  try {
    return typeof r.remarks === 'string' && r.remarks.trim().startsWith('{') ? JSON.parse(r.remarks) : {};
  } catch {
    return {};
  }
}

// The first and last day of a bill month, from the year's starting year
function monthRange(code: string, startYear: number): [string, string] | null {
  const index = FY_MONTHS.indexOf(code);
  if (index < 1) return null;
  const month = ((index + 2) % 12) + 1;
  const year = index >= 10 ? startYear + 1 : startYear;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  return [`${year}-${mm}-01`, `${year}-${mm}-${String(last).padStart(2, '0')}`];
}

// Each customer's subscriptions numbered 1, 2, 3, and a way to find the one a bill line belongs to
// A subscription the old software already had keeps its number there, so its older bills still point at it
function oldNumbers(old?: OldRows) {
  const byCustomer = new Map<number, { publica: number; start: string; end: string; qty: number; hawker: number; sno: number }[]>();
  if (!old) return byCustomer;
  const at = (n: string) => old.columns.indexOf(n);
  const [c, p, s, e, q, h, n] = ['customer_id', 'publica_id', 's_date', 'c_date', 'qty', 'hawker_id', 'sno'].map(at);
  if (c < 0 || n < 0) return byCustomer;
  for (const raw of old.rows) {
    const r = raw.map(tokenValue);
    const id = Number(r[c]);
    const entry = { publica: Number(r[p]), start: sameMeaning(r[s]), end: sameMeaning(r[e]), qty: Number(r[q]), hawker: Number(r[h]), sno: Number(r[n]) };
    byCustomer.set(id, [...(byCustomer.get(id) || []), entry]);
  }
  return byCustomer;
}

function numberSubscriptions(details: any[], startYear: number, old?: OldRows) {
  const before = oldNumbers(old);
  const byCustomer = new Map<number, any[]>();
  for (const d of details) {
    const id = Number(pick(d, 'customer_id'));
    byCustomer.set(id, [...(byCustomer.get(id) || []), d]);
  }
  const numbered: { row: any; sno: number }[] = [];
  const lookup = new Map<string, { sno: number; start: string; end: string | null; hawker: any }[]>();
  for (const [customer, rows] of Array.from(byCustomer).sort((a, b) => a[0] - b[0])) {
    rows.sort((a, b) => (Number(pick(a, 'sno')) || 0) - (Number(pick(b, 'sno')) || 0) || String(isoDate(pick(a, 's_date'))).localeCompare(String(isoDate(pick(b, 's_date')))));
    const theirs = before.get(customer) || [];
    // The old software repeats a number for a customer's different papers, so each of its rows is taken once
    const taken = new Set<(typeof theirs)[number]>();
    // A row restored from the old software or made here carries its number there (line_no)
    let next = Math.max(0, ...theirs.map(t => t.sno || 0), ...rows.map(row => Number(pick(row, 'line_no')) || 0));
    const numbers = rows.map(row => {
      const own = Number(pick(row, 'line_no'));
      if (own) return own;
      if (!theirs.length) return 0;
      const start = sameMeaning(pick(row, 's_date'));
      const score = (t: (typeof theirs)[number]) =>
        (t.start === start ? 4 : 0) + (t.qty === Number(pick(row, 'qty')) ? 2 : 0) + (t.hawker === Number(pick(row, 'hawker_id')) ? 1 : 0) + (t.end === sameMeaning(pick(row, 'c_date')) ? 1 : 0);
      const best = theirs.filter(t => t.publica === Number(pick(row, 'publica_id')) && !taken.has(t) && score(t) >= 3).sort((a, b) => score(b) - score(a))[0];
      if (!best) return 0;
      taken.add(best);
      return best.sno;
    });
    rows.forEach((row, i) => {
      const sno = numbers[i] || (theirs.length ? ++next : Math.max(next, 0) + 1 + i);
      numbered.push({ row, sno });
      const key = `${customer}|${pick(row, 'publica_id')}`;
      lookup.set(key, [...(lookup.get(key) || []), { sno, start: isoDate(pick(row, 's_date')) || '0000-00-00', end: isoDate(pick(row, 'c_date')), hawker: pick(row, 'hawker_id') }]);
    });
  }
  const subscriptionFor = (customer: any, publica: any, month: any) => {
    const list = lookup.get(`${Number(customer)}|${publica}`) || [];
    if (list.length === 0) return null;
    const range = monthRange(monthCode(month), startYear);
    const latest = (rows: typeof list) => rows.reduce((best, r) => (r.start >= best.start ? r : best));
    const active = range ? list.filter(r => r.start <= range[1] && (!r.end || r.end >= range[0])) : [];
    return latest(active.length ? active : list);
  };
  return { numbered, subscriptionFor, lookup };
}

// The due before each month's bill: opening dues + earlier months' bills - earlier months' receipts
function previousDues(headers: any[], lines: any[], deliveries: any[], receipts: any[]) {
  const charge = new Map<string, number>();
  const add = (customer: any, month: any, amount: number) => {
    const key = `${Number(customer)}|${FY_MONTHS.indexOf(monthCode(month))}`;
    charge.set(key, (charge.get(key) || 0) + amount);
  };
  const dues = new Map<number, number>();
  for (const h of headers) {
    if (monthCode(pick(h, 'month')) === 'due') dues.set(Number(pick(h, 'customer_id')), money(pick(h, 'due_amt')));
    else add(pick(h, 'customer_id'), pick(h, 'month'), -money(pick(h, 'dis_amt')));
  }
  for (const l of lines) add(pick(l, 'customer_id'), pick(l, 'month'), money(pick(l, 'total_amt')));
  for (const d of deliveries) add(pick(d, 'customer_id'), pick(d, 'month'), money(pick(d, 'dely')));
  for (const r of receipts) add(pick(r, 'customer_id'), pick(r, 'month'), -(money(first(r.mal_recp_amt, pick(r, 'MalRecpAmt'))) + money(pick(r, 'less_amt'))));

  // A bill made here stores the amount payable after the month (Balance = -(due before + this month)),
  // a bill from the old software the due before it. Either becomes the old meaning; a figure that
  // fits neither is the old software's own and is kept as it is.
  return (header: any) => {
    const id = Number(pick(header, 'customer_id'));
    const upTo = FY_MONTHS.indexOf(monthCode(pick(header, 'month')));
    let owed = dues.get(id) || 0;
    for (let m = 1; m < upTo; m++) owed += charge.get(`${id}|${m}`) || 0;
    // Receipts against the opening dues count from the first month
    owed += charge.get(`${id}|0`) || 0;
    const before = round2(-owed);
    const stored = pick(header, 'balance');
    if (stored === null || stored === undefined || stored === '') return before;
    const thisMonth = charge.get(`${id}|${upTo}`) || 0;
    const fits = (value: number) => Math.abs(Number(stored) - value) < 1;
    return fits(before) || fits(before - thisMonth) ? before : Number(stored);
  };
}

/**
 * The old software's customer_mobile table (91 + 10 digits, one row per number) with the phone numbers
 * kept on this website. A customer whose website numbers it already has keeps its rows as they are (so a
 * second number stays); one with a number it lacks gets the website's numbers; one with no number here
 * keeps what the old software had.
 */
/**
 * A stop of all papers (paper 0 here) is written as the old software writes it: one row for each paper
 * it stopped. A permanent one stopped the subscriptions it closed that day, a temporary one those running
 * then. A paper whose stop that day is already written is not written twice; one it did not stop is left out.
 */
function perPaperStops(stops: any[], subscriptions: any[]) {
  const day = (v: any) => isoDate(v) || '';
  const explicit = new Set(stops.filter(r => Number(pick(r, 'publica_id'))).map(r => `${Number(pick(r, 'customer_id'))}|${Number(pick(r, 'publica_id'))}|${day(pick(r, 'temp_from'))}`));
  const out: any[] = [];
  for (const stop of stops) {
    if (Number(pick(stop, 'publica_id'))) {
      out.push(stop);
      continue;
    }
    const customer = Number(pick(stop, 'customer_id'));
    const from = day(pick(stop, 'temp_from'));
    const permanent = /^p/i.test(String(pick(stop, 'temp_perma') || ''));
    for (const sub of subscriptions) {
      if (Number(pick(sub, 'customer_id')) !== customer) continue;
      const start = day(pick(sub, 's_date')), end = day(pick(sub, 'c_date'));
      const stopped = permanent ? end === from : start <= from && (!end || end >= from);
      const paper = Number(pick(sub, 'publica_id'));
      if (!stopped || explicit.has(`${customer}|${paper}|${from}`)) continue;
      explicit.add(`${customer}|${paper}|${from}`);
      out.push({ ...stop, discontinue_id: null, publica_id: paper, hawker_id: pick(sub, 'hawker_id'), s_date: pick(sub, 's_date'), c_date: permanent ? from : pick(stop, 'c_date') });
    }
  }
  return out;
}

// The 10-digit mobile numbers in a phone field ("919413079793, 9414866528")
const tenDigitMobiles = (phone: any) =>
  Array.from(new Set(Array.from(String(phone ?? '').matchAll(/(?:\+?91|0)?[\s-]*([6-9]\d{9})(?!\d)/g), x => x[1])));

function customerMobiles(customers: any[], old?: OldRows, oldCustomers?: OldRows) {
  const theirs = new Map<number, { id: number; mobile: string }[]>();
  let next = 0;
  // Numbers the old software keeps in the customer's own phone field are its own too: they are not
  // new numbers for its mobile table
  const phoneThere = new Map<number, string[]>();
  if (oldCustomers) {
    const [c, ph] = ['customer_id', 'phone'].map(n => oldCustomers.columns.findIndex(col => col.toLowerCase() === n));
    if (c >= 0 && ph >= 0) for (const raw of oldCustomers.rows) phoneThere.set(Number(tokenValue(raw[c])), tenDigitMobiles(tokenValue(raw[ph])));
  }
  if (old) {
    const [i, c, m] = ['id', 'customer_id', 'mobile'].map(n => old.columns.indexOf(n));
    for (const raw of old.rows) {
      const r = raw.map(tokenValue);
      const row = { id: Number(r[i]), mobile: String(r[m] ?? '') };
      next = Math.max(next, row.id || 0);
      theirs.set(Number(r[c]), [...(theirs.get(Number(r[c])) || []), row]);
    }
  }
  const ten = (text: string) => text.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  const rows: { id: number; customer_id: number; mobile: string }[] = [];
  const done = new Set<number>();
  for (const customer of customers) {
    const id = Number(pick(customer, 'customer_id'));
    const mine = tenDigitMobiles(pick(customer, 'phone'));
    const had = theirs.get(id) || [];
    const hadTen = new Set([...had.map(h => ten(h.mobile)), ...(phoneThere.get(id) || [])]);
    done.add(id);
    if (!mine.length || mine.every(n => hadTen.has(n))) {
      had.forEach(h => rows.push({ id: h.id, customer_id: id, mobile: h.mobile }));
      continue;
    }
    for (const n of mine) {
      const same = had.find(h => ten(h.mobile) === n);
      rows.push({ id: same ? same.id : ++next, customer_id: id, mobile: same ? same.mobile : `91${n}` });
    }
  }
  // Numbers of a customer this website does not have stay as the old software kept them
  theirs.forEach((had, id) => { if (!done.has(id)) had.forEach(h => rows.push({ id: h.id, customer_id: id, mobile: h.mobile })); });
  return rows.sort((a, b) => a.id - b.id);
}

/**
 * The old software bills a month's retail sales of one paper at one rate as a single line (Qty added up).
 * The website may keep one line per sale; those are joined. Subscription lines (with a number) stay as
 * they are, since the old software splits those itself (a rate change in the month).
 */
function oneLinePerSale(lines: any[], lineSno: (row: any) => any) {
  const out: any[] = [];
  const joined = new Map<string, any>();
  const add = (a: any, b: any, name: string) => {
    const key = Object.keys(a).find(k => squash(k) === squash(name));
    if (key) a[key] = round2((Number(a[key]) || 0) + (Number(pick(b, name)) || 0));
  };
  for (const line of lines) {
    const sno = lineSno(line);
    if (sno !== null && sno !== undefined && sno !== '') {
      out.push(line);
      continue;
    }
    const key = [pick(line, 'bill_id'), pick(line, 'publica_id'), Number(pick(line, 'rate')) || 0].join('|');
    const first = joined.get(key);
    if (!first) {
      const copy = { ...line };
      joined.set(key, copy);
      out.push(copy);
      continue;
    }
    for (const name of ['qty', 'total_amt', 'd_charges']) add(first, line, name);
  }
  return out;
}

export function oldSoftwareSpecs(tables: Record<string, any[]>, suffix = fySuffix(), old?: Map<string, OldRows>): OldTableSpec[] {
  const startYear = Number(suffix.slice(0, 4));
  const get = (name: string) => tables[name] || [];
  const details = numberSubscriptions(get('customer_detail'), startYear, old?.get('customer_detail'));
  const headers = get(`billno${suffix}`);
  const lines = get(`bill${suffix}`);
  const deliveries = get(`billdel${suffix}`);
  const receipts = get(`receipt${suffix}`);
  const dueBefore = previousDues(headers, lines, deliveries, receipts);
  // Lines of an older year in the old software's own names keep their own numbers
  const lineSno = (row: any) => ('Customer_id' in row) ? row.sno : details.subscriptionFor(pick(row, 'customer_id'), pick(row, 'publica_id'), pick(row, 'month'))?.sno ?? pick(row, 'sno');
  const label = fyLabel(new Date(Date.UTC(startYear, 5, 1)));
  // The old software keeps mobile numbers in customer_mobile, not in the customer's phone
  const mobilesThere = new Map<number, Set<string>>();
  const kept = old?.get('customer_mobile');
  if (kept) {
    const [c, m] = ['customer_id', 'mobile'].map(n => kept.columns.indexOf(n));
    for (const raw of kept.rows) {
      const id = Number(tokenValue(raw[c]));
      mobilesThere.set(id, (mobilesThere.get(id) || new Set()).add(String(tokenValue(raw[m]) ?? '').replace(/\D/g, '').slice(-10)));
    }
  }
  const phoneHere = (r: any) => {
    // A customer the old software has keeps its own phone: the website keeps the billing number in
    // Hindi_Add too (Customer Master syncs them), and that is where the old software reads it
    const id = Number(pick(r, 'customer_id'));
    if (phoneThere.has(id)) return phoneThere.get(id) ?? '';
    if (newNumbers(r).length) return '';
    const numbers = tenDigitMobiles(pick(r, 'phone'));
    const there = mobilesThere.get(Number(pick(r, 'customer_id')));
    return numbers.length && there && numbers.every(n => there.has(n)) ? '' : pick(r, 'phone');
  };
  // The subscription a stop is for: by its start date, or else the one running on the stop's first day.
  // The old software fills a stop's S_Date and Hawker_id from it.
  const stoppedSubscription = (r: any) => {
    const list = details.lookup.get(`${Number(pick(r, 'customer_id'))}|${pick(r, 'publica_id')}`) || [];
    const start = isoDate(pick(r, 's_date'));
    if (start) return list.find(s => s.start === start);
    const from = isoDate(pick(r, 'temp_from')) || '';
    const running = list.filter(s => s.start <= from && (!s.end || s.end >= from));
    return running.reduce<(typeof list)[number] | undefined>((best, s) => (!best || s.start > best.start ? s : best), undefined);
  };
  // The old software's billing number is the first in Hindi_Add, and customer_mobile follows it. A number
  // new on the website (one the old software has nowhere for the customer) goes there, 10 digits, in
  // place of the first number; the phone stays as the old software has it (Himanshu, 23 Nov 2026).
  const numbersThere = new Map<number, Set<string>>();
  const phoneThere = new Map<number, any>();
  const oldCustomers = old?.get('customer');
  if (oldCustomers) {
    const [c, ph, ha] = ['customer_id', 'phone', 'hindi_add'].map(n => oldCustomers.columns.indexOf(n));
    for (const raw of oldCustomers.rows) {
      const id = Number(tokenValue(raw[c]));
      phoneThere.set(id, tokenValue(raw[ph]));
      numbersThere.set(id, new Set([...tenDigitMobiles(tokenValue(raw[ph])), ...(ha >= 0 ? tenDigitMobiles(tokenValue(raw[ha])) : [])]));
    }
  }
  const newNumbers = (r: any) => {
    const id = Number(pick(r, 'customer_id'));
    const known = new Set([...Array.from(numbersThere.get(id) || []), ...Array.from(mobilesThere.get(id) || []), ...tenDigitMobiles(pick(r, 'hindi_add'))]);
    return tenDigitMobiles(pick(r, 'phone')).filter(n => !known.has(n));
  };
  const hindiAddHere = (r: any) => {
    const text = String(pick(r, 'hindi_add') ?? '');
    const fresh = newNumbers(r);
    if (!fresh.length) return pick(r, 'hindi_add');
    const firstNumber = /(?<!\d)[6-9]\d{9}(?!\d)/;
    return firstNumber.test(text) ? text.replace(firstNumber, fresh.join(' ')) : [fresh.join(' '), text.trim()].filter(Boolean).join(' ');
  };
  const openSubscriptions = new Set(get('customer_detail').filter(d => !isoDate(pick(d, 'c_date'))).map(d => Number(pick(d, 'customer_id'))));

  return [
    {
      name: 'customer',
      mode: 'replace',
      create: "`Customer_id` int(11) NOT NULL auto_increment,\n  `name_eng` varchar(50) default NULL,\n  `Type_Cust` tinyint(1) default NULL,\n  `name_hindi` varchar(50) default NULL,\n  `add1` text,\n  `add2` text,\n  `phone` tinytext,\n  `Security_Deposit` int(11) default NULL,\n  `Type` tinytext,\n  `Priority` int(11) default NULL,\n  `Self_Agent` tinyint(1) default NULL,\n  `FontType` tinyint(1) default NULL,\n  `dueamount` float default NULL,\n  `Region_id` int(11) default NULL,\n  `Paid` text,\n  `Delivery` int(11) default NULL,\n  `Discount` int(11) default NULL,\n  `GovtSupply` tinyint(1) default NULL,\n  `Hindi_Add` text,\n  `Cbal` float default NULL,\n  `pmonth` text,\n  `pyear` text,\n  `is_inactive` tinyint(1) NOT NULL default '0',\n  PRIMARY KEY  (`Customer_id`),\n  KEY `idx_inactive_region` (`is_inactive`,`Region_id`)",
      columns: [
        col('Customer_id'), col('name_eng', 's'), col('Type_Cust'),
        ['name_hindi', 'hindi', r => (pick(r, 'name_hindi') || pick(r, 'name_hindi_unicode') || null)],
        col('add1', 's'), col('add2', 's'), ['phone', 's', phoneHere], col('Security_Deposit'), col('Type', 's'), col('Priority'),
        col('Self_Agent'), col('FontType', 'n', 'font_type'), col('dueamount'), col('Region_id'), col('Paid', 's'), col('Delivery'),
        col('Discount'), col('GovtSupply', 'n', 'govt_supply'), ['Hindi_Add', 'hindi', hindiAddHere], col('Cbal'), col('pmonth', 's'), col('pyear', 's'),
        // Kept by the website once old_software_marks.sql has run; until then a customer with no running paper counts as inactive
        ['is_inactive', 'n', r => pick(r, 'is_inactive') ?? (openSubscriptions.has(Number(pick(r, 'customer_id'))) ? 0 : 1)]
      ],
      rows: get('customer')
    },
    {
      name: 'customer_detail',
      mode: 'replace',
      create: "`sno` int(11) default NULL,\n  `Customer_id` int(11) default NULL,\n  `Publica_id` int(11) default NULL,\n  `Hawker_id` int(11) default NULL,\n  `Qty` int(11) default NULL,\n  `Circulation` tinytext,\n  `S_Date` varchar(10) default NULL,\n  `C_Date` varchar(10) default NULL,\n  `From_Day` text,\n  `Hawk_Sub` tinyint(1) default NULL,\n  `Dis` text,\n  `Dely` int(11) default NULL,\n  KEY `idx_customerid` (`Customer_id`),\n  KEY `idx_hawkerid` (`Hawker_id`),\n  KEY `idx_publicaid` (`Publica_id`)",
      columns: [
        ['sno', 'n', r => r.sno], ...['Customer_id', 'Publica_id', 'Hawker_id', 'Qty'].map(n => [n, 'n', (r: any) => pick(r.row, n)] as Column),
        ['Circulation', 's', r => pick(r.row, 'circulation')], ['S_Date', 'dmy', r => pick(r.row, 's_date')], ['C_Date', 'dmy', r => pick(r.row, 'c_date')],
        ['From_Day', 's', r => pick(r.row, 'from_day')], ['Hawk_Sub', 'n', r => Number(pick(r.row, 'hawk_sub')) || -1], ['Dis', 's', r => pick(r.row, 'dis') ?? ''], ['Dely', 'n', r => pick(r.row, 'dely')]
      ],
      rows: details.numbered
    },
    {
      name: 'customer_mobile',
      mode: 'replace',
      create: "`id` int(11) NOT NULL auto_increment,\n  `customer_id` int(11) default NULL,\n  `mobile` varchar(15) default NULL,\n  PRIMARY KEY  (`id`),\n  UNIQUE KEY `uk_cust_mobile` (`customer_id`,`mobile`),\n  KEY `customer_id` (`customer_id`),\n  KEY `idx_custid` (`customer_id`)",
      columns: [col('id'), col('customer_id'), col('mobile', 's')],
      rows: customerMobiles(get('customer'), old?.get('customer_mobile'), old?.get('customer'))
    },
    {
      name: 'hawker',
      mode: 'replace',
      create: "`Hawker_id` int(11) NOT NULL auto_increment,\n  `name` varchar(50) default NULL,\n  `address` text,\n  `city` varchar(50) default NULL,\n  `phone` tinytext,\n  `mobile` tinytext,\n  `Region_id` int(11) default NULL,\n  PRIMARY KEY  (`Hawker_id`)",
      columns: [col('Hawker_id'), col('name', 's'), col('address', 's'), col('city', 's'), col('phone', 's'), col('mobile', 's'), col('Region_id')],
      rows: get('hawker')
    },
    {
      name: 'publication',
      mode: 'replace',
      create: "`Publica_id` int(11) NOT NULL auto_increment,\n  `Public_name` varchar(50) default NULL,\n  `TypeP` varchar(15) default NULL,\n  `Publish_id` int(11) default NULL,\n  `Abrv` varchar(5) default NULL,\n  `Circulation` varchar(15) default NULL,\n  `Duration` tinytext,\n  `MagzineDay` tinytext,\n  `MagzineMonth` tinytext,\n  `ChrDel` tinyint(1) default NULL,\n  `Pub_Hindi` text,\n  PRIMARY KEY  (`Publica_id`)",
      columns: [
        col('Publica_id'), col('Public_name', 's'), col('TypeP', 's', 'type_p'), col('Publish_id'), col('Abrv', 's'), col('Circulation', 's'),
        ['Duration', 's', () => null], col('MagzineDay', 's', 'magzine_day'), col('MagzineMonth', 's', 'magzine_month'), col('ChrDel', 'n', 'chr_del'), col('Pub_Hindi', 'hindi')
      ],
      rows: get('publication')
    },
    {
      name: 'publisher',
      mode: 'replace',
      create: "`Publish_id` int(11) NOT NULL auto_increment,\n  `name` varchar(50) default NULL,\n  `address` text,\n  `city` varchar(50) default NULL,\n  `state` varchar(50) default NULL,\n  `pincode` tinytext,\n  `phone` tinytext,\n  `mobile` tinytext,\n  `fax` tinytext,\n  `email` text,\n  `Website` text,\n  `Category` tinytext,\n  `Type` tinytext,\n  PRIMARY KEY  (`Publish_id`)",
      columns: [col('Publish_id'), ...['name', 'address', 'city', 'state', 'pincode', 'phone', 'mobile', 'fax', 'email', 'Website', 'Category', 'Type'].map(n => col(n, 's'))],
      rows: get('publisher')
    },
    {
      name: 'regiond',
      mode: 'replace',
      create: "`Region_id` int(11) NOT NULL auto_increment,\n  `Region_name` varchar(50) default NULL,\n  PRIMARY KEY  (`Region_id`)",
      columns: [col('Region_id'), col('Region_name', 's')],
      rows: get('regiond')
    },
    {
      name: 'collect',
      mode: 'replace',
      create: "`Collect_id` int(11) NOT NULL auto_increment,\n  `name` varchar(50) default NULL,\n  `address` text,\n  `city` varchar(50) default NULL,\n  `phone` tinytext,\n  `mobile` tinytext,\n  PRIMARY KEY  (`Collect_id`)",
      columns: [col('Collect_id'), ...['name', 'address', 'city', 'phone', 'mobile'].map(n => col(n, 's'))],
      rows: get('collect')
    },
    {
      name: 'rate',
      mode: 'replace',
      create: "`Publica_id` int(11) default NULL,\n  `Rate` float default NULL,\n  `Dayofweek` int(11) default NULL",
      columns: [col('Publica_id'), col('Rate'), col('Dayofweek')],
      // Repeated rows for one paper and day: billing here takes the first, so that one goes
      rows: get('rate').filter((r, i, all) => all.findIndex(o => pick(o, 'publica_id') === pick(r, 'publica_id') && pick(o, 'dayofweek') === pick(r, 'dayofweek')) === i)
    },
    {
      name: 'ratechange',
      mode: 'replace',
      create: "`Publica_id` int(11) default NULL,\n  `OldRate` float default NULL,\n  `NewRate` float default NULL,\n  `Dated` date default NULL,\n  `Dayofweek` int(11) default NULL",
      columns: [col('Publica_id'), col('OldRate'), col('NewRate'), ['Dated', 'date', r => pick(r, 'effective_date') ?? pick(r, 'dated')], col('Dayofweek')],
      rows: get('ratechange')
    },
    {
      name: 'holiday',
      mode: 'replace',
      create: "`Oc_Date` varchar(10) default NULL,\n  `Occasion` tinytext,\n  `Publica_id` int(11) default NULL",
      columns: [['Oc_Date', 'dmy', r => pick(r, 'oc_date') ?? pick(r, 'dated')], ['Occasion', 's', r => pick(r, 'occasion') ?? pick(r, 'remark') ?? ''], col('Publica_id')],
      rows: get('holiday')
    },
    {
      name: 'publicationdis',
      mode: 'replace',
      create: "`Publica_id` int(11) default NULL,\n  `FromDate` date default NULL,\n  `ToDate` date default NULL",
      columns: [col('Publica_id'), ['FromDate', 'date', r => pick(r, 'entry_date')], ['ToDate', 'date', r => pick(r, 'oc_date')]],
      rows: get('publicationdis')
    },
    {
      name: 'publicationsup',
      mode: 'replace',
      create: "`Publica_id` int(11) default NULL,\n  `PublicaSup_id` int(11) default NULL,\n  `Month` text,\n  `Year` text,\n  `Region_id` int(11) default NULL",
      columns: [col('Publica_id'), col('PublicaSup_id'), ['Month', 's', r => oldMonth(pick(r, 'month'))], col('Year', 's'), col('Region_id')],
      rows: get('publicationsup')
    },
    {
      name: `discontinue${suffix}`,
      mode: 'replace',
      create: "`Discontinue_id` int(11) NOT NULL auto_increment,\n  `SNo` int(11) default NULL,\n  `EntryDate` varchar(10) default NULL,\n  `Customer_id` int(11) default NULL,\n  `Publica_id` int(11) default NULL,\n  `Temp_Perma` varchar(1) default NULL,\n  `Temp_From` date default NULL,\n  `Temp_To` date default NULL,\n  `S_Date` varchar(10) default NULL,\n  `C_Date` varchar(10) default NULL,\n  `Hawker_id` int(11) default NULL,\n  PRIMARY KEY  (`Discontinue_id`)",
      columns: [
        col('Discontinue_id'), col('SNo', 'n', 'sno'), ['EntryDate', 'dmy', r => pick(r, 'entry_date')], col('Customer_id'), col('Publica_id'),
        ['Temp_Perma', 's', r => (/^p/i.test(String(pick(r, 'temp_perma') || '')) ? 'P' : 'T')],
        ['Temp_From', 'date', r => pick(r, 'temp_from')], ['Temp_To', 'date', r => pick(r, 'temp_to')],
        ['S_Date', 'dmy', r => pick(r, 's_date') || stoppedSubscription(r)?.start || null],
        // A temporary stop closes nothing: the old software leaves its C_Date NULL
        ['C_Date', 's', r => (isoDate(pick(r, 'c_date')) ? dmy(pick(r, 'c_date')) : null)],
        ['Hawker_id', 'n', r => pick(r, 'hawker_id') ?? stoppedSubscription(r)?.hawker ?? null]
      ],
      rows: perPaperStops(get('discontinue').filter(r => r.financial_year === label || (!r.financial_year && suffix === fySuffix())), get('customer_detail'))
    },
    {
      name: `billno${suffix}`,
      mode: 'replace',
      create: "`Bill_id` int(11) NOT NULL auto_increment,\n  `Customer_id` int(11) default NULL,\n  `Region_id` int(11) default NULL,\n  `Due_Amt` float default NULL,\n  `Del_Amt` float default NULL,\n  `Dis_Amt` float default NULL,\n  `Month` text,\n  `year` text,\n  `Balance` float default NULL,\n  PRIMARY KEY  (`Bill_id`),\n  KEY `idx_custid_month` (`Customer_id`,`Month`(10))",
      columns: [
        col('Bill_id'), col('Customer_id'), col('Region_id'),
        // An older year still in the old software's own names was billed there, so its figures stay as they are
        ['Due_Amt', 'n', r => ('Due_Amt' in r ? r.Due_Amt : monthCode(pick(r, 'month')) === 'due' ? pick(r, 'due_amt') : null)],
        ['Del_Amt', 'n', r => ('Del_Amt' in r ? r.Del_Amt : orNull(pick(r, 'del_amt')))], ['Dis_Amt', 'n', r => ('Dis_Amt' in r ? r.Dis_Amt : orNull(pick(r, 'dis_amt')))],
        ['Month', 's', r => oldMonth(pick(r, 'month'))], ['year', 's', r => yearOf(r, startYear)],
        ['Balance', 'n', r => ('Balance' in r ? r.Balance : monthCode(pick(r, 'month')) === 'due' ? orNull(pick(r, 'balance')) : dueBefore(r))]
      ],
      rows: headers
    },
    {
      name: `bill${suffix}`,
      mode: 'replace',
      create: "`Bill_id` int(11) default NULL,\n  `Customer_id` int(11) default NULL,\n  `Publica_id` int(11) default NULL,\n  `Region_id` int(11) default NULL,\n  `Qty` int(11) default NULL,\n  `Rate` float default NULL,\n  `D_Charges` float default NULL,\n  `TotalAmt` float default NULL,\n  `Month` text,\n  `year` text,\n  `sno` int(11) default NULL,\n  KEY `idx_custid_month` (`Customer_id`,`Month`(10))",
      columns: [
        col('Bill_id'), col('Customer_id'), col('Publica_id'), col('Region_id'), col('Qty'), col('Rate'), col('D_Charges'),
        col('TotalAmt', 'n', 'total_amt'), ['Month', 's', r => oldMonth(pick(r, 'month'))], ['year', 's', r => yearOf(r, startYear)], ['sno', 'n', lineSno]
      ],
      rows: oneLinePerSale(lines, lineSno)
    },
    {
      name: `billdel${suffix}`,
      mode: 'replace',
      create: "`Customer_id` int(11) default NULL,\n  `Region_id` int(11) default NULL,\n  `Publica_id` int(11) default NULL,\n  `month` text,\n  `year` text,\n  `Dely` int(11) default NULL,\n  `sno` int(11) default NULL,\n  KEY `idx_custid_month` (`Customer_id`,`month`(10))",
      columns: [col('Customer_id'), col('Region_id'), col('Publica_id'), ['month', 's', r => oldMonth(pick(r, 'month'))], ['year', 's', r => yearOf(r, startYear)], col('Dely'), ['sno', 'n', lineSno]],
      rows: deliveries
    },
    {
      name: `receipt${suffix}`,
      mode: 'replace',
      create: "`Receipt_id` int(11) NOT NULL auto_increment,\n  `Bill_id` int(11) default NULL,\n  `ReceiptNo` int(11) default NULL,\n  `ManualRepNo` int(11) default NULL,\n  `BillDate` varchar(10) default NULL,\n  `BillAmt` float default NULL,\n  `MalRecpDt` varchar(10) default NULL,\n  `Month` tinytext,\n  `Year` tinytext,\n  `DueAmt` float default NULL,\n  `MalRecpAmt` float default NULL,\n  `Balance` float default NULL,\n  `LessAmt` float default NULL,\n  `RAmt` float default NULL,\n  `ChequeNo` tinytext,\n  `ChequeDate` varchar(10) default NULL,\n  `Debit` float default NULL,\n  `Credit` float default NULL,\n  `Cash_Chq` tinytext,\n  `Narr` text,\n  `customer_id` int(11) default NULL,\n  PRIMARY KEY  (`Receipt_id`),\n  KEY `idx_custid` (`customer_id`)",
      columns: [
        // A receipt made or restored here keeps its book details in remarks; an older year's has the old columns
        ['Receipt_id', 'n', r => first(r.id, pick(r, 'Receipt_id'))], ['Bill_id', 'n', r => first(remarksOf(r).bill_no, pick(r, 'Bill_id'))],
        ['ReceiptNo', 'n', r => first(r.recp_no, pick(r, 'ReceiptNo'))],
        ['ManualRepNo', 'n', r => first(remarksOf(r).manual_rep_no, remarksOf(r).mal_rep_no, pick(r, 'ManualRepNo'))],
        ['BillDate', 'dmy', r => first(r.recp_date, pick(r, 'BillDate'))], ['BillAmt', 'n', r => first(r.bill_amt, pick(r, 'BillAmt'))],
        ['MalRecpDt', 'dmy', r => first(remarksOf(r).mal_recp_dt, pick(r, 'MalRecpDt'), r.recp_date)],
        ['Month', 's', r => oldMonth(pick(r, 'month'))], ['Year', 's', r => yearOf(r, startYear)], ['DueAmt', 'n', r => pick(r, 'DueAmt') ?? null],
        ['MalRecpAmt', 'n', r => first(r.mal_recp_amt, pick(r, 'MalRecpAmt'))],
        ['Balance', 'n', r => first(remarksOf(r).balance, pick(r, 'Balance'), 0)], ['LessAmt', 'n', r => first(pick(r, 'less_amt'), 0)],
        ['RAmt', 'n', r => first(savedDetail(r, 'r_amt'), pick(r, 'RAmt')) ?? null],
        ['ChequeNo', 's', r => first(remarksOf(r).cheque_no, pick(r, 'ChequeNo')) ?? ''],
        ['ChequeDate', 's', r => (isoDate(remarksOf(r).cheque_date) ? dmy(remarksOf(r).cheque_date) : first(pick(r, 'ChequeDate'), '__/__/____'))],
        ['Debit', 'n', r => first(pick(r, 'Debit'), r.bill_amt)], ['Credit', 'n', r => first(pick(r, 'Credit'), r.mal_recp_amt)],
        ['Cash_Chq', 's', r => first(remarksOf(r).cash_chq, pick(r, 'Cash_Chq'), 'Cash')],
        ['Narr', 's', r => plainNarration(first(remarksOf(r).narr, pick(r, 'Narr'), ''))], ['customer_id', 'n', r => pick(r, 'customer_id')]
      ],
      rows: receipts
    },
    {
      name: `retailsale${suffix}`,
      mode: 'replace',
      create: "`Retail_id` int(11) NOT NULL auto_increment,\n  `Vr_Date` date default NULL,\n  `Customer_id` int(11) default NULL,\n  `Publica_id` int(11) default NULL,\n  `Copies` int(11) default NULL,\n  `Rate` float default NULL,\n  `Amt` float default NULL,\n  `Narr` text,\n  PRIMARY KEY  (`Retail_id`)",
      columns: [col('Retail_id'), col('Vr_Date', 'date'), col('Customer_id'), col('Publica_id'), col('Copies'), col('Rate'), col('Amt'), col('Narr', 's')],
      // A sale dated in another year (last year's copied in) is that year's, not this one's
      rows: get(`retailsale${suffix}`).filter(r => {
        const day = isoDate(pick(r, 'vr_date'));
        return !day || (day >= `${startYear}-04-01` && day <= `${startYear + 1}-03-31`);
      })
    },
    {
      name: `receiptissue${suffix}`,
      mode: 'replace',
      create: "`sno` int(11) default NULL,\n  `Collect_id` int(11) default NULL,\n  `ReceiptFrom` text,\n  `ReceiptTo` text,\n  `IssueDate` date default NULL,\n  `RecDate` date default NULL",
      columns: [col('sno'), col('Collect_id'), col('ReceiptFrom', 's'), col('ReceiptTo', 's'), col('IssueDate', 'date'), col('RecDate', 'date')],
      rows: get(`receiptissue${suffix}`)
    }
  ];
}

// Every year the old software has tables for, from 2007-08 to the running one
// A year the old software had already closed when its history was saved here (historyYear is the year it
// was saved in): the old software's own copy is the right one. A year worked on here, such as 2026-27,
// always comes from this website, even after it closes.
export const isClosedYear = (year: string | null, historyYear: string) => !!year && !!historyYear && year < historyYear;

export function oldSoftwareYears(): string[] {
  const years: string[] = [];
  for (let start = 2007; start <= Number(fySuffix().slice(0, 4)); start++) years.push(`${start}${start + 1}`);
  return years;
}

const YEARLY = ['billno', 'bill', 'billdel', 'receipt', 'retailsale', 'receiptissue'];
const MASTERS = ['customer', 'customer_detail', 'hawker', 'publication', 'publisher', 'regiond', 'collect', 'rate', 'ratechange',
  'holiday', 'publicationdis', 'publicationsup', 'discontinue'];

// The tables the export reads from this website; years it has no table for are skipped
export function oldSoftwareSourceTables(years = oldSoftwareYears()): string[] {
  return [...MASTERS, ...years.flatMap(year => YEARLY.map(name => `${name}${year}`))];
}

// A database name MySQL takes as it is: letters, digits and _
export const validDatabaseName = (name: string) => /^[A-Za-z0-9_]{1,64}$/.test(name);

// The file's opening. It makes the database and uses it: test (the live one), or another name such as
// test_check to restore next to the live one and compare before replacing it.
export function oldHeader(database = 'test'): string {
  if (!validDatabaseName(database)) throw new Error(`Database name "${database}" can only have letters, digits and _`);
  return OLD_HEADER.replace(/\btest\b/g, database);
}

export const OLD_HEADER = [
  '-- MySQL Administrator dump 1.4\n--\n-- ------------------------------------------------------\n-- Made by the Aryan News Agency website\n\n\n',
  '/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;\n/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;\n/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;\n/*!40101 SET NAMES utf8 */;\n\n',
  "/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;\n/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;\n/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;\n\n\n",
  '--\n-- Create schema test\n--\n\nCREATE DATABASE /*!32312 IF NOT EXISTS*/ test;\nUSE test;\n\n'
].join('');
// The old software's view and function, then the closing settings
export const OLD_FOOTER = (schema as { tail: string }).tail +
  '/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;\n/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;\n/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;\n/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;\n/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;\n/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;\n';

const OLD_TABLES = (schema as { tables: { name: string; body: string; engine: string }[] }).tables;

export interface OldFileCount {
  filled: string[];
  // Taken whole from the old software's history kept on the website (older years, its own tables)
  copied: string[];
  empty: string[];
  // Things in the website's data the file had to work around, for staff to look at
  notes?: string[];
  // The old software's rules, checked on every row this file adds or changes
  rules?: RuleResult[];
}

// Where each table's part of an old software dump begins and ends, so it can be copied byte for byte
const SECTION = /\r?\n--\r?\n-- (?:Table structure for table `[^`]*`\.`([^`]+)`|View structure for view|Temporary table structure|Function|Procedure|Definition of)/g;

export async function indexOldSections(file: Blob): Promise<Map<string, [number, number]>> {
  const PIECE = 16 * 1024 * 1024;
  const sections = new Map<string, [number, number]>();
  let open: { name: string; start: number } | null = null;
  const close = (end: number) => {
    if (open) sections.set(open.name, [open.start, end]);
    open = null;
  };
  let carry = '';
  let carryAt = 0;
  for (let offset = 0; offset < file.size; offset += PIECE) {
    const bytes = new Uint8Array(await file.slice(offset, offset + PIECE).arrayBuffer());
    let piece = '';
    for (let i = 0; i < bytes.length; i += 32768) piece += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768) as unknown as number[]);
    const text = carry + piece;
    const base = carryAt;
    // A marker cut by the piece's end is found in the next round
    const limit = offset + PIECE >= file.size ? text.length : Math.max(0, text.length - 200);
    SECTION.lastIndex = 0;
    for (let m = SECTION.exec(text); m && m.index < limit; m = SECTION.exec(text)) {
      const start = base + m.index + m[0].indexOf('-');
      close(start);
      if (m[1]) open = { name: m[1].toLowerCase(), start };
    }
    carry = text.slice(limit);
    carryAt = base + limit;
  }
  close(file.size);
  return sections;
}

/**
 * One part of a complete backup for the old software, made from this website alone: the master
 * tables (year = null) or one year's tables. Every table the old software has (oldSoftwareSchema.json,
 * its structure only, from its 1 Nov 2026 backup) is written in its own layout; tables this website
 * keeps are filled from it, the rest go in empty so the old software still opens.
 * The file is OLD_HEADER, the masters, each year in turn, then OLD_FOOTER.
 */
export function* oldSoftwarePart(
  tables: Record<string, any[]>,
  year: string | null,
  count: OldFileCount,
  inHistory: (name: string) => boolean = () => false,
  old: Map<string, OldRows> = new Map(),
  historyYear = ''
): Generator<string | { copy: string }> {
  const specs = new Map(oldSoftwareSpecs(tables, year || fySuffix(), old).map(s => [s.name.toLowerCase(), s]));
  const lost = new Set<string>();
  if (year && old.has(`billno${year}`)) billNumbers(specs, year, old.get(`billno${year}`)!, lost);
  // What the website's data has that the old software cannot take as it is
  const notes = (count.notes = count.notes || []);
  if (year && !isClosedYear(year, historyYear)) {
    const sales = tables[`retailsale${year}`] || [];
    const kept = specs.get(`retailsale${year}`)?.rows.length ?? sales.length;
    if (sales.length > kept) notes.push(`retailsale${year}: ${sales.length - kept} बिक्री दूसरे साल की तारीख की है, फाइल में नहीं डाली गई`);
    const label = fyLabel(new Date(Date.UTC(Number(year.slice(0, 4)), 5, 1)));
    const allPapers = (tables.discontinue || []).filter(r => !Number(pick(r, 'publica_id')) && (r.financial_year === label || (!r.financial_year && year === fySuffix())));
    if (allPapers.length) notes.push(`${allPapers.length} "सभी पेपर" बंद (customer ${allPapers.slice(0, 5).map(r => pick(r, 'customer_id')).join(', ')}) हर पेपर की अलग लाइन बनकर गए`);
  }
  // A name ending in a date, like customer_backup_20261028, is not a year's table
  const years = oldSoftwareYears();
  const mine = (name: string) => (year ? name.endsWith(year) : !years.some(y => name.endsWith(y)));
  const layouts = OLD_TABLES.filter(t => mine(t.name.toLowerCase()));
  // A year the old software never had, such as one opened on this website after it stopped
  for (const [name, spec] of Array.from(specs)) {
    if (mine(name) && spec.rows.length && !layouts.some(t => t.name.toLowerCase() === name)) {
      layouts.push({ name: spec.name, body: '  ' + spec.create, engine: 'ENGINE=MyISAM DEFAULT CHARSET=latin1' });
    }
  }

  for (const table of layouts) {
    const name = table.name;
    const spec = specs.get(name.toLowerCase());
    // Nothing here for it, but the old software's history has it: that part goes in as it is
    // A closed year is the old software's own: it goes in exactly as the old software kept it
    if ((!(spec && spec.rows.length) || isClosedYear(year, historyYear)) && inHistory(name.toLowerCase())) {
      yield { copy: name.toLowerCase() };
      count.copied.push(name);
      continue;
    }
    yield `--\n-- Table structure for table \`test\`.\`${name}\`\n--\n\nDROP TABLE IF EXISTS \`${name}\`;\nCREATE TABLE \`${name}\` (\n${table.body}\n) ${table.engine};\n\n`;
    yield `--\n-- Dumping data for table \`test\`.\`${name}\`\n--\n\n/*!40000 ALTER TABLE \`${name}\` DISABLE KEYS */;\n`;
    if (spec && spec.rows.length) {
      // Only the columns this table's layout has (one old year's receipts have no RAmt)
      const present = new Set(Array.from(table.body.matchAll(/^\s*`([^`]+)`/gm), m => m[1].toLowerCase()));
      const columns = spec.columns.filter(c => present.has(c[0].toLowerCase()));
      const names = columns.map(c => `\`${c[0]}\``).join(',');
      const history = old.get(name.toLowerCase());
      const made = history ? withOldValues(name, table.body, columns, spec.rows, history) : null;
      // What this export adds to or changes in the old software's data, table by table
      if (made) (count.rules = count.rules || []).push(...vb6RuleCheck(name, made.names, made.checked, history));
      if (made && made.gone.length) notes.push(`${name}: ${made.gone.length} पुरानी लाइन ऐप में नहीं है (हटाई/दोबारा बनी), फाइल में नहीं डाली: ${made.gone.slice(0, 10).join(', ')}${made.gone.length > 10 ? ' …' : ''}`);
      if (made && (made.added || made.changed || made.left)) {
        notes.push(`${name}: ${made.added} नई लाइन${made.newIds.length ? ` (${made.newIds.slice(0, 15).join(', ')}${made.newIds.length > 15 ? ' …' : ''})` : ''}, ${made.changed} बदली`
          + (made.left ? `, ${made.left} वेबसाइट लाइन छोड़ी (वह महीना पुराने सॉफ्टवेयर में बना है)` : ''));
      }
      const all = made
        ? made.out
        : spec.rows.map(row => ' (' + columns.map(([, kind, value]) => sqlValue(value(row), kind)).join(',') + ')');
      for (let i = 0; i < all.length; i += BATCH) {
        yield `INSERT INTO \`${name}\` (${names}) VALUES \n${all.slice(i, i + BATCH).join(',\n')};\n`;
      }
      count.filled.push(name);
    } else {
      count.empty.push(name);
    }
    yield `/*!40000 ALTER TABLE \`${name}\` ENABLE KEYS */;\n\n\n`;
  }
  // Known only once the rows are written
  if (lost.size) notes.push(`${lost.size} रसीद/बिल लाइन का बिल उसी ग्राहक का नहीं मिला: ${Array.from(lost).slice(0, 5).join('; ')}`);
}

// ---------------------------------------------------------------------------------------------
// Rule check: every row this export adds to, or changes in, the old software's data is checked
// against how the old software itself writes that table (Himanshu's reviews, Nov 2026). Rows the
// old software has and that are written as it has them are not checked: they are its own.
// ---------------------------------------------------------------------------------------------
export interface RuleResult { rule: string; ok: boolean; detail?: string }
const VB6_MONTH_NAMES = new Set(['April', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'March', 'Dues']);
const DMY = /^\d{2}\/\d{2}\/\d{4}$/;
// Tables whose new rows take the old software's next number (MAX+1)
const NEXT_NUMBER: Record<string, string> = { receipt: 'receipt_id', retailsale: 'retail_id', billno: 'bill_id', customer_mobile: 'id', discontinue: 'discontinue_id' };

export function vb6RuleCheck(table: string, names: string[], rows: { tokens: string[]; isNew: boolean; was?: string[] }[], old: OldRows | undefined): RuleResult[] {
  const base = table.toLowerCase().replace(/\d{8}$/, '');
  const at = (n: string) => names.indexOf(n);
  const raw = (r: { tokens: string[] }, n: string) => (at(n) >= 0 ? r.tokens[at(n)] : undefined);
  const val = (r: { tokens: string[] }, n: string) => { const t = raw(r, n); return t === undefined ? undefined : tokenValue(t); };
  const fresh = rows.filter(r => r.isNew);
  const results: RuleResult[] = [];
  const rule = (name: string, list: typeof rows, bad: (r: (typeof rows)[number]) => boolean, show: (r: (typeof rows)[number]) => string) => {
    if (!list.length) return;
    const wrong = list.filter(bad);
    results.push({ rule: `${table}: ${name}`, ok: !wrong.length, detail: wrong.length ? `${wrong.length} गलत: ${wrong.slice(0, 5).map(show).join(', ')}` : undefined });
  };
  const who = (r: { tokens: string[] }) => String(val(r, 'customer_id') ?? val(r, names[0]) ?? '?');

  // New numbers continue from the old software's highest, one after another, never used twice
  const pk = NEXT_NUMBER[base];
  if (pk && at(pk) >= 0 && fresh.length && old) {
    const oi = old.columns.indexOf(pk);
    const highest = oi >= 0 ? old.rows.reduce((h, r) => Math.max(h, Number(tokenValue(r[oi])) || 0), 0) : 0;
    const ids = fresh.map(r => Number(val(r, pk))).sort((a, b) => a - b);
    const expected = ids.map((_, i) => highest + 1 + i);
    const okIds = ids.every((id, i) => id === expected[i]);
    results.push({ rule: `${table}: नया ${pk} = MAX+1 (${highest + 1} से)`, ok: okIds, detail: okIds ? undefined : `मिले: ${ids.slice(0, 5).join(', ')}` });
  }
  // Month names the old software's way (Nov, Sept, July...)
  if (['bill', 'billno', 'billdel', 'receipt', 'publicationsup'].includes(base) && at('month') >= 0) {
    rule('महीने का नाम VB6 जैसा (Nov, Sept...)', rows, r => !VB6_MONTH_NAMES.has(String(val(r, 'month') ?? '')), r => `${who(r)} "${val(r, 'month')}"`);
  }
  if (base === 'customer_detail') {
    rule('Hawk_Sub = -1', fresh, r => Number(val(r, 'hawk_sub')) !== -1, who);
    rule('S_Date भरी (dd/mm/yyyy)', fresh, r => !DMY.test(String(val(r, 's_date') ?? '')), who);
  }
  if (base === 'discontinue') {
    rule('S_Date भरी (उस दिन चालू पेपर से)', fresh, r => !DMY.test(String(val(r, 's_date') ?? '')), r => `ग्राहक ${who(r)} पेपर ${val(r, 'publica_id')}`);
    rule('Hawker_id भरा', fresh, r => !Number(val(r, 'hawker_id')), who);
    rule('Temp_Perma T या P', fresh, r => !['T', 'P'].includes(String(val(r, 'temp_perma'))), who);
    rule('अस्थायी बंद में C_Date NULL', fresh.filter(r => val(r, 'temp_perma') === 'T'), r => raw(r, 'c_date') !== 'NULL', who);
  }
  if (base === 'receipt') {
    rule("ChequeNo खाली '' (NULL नहीं)", fresh, r => raw(r, 'chequeno') === 'NULL', who);
    rule('Cash_Chq भरा', fresh, r => !val(r, 'cash_chq'), who);
    rule('ReceiptNo भरा', fresh, r => !Number(val(r, 'receiptno')), who);
  }
  if (base === 'publication') rule('Duration NULL', rows, r => raw(r, 'duration') !== 'NULL', r => String(val(r, 'publica_id')));
  // Existing supplement rows are never rewritten
  if (base === 'publicationsup') rule('पुरानी लाइनें नहीं बदलीं', rows.filter(r => !r.isNew), () => true, r => `${val(r, 'publica_id')} ${val(r, 'month')} ${val(r, 'region_id')}`);
  if (base === 'customer_mobile') rule('मोबाइल = 91 + 10 अंक', fresh, r => !/^91[6-9]\d{9}$/.test(String(val(r, 'mobile') ?? '')), r => `${val(r, 'customer_id')} ${val(r, 'mobile')}`);
  if (base === 'customer') {
    // The billing number is the first in Hindi_Add: 10 digits, no 91, never 11 digits
    // Only numbers this file brings: a wrong number the old software already had is its own
    const digitRuns = (text: any) => Array.from(String(text ?? '').matchAll(/\d{7,}/g), m => m[0]);
    const added = (r: (typeof rows)[number]) => {
      const before = new Set(r.was && at('hindi_add') >= 0 ? digitRuns(tokenValue(r.was[at('hindi_add')])) : []);
      return digitRuns(val(r, 'hindi_add')).filter(d => !before.has(d));
    };
    rule('Hindi_Add में नया मोबाइल 10 अंक', rows, r => added(r).some(d => d.length !== 10), r => `${val(r, 'customer_id')} ${added(r).find(d => d.length !== 10)}`);
  }
  return results;
}
