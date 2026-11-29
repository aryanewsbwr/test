// Makes the font block put inside every WhatsApp bill picture small, without changing how the bill looks.
//
// Google sends Inter and Noto Sans Devanagari as variable fonts: one file per alphabet, listed again for every
// weight (400, 500, 600 ...). html-to-image copies the file into the picture once per listing, so each picture
// carried the same file 4-5 times, plus Russian, Greek and Vietnamese files the bill never uses.
//
// 1. Listings that differ only in weight and point to the same file become one listing with a weight range
//    (e.g. 400 800). Only done when the weights are a full 100-step run, so every weight the bill asks for is
//    drawn exactly as before.
// 2. A listing is dropped only when none of the letters on the bills fall in its unicode-range; the browser
//    would never have used it.
// If anything looks unexpected the original text is returned unchanged.

type Face = { family: string; style: string; weight: number; src: string; range: string; rest: string; text: string };

function parseRange(range: string): [number, number][] {
  return range.split(',').map(p => p.trim().replace(/^U\+/i, '')).filter(Boolean).map(p => {
    if (p.includes('?')) return [parseInt(p.replace(/\?/g, '0'), 16), parseInt(p.replace(/\?/g, 'F'), 16)] as [number, number];
    const [a, b] = p.split('-');
    return [parseInt(a, 16), parseInt(b ?? a, 16)] as [number, number];
  });
}

function rangeUsed(range: string, codes: number[]): boolean {
  if (!range) return true;
  const parts = parseRange(range);
  if (parts.some(([a, b]) => isNaN(a) || isNaN(b))) return true;
  return codes.some(c => parts.some(([a, b]) => c >= a && c <= b));
}

// Splits "a: b; c: url(\"data:x;base64,..\")" on the semicolons that are outside quotes and brackets
function declarations(body: string): [string, string][] {
  const parts: string[] = [];
  let cur = '', depth = 0, quote = '';
  for (const ch of body) {
    if (quote) { if (ch === quote) quote = ''; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ';' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts.map(p => p.trim()).filter(Boolean).map(p => {
    const i = p.indexOf(':');
    return [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1).trim()] as [string, string];
  });
}

export function trimFontEmbedCSS(css: string, billText: string): string {
  try {
    const blocks = css.match(/@font-face\s*\{[^}]*\}/g);
    if (!blocks || !blocks.length) return css;
    // Anything other than @font-face rules: leave the text alone
    if (css.replace(/@font-face\s*\{[^}]*\}/g, '').trim() !== '') return css;

    const codes = Array.from(new Set(Array.from(billText).map(ch => ch.codePointAt(0)!)));
    const faces: Face[] = [];
    for (const text of blocks) {
      const body = text.slice(text.indexOf('{') + 1, text.lastIndexOf('}'));
      const decl = declarations(body);
      if (decl.some(([k]) => !k)) return css;
      const get = (k: string) => decl.find(d => d[0] === k)?.[1] || '';
      const weightRaw = get('font-weight');
      const src = get('src');
      if (!src) return css;
      const rest = decl.filter(([k]) => k !== 'font-weight' && k !== 'src' && k !== 'unicode-range').map(([k, v]) => `${k}: ${v}`).join('; ');
      faces.push({
        family: get('font-family'),
        style: get('font-style') || 'normal',
        weight: /^\d+$/.test(weightRaw) ? Number(weightRaw) : NaN,
        src,
        range: get('unicode-range'),
        rest,
        text
      });
    }

    const out: string[] = [];
    const groups = new Map<string, Face[]>();
    for (const f of faces) {
      if (!rangeUsed(f.range, codes)) continue;
      if (isNaN(f.weight)) { out.push(f.text); continue; }
      const key = [f.family, f.style, f.src, f.range, f.rest].join('|');
      const g = groups.get(key);
      if (g) g.push(f); else groups.set(key, [f]);
    }
    for (const g of Array.from(groups.values())) {
      const weights = Array.from(new Set(g.map(f => f.weight))).sort((a, b) => a - b);
      const full = weights.every((w, i) => i === 0 || w - weights[i - 1] === 100);
      if (weights.length > 1 && full) {
        const f = g[0];
        out.push(`@font-face { ${f.rest}; font-weight: ${weights[0]} ${weights[weights.length - 1]}; src: ${f.src}${f.range ? `; unicode-range: ${f.range}` : ''}; }`);
      } else {
        g.forEach(f => out.push(f.text));
      }
    }
    return out.join('\n');
  } catch {
    return css;
  }
}
