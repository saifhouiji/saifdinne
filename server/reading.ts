import { normalize, parseMilli } from '../shared/units.ts';
import { multiplies, type Box, type DocKind, type Totals } from '../shared/documents.ts';

/**
 * Turns the words found on a photographed page into a proposal. It never invents a value: what cannot be read stays null.
 * Layouts differ with every supplier, so columns are not found by their titles alone. A quantity, a price and an amount
 * recognise each other, because one times the other gives the third.
 */
export interface Word { text: string; confidence: number; x0: number; y0: number; x1: number; y1: number }
export interface TextLine { x0: number; y0: number; x1: number; y1: number }
export interface Page { width: number; height: number; words: Word[]; /** Baselines, to follow a page that is not flat. */ baselines: TextLine[] }
export interface ReadLine { uncertain?: boolean; ref: string; label: string; qty: number | null; price: number | null; amount: number | null; vat: number | null; box: Box }
export interface Reading { kind: DocKind | null; number: string; date: string | null; ttc: boolean; lines: ReadLine[]; totals: Totals; /** Transport, FODEC and other amounts printed near the totals, to be proven by them. */ charges?: number[]; text: string; /** Written across the page, often by hand. For the person who checks, never used as a figure. */ across?: string[]; /** Rows that did not become lines. */ rest?: { text: string; label: string; amount: number | null; box: Box }[] }

interface Num { value: number; x0: number; x1: number; v: number; word: Word; decimals: number }
interface Row { v: number; words: Word[]; nums: Num[] }

const RATES = [0, 7, 13, 19];
const mid = (a: number, b: number) => (a + b) / 2;
const median = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;
const plain = (t: string) => normalize(t).replace(/[^a-z0-9% ]/g, '');

/** Least squares for y = a + b·t. */
function line(points: [number, number][]) {
  const n = points.length, mt = points.reduce((a, p) => a + p[0], 0) / n, my = points.reduce((a, p) => a + p[1], 0) / n;
  const up = points.reduce((a, p) => a + (p[0] - mt) * (p[1] - my), 0), down = points.reduce((a, p) => a + (p[0] - mt) ** 2, 0);
  const b = n > 2 && down ? up / down : 0;
  return { a: my - b * mt, b };
}
/** The same, without the points that disagree with most others. */
function steady(points: [number, number][], tolerance: number) {
  let kept = points, fit = { a: median(points.map(p => p[1])), b: 0 };
  for (let i = 0; i < 4 && kept.length; i++) {
    const near = points.filter(p => Math.abs(p[1] - fit.a - fit.b * p[0]) < tolerance * (i ? 1 : 2));
    if (!near.length) break;
    kept = near;
    fit = line(kept);
  }
  return fit;
}

/** Gives each word the height its line has in the middle of the page, so that words of one printed line share it. */
function straighten(page: Page, lean: number, bend: number) {
  const lines = page.baselines.filter(b => b.x1 - b.x0 > page.width * 0.04).map(b => ({ x: mid(b.x0, b.x1), y: mid(b.y0, b.y1), long: b.x1 - b.x0, slope: (b.y1 - b.y0) / (b.x1 - b.x0) })).filter(l => Math.abs(l.slope) < 0.4);
  // Paper bends, so the lines nearby tell the slope at a place, the long ones more than the short ones.
  const slopeAt = (x: number, y: number) => {
    let sum = 0, all = 0;
    for (const l of lines) { const dx = (l.x - x) / (page.width * 0.12), dy = (l.y - y) / (page.width * 0.1), k = l.long * (Math.exp(-(dx * dx + dy * dy) / 2) + 1e-6); sum += k * l.slope; all += k; }
    return all ? sum / all : 0;
  };
  return (w: Word) => {
    let y = mid(w.y0, w.y1), x = mid(w.x0, w.x1);
    const step = (page.width / 2 - x) / 8;
    for (let i = 0; i < 8; i++) { y += step * (slopeAt(x, y) + lean + bend * (x / page.width - 0.5)); x += step; }
    return y;
  };
}

const NUMBER = /^-?\d{1,3}(?:[ .]?\d{3})*(?:[.,]\d{1,3})?$|^\d+(?:[.,]\d{1,3})?$/;
const clean = (t: string) => t.replace(/^[|[\](){}_'"‘’:;.,-]+|[|[\](){}_'"‘’:;,-]+$/g, '').trim();

/** A figure without the currency, or the sign of multiplication or percentage, or a unit (40m) written against it. */
const amountOf = (t: string) => clean(clean(t).replace(/^[£€$x×*](?=[\d.,]+$)|(?<=^[\d.,]+)(?:[£€$x×*%]|dt|tnd|ml?|kg|pcs?|pces?)$/i, ''));

/** Numbers of one row. "1 234,500" arrives as two words and is one number. */
function numbers(words: Word[], v: number): Num[] {
  const out: Num[] = [];
  const list = [...words].sort((a, b) => a.x0 - b.x0);
  for (let i = 0; i < list.length; i++) {
    const w = list[i]!;
    let text = amountOf(w.text), last = w;
    if (!/\d/.test(text)) continue;
    while (/^\d{1,3}$/.test(text.split(' ').at(-1)!) && list[i + 1] && /^\d{3}(?:[.,]\d{1,3})?$/.test(amountOf(list[i + 1]!.text)) && list[i + 1]!.x0 - last.x1 < (last.y1 - last.y0) * 0.75) {
      last = list[++i]!;
      text += ` ${amountOf(last.text)}`;
    }
    if (!NUMBER.test(text)) continue;
    const value = parseMilli(text.replace(/^(\d{1,3})\.(\d{3}[.,]\d+)$/, '$1$2'));
    if (value != null) out.push({ value, x0: w.x0, x1: last.x1, v, word: w, decimals: /[.,](\d+)$/.exec(text)?.[1]?.length ?? 0 });
  }
  return out;
}

function toRows(page: Page, lean = 0, bend = 0): { rows: Row[]; size: number; level: (w: Word) => number } {
  const size = median(page.words.filter(w => w.confidence > 80 && w.text.length > 2).map(w => w.y1 - w.y0)) || 20;
  const level = straighten(page, lean, bend);
  const words = page.words.filter(w => w.confidence > 25 && w.y1 - w.y0 > size * 0.35 && w.y1 - w.y0 < size * 4 && /[\p{L}\d%°#]/u.test(w.text)).map(w => ({ w, v: level(w) })).sort((a, b) => a.v - b.v);
  const groups: { v: number; list: { w: Word; v: number }[] }[] = [];
  for (const x of words) {
    const g = groups.at(-1);
    if (g && x.v - g.v < size * 0.55) { g.list.push(x); g.v = median(g.list.map(l => l.v)); } else groups.push({ v: x.v, list: [x] });
  }
  return {
    size, level, rows: groups.map(g => { const words = g.list.map(l => l.w).sort((a, b) => a.x0 - b.x0); return { v: g.v, words, nums: numbers(words, g.v) }; }),
  };
}


type Triple = { qty: Num; price: Num; amount: Num; cut: Num | null };
/** Two figures and their product to the right. Which of the two is the quantity is decided for the whole table. */
function triples(nums: Num[]): Triple[] {
  const out: Triple[] = [];
  for (const amount of nums) for (const price of nums) for (const qty of nums) {
    if (!(qty.x1 < price.x1 && price.x1 < amount.x1) || !amount.value || !qty.value || amount.decimals < 2 || Math.max(price.decimals, qty.decimals) < 1) continue;
    if (multiplies(qty.value, price.value, amount.value)) out.push({ qty, price, amount, cut: null });
    else for (const cut of nums) if (cut.x1 > price.x1 && cut.x1 < amount.x1 && cut.value > 0 && cut.value < 100_000 && multiplies(qty.value, price.value * (1 - cut.value / 100_000), amount.value)) out.push({ qty, price, amount, cut });
  }
  return out;
}

/**
 * Paper held in a hand curls, and its short printed lines do not tell by how much. So other leans are tried, and the one
 * kept is the one where the most rows add up, with their quantity, price and amount most exactly at one height: a lean that is
 * only nearly right gives an article the figures of its neighbour. For the same reason the measured lean stays unless another
 * makes over twice as many rows agree.
 */
function bestRows(page: Page) {
  const agree = (rows: Row[]) => rows.map(r => triples(r.nums)[0]).filter(t => t != null);
  const measured = toRows(page), least = agree(measured.rows).length * 2;
  let best = measured, most = least, loosest = Infinity;
  for (const lean of LEANS) for (const bend of BENDS) {
    const next = toRows(page, lean, bend), found = agree(next.rows);
    if (found.length <= least || found.length < most) continue;
    const apart = found.reduce((a, t) => { const at = [t.qty, t.price, t.amount].map(n => next.level(n.word)); return a + Math.max(...at) - Math.min(...at); }, 0) / found.length / next.size + Math.abs(bend);
    if (found.length > most || apart < loosest) { best = next; most = found.length; loosest = apart; }
  }
  if (most) return best;
  // Nothing adds up: the best rows bring names and figures together, are few, and never put two words in one place. The measured lean stays unless another is clearly better.
  const { size } = measured;
  const together = (rows: Row[]) => rows.reduce((n, r) => n + (r.nums.length ? (hasName(r.words) ? 1 : -1) : 0) - (r.words.some((w, i) => i > 0 && w.x0 < r.words[i - 1]!.x1 - size * 0.5) ? 3 : 0), 0) - rows.length;
  let score = together(best.rows) + 1;
  for (const lean of [...LEANS].sort((a, b) => Math.abs(a) - Math.abs(b))) {
    const next = toRows(page, lean), s = together(next.rows);
    if (s > score) { best = next; score = s; }
  }
  return best;
}
const hasName = (words: Word[]) => words.some(w => /\p{L}{3}/u.test(w.text));
const LEANS = Array.from({ length: 17 }, (_, i) => (i - 8) / 100), BENDS = [-0.12, -0.06, 0, 0.06, 0.12];

const HEADER: [string, RegExp][] = [['unit', /^\(?unite/], ['label', /desi|libel|articles?$|produit|descri|^items?$/], ['ref', /^ref|reference|^code/], ['qty', /^q(te|ua|t)|^(nbre|nombre|heures|hours)/], ['vat', /tva|^vat/], ['cut', /rem|discount/], ['amount', /montant|total|amount/], ['price', /^p ?u|^p ?v$|prix|price|^rate/]];

export function readPage(page: Page): Reading {
  const { rows, size } = bestRows(page);
  const text = rows.map(r => r.words.map(w => w.text).join(' ')).join('\n');

  /* The titles of the columns: the row, or two rows close together, with the most different titles. */
  const titles = (r: Row) => new Map(r.words.flatMap(w => { const k = HEADER.find(([, re]) => re.test(plain(w.text)))?.[0]; return k ? [[k, w] as [string, Word]] : []; }));
  let head = -1, best = 2;
  rows.forEach((r, i) => { const n = titles(r).size + (titles(r).has('label') ? 1 : 0); if (n > best) { best = n; head = i; } });
  const near = head >= 0 ? rows.filter(r => Math.abs(r.v - rows[head]!.v) < size * 2.6 && r.nums.filter(n => n.decimals > 1).length < 2) : [];
  const title = new Map(near.flatMap(r => [...titles(r)]).reverse());
  const top = head >= 0 ? rows[head]!.v + size * 0.4 : 0;

  /* Where each role stands: a vote of all rows, the position moving with the lean of the page. */
  const body = rows.filter(r => r.v > top && !isTotal(r) && !near.includes(r));
  const found = body.map(r => ({ r, t: triples(r.nums) }));
  const candidates = found.flatMap(f => f.t.map(t => ({ ...t, r: f.r })));
  const wide = page.width * 0.035;
  if (!candidates.length) {
    const table = rows.filter(r => r.v > top && (!near.includes(r) || (r.nums.length > 0 && hasName(r.words) && !titles(r).size))), end = table.findIndex(r => closes(r));
    const lines = table.slice(0, end < 0 ? undefined : end), titled = byTitles(lines, title, page, size);
    const amounts = titled.length ? titled : namesAndAmounts(lines, page, size, wide);
    const found = amounts.length ? amounts : quantitiesAndNames(lines, page, size, wide), read = readTotals(rows, found.length && found.every(l => l.amount != null) ? found.reduce((a, l) => a + l.amount!, 0) : null);
    return { ...headOf(rows, size, top || found[0]?.row.v || page.height / 2), ttc: read.totals.ht == null && read.totals.ttc != null, lines: found.map(({ row: _row, ...l }) => l), ...read, text, rest: restOf(rows, found.map(l => l.row), page, size) };
  }
  const alike = (a: Triple & { r: Row }, b: Triple & { r: Row }) => Math.abs(a.qty.x1 - b.qty.x1) < wide * 1.6 && Math.abs(a.price.x1 - b.price.x1) < wide * 1.6 && Math.abs(a.amount.x1 - b.amount.x1) < wide * 1.6 && !a.cut === !b.cut;
  const score = (a: Triple & { r: Row }) => new Set(candidates.filter(b => alike(a, b)).map(b => b.r)).size + a.amount.x1 / page.width / 4 + a.price.x1 / page.width / 8;
  const lead = candidates.reduce((a, b) => (score(b) > score(a) ? b : a));
  const team = candidates.filter(c => alike(lead, c));
  // 5 × 18,400 and 18,400 × 5 give the same amount. The titles tell which is the quantity; without them, prices are printed with more decimals.
  const [q, p] = [title.get('qty'), title.get('price')], digits = (role: 'qty' | 'price') => team.reduce((a, t) => a + t[role].decimals, 0);
  if (q && p ? q.x0 > p.x0 : digits('qty') > digits('price')) for (const t of candidates) [t.qty, t.price] = [t.price, t.qty];
  const track = (role: 'qty' | 'price' | 'amount') => steady(team.map(t => [t.r.v, t[role].x1]), wide);
  const at = { qty: track('qty'), price: track('price'), amount: track('amount') };
  const cutAt = lead.cut ? steady(team.map(t => [t.r.v, t.cut!.x1]), wide) : null;
  const pick = (r: Row, f: { a: number; b: number }, taken: Num[]) => r.nums.filter(n => !taken.includes(n) && Math.abs(n.x1 - f.a - f.b * r.v) < wide).sort((a, b) => Math.abs(a.x1 - f.a - f.b * r.v) - Math.abs(b.x1 - f.a - f.b * r.v))[0];

  // In a column printed with three decimals, 64400 is 64,400 whose comma was not seen. Lost in the price and in the amount, the line would still add up.
  const comma = (n: Num | undefined, model: Num) => { if (n && n.decimals === 0 && model.decimals === 3 && n.value >= 1_000_000) { n.value /= 1000; n.decimals = 3; } return n; };

  const first = Math.min(...team.map(t => t.r.v)), last = Math.max(...team.map(t => t.r.v));
  const pitch = team.length > 1 ? (last - first) / Math.max(1, new Set(team.map(t => t.r)).size - 1) : size * 2;
  const col = (role: 'qty' | 'price', r: Row) => at[role].a + at[role].b * r.v;
  // Most papers put the name before the figures, some after the quantity.
  const left = (r: Row) => r.words.filter(w => w.x1 < Math.min(col('qty', r), col('price', r)) - size * 0.5), inside = (r: Row) => r.words.filter(w => w.x0 > col('qty', r) - size * 0.2 && w.x1 < col('price', r) - size && !r.nums.some(n => n.word === w && n.decimals > 0));
  const after = team.filter(t => hasName(inside(t.r))).length > team.filter(t => hasName(left(t.r))).length;
  const lines: (ReadLine & { row: Row; words: Word[] })[] = [], used = new Set<Num>();
  let end = false;
  for (const r of rows) {
    if (end || r.v <= top || near.includes(r)) continue;
    if (r.v > first && (closes(r) || (CHARGES.test(label(r)) && r.nums.filter(n => n.decimals > 1).length === 1))) { end = true; continue; }
    const taken: Num[] = [];
    const amount = comma(pick(r, at.amount, taken), lead.amount); if (amount) taken.push(amount);
    const price = comma(pick(r, at.price, taken), lead.price); if (price) taken.push(price);
    const qty = pick(r, at.qty, taken); if (qty) taken.push(qty);
    const cut = cutAt ? pick(r, cutAt, taken) : undefined; if (cut) taken.push(cut);
    const gap = lines.length ? r.v - lines.at(-1)!.row.v : 0;
    const words = (after ? inside(r).filter(w => w !== qty?.word) : left(r).filter(w => w.x1 < Math.min(qty?.x0 ?? Infinity, price?.x0 ?? Infinity))).filter(w => w.confidence > 35);
    if ([amount, price, qty].filter(Boolean).length >= 2) {
      for (const n of taken) used.add(n);
      const vat = r.nums.filter(n => !taken.includes(n) && n.x0 > (qty?.x1 ?? 0) && RATES.includes(n.value / 1000)).sort((a, b) => far(a, title.get('vat')) - far(b, title.get('vat')))[0];
      const under = title.get('unit'), name = title.get('label');
      const net = price ? (cut ? Math.round(price.value * (1 - cut.value / 100_000)) : price.value) : null;
      lines.push({ row: r, words: !under ? words : name && under.x0 < name.x0 ? words.filter(w => w.x0 > name.x0 - size) : words.filter(w => w.x0 < under.x0 - size * 0.5), ref: '', label: '', qty: qty?.value ?? null, price: net, amount: amount?.value ?? null, vat: vat ? vat.value / 1000 : null, box: boxOf(r, page, size) });
    } else if (lines.length && hasName(lines.at(-1)!.words) && gap < pitch * 0.95 && gap < size * 3 && words.length && !r.nums.some(n => n.decimals === 3)) {
      // A long name goes on under the first line.
      const prev = lines.at(-1)!;
      prev.words.push(...words);
      prev.box = { ...prev.box, y1: Math.max(prev.box.y1, boxOf({ ...r, words }, page, size).y1) };
    }
  }

  // On till receipts the name stands above its figures.
  if (lines.filter(l => !hasName(l.words)).length > lines.length / 2) for (const [i, l] of lines.entries()) {
    const over = rows.filter(r => r.v < l.row.v && r.v > (lines[i - 1]?.row.v ?? l.row.v - Math.min(pitch, size * 3)) && !r.nums.some(n => n.decimals > 1) && hasName(r.words));
    if (!hasName(l.words) && over.length) { l.words = over.flatMap(r => r.words); l.box = boxOf({ ...l.row, words: [...l.words, ...l.row.words] }, page, size); }
  }
  // A column that only counts the lines is not part of their names.
  const counted = lines.length > 1 && lines.filter((l, i) => l.words[0] && clean(l.words[0].text) === String(i + 1)).length > lines.length * 0.7;
  for (const l of lines) Object.assign(l, names(counted ? l.words.slice(1) : l.words, title.get('label'), size));

  // On a bent page a figure can slip to the row beside. It comes back only when it makes the line add up.
  const loose = rows.filter(r => r.v > top && !near.includes(r)).flatMap(r => r.nums).filter(n => !used.has(n));
  for (const l of lines) {
    if ([l.qty, l.price, l.amount].filter(v => v == null).length !== 1) continue;
    const role = l.qty == null ? 'qty' : l.price == null ? 'price' : 'amount';
    if (role === 'price' && cutAt) continue;
    const n = loose.find(n => !used.has(n) && Math.abs(n.v - l.row.v) < pitch * 1.2 && Math.abs(n.x1 - at[role].a - at[role].b * n.v) < wide && multiplies(l.qty ?? n.value, l.price ?? n.value, l.amount ?? n.value));
    if (n) { l[role] = n.value; used.add(n); }
  }

  const sum = lines.reduce((a, l) => a + (l.amount ?? 0), 0);
  const { totals, charges } = readTotals(rows, lines.every(l => l.amount != null) ? sum : null);
  const close = (v: number | null) => v != null && Math.abs(v - sum) <= Math.max(3, lines.length * 2);
  const over = near.flatMap(r => r.words).filter(w => /ttc/.test(plain(w.text)) && Math.abs(w.x1 - at.amount.a - at.amount.b * rows[head]!.v) < page.width * 0.08);
  const ttc = close(totals.ht) ? false : close(totals.ttc) || close(totals.ttc == null ? null : totals.ttc - (totals.stamp ?? 0)) || (over.length > 0 && !close(totals.ht));
  const rate = totals.ht && totals.vat != null ? RATES.find(v => Math.abs((totals.ht! * v) / 100 - totals.vat!) <= Math.max(5, lines.length * 2)) : undefined;
  return {
    ...headOf(rows, size, top || first), ttc, totals, charges, text,
    lines: lines.map(({ row: _row, words: _words, ...l }) => ({ ...l, vat: l.vat ?? rate ?? null })),
    rest: restOf(rows, lines.map(l => l.row), page, size),
  };
}

/** Everything else that was read, each row ready to become a line if a person says so. */
function restOf(rows: Row[], used: Row[], page: Page, size: number): NonNullable<Reading['rest']> {
  return rows.filter(r => !used.includes(r) && hasName(r.words)).slice(0, 80).map(r => {
    const n = r.nums.filter(n => n.decimals > 1).at(-1);
    return { text: r.words.map(w => w.text).join(' ').slice(0, 200), label: r.words.filter(w => !n || w.x1 <= n.x0 + 1).map(w => clean(w.text)).filter(Boolean).join(' ').slice(0, 200), amount: n?.value ?? null, box: boxOf(r, page, size) };
  });
}

const BARE = /^total\b(?!.*(?:h\.?t|tva|ttc|remise))|^(amount|total|balance) due\b/;
/** The rows below the articles start here. */
const closes = (r: Row) => isTotal(r) || (r.nums.length > 0 && triples(r.nums).length === 0 && (BARE.test(label(r)) || /^(sous.?total|subtotal|tva|vat)\b/.test(label(r))));

type Found = ReadLine & { row: Row };
/** Nothing multiplies on this paper, for example a delivery note without prices: the titles of the columns say what each figure is. */
function byTitles(body: Row[], title: Map<string, Word>, page: Page, size: number): Found[] {
  const roles = (['qty', 'price', 'amount'] as const).filter(k => title.has(k));
  if (!title.has('label') || !roles.length) return [];
  const name = title.get('label')!, next = Math.min(...[...title.values()].map(w => w.x0).filter(x => x > name.x1), Infinity);
  const near = (n: Num, w: Word) => Math.min(Math.abs(n.x1 - w.x1), Math.abs(n.x0 - w.x0), Math.abs(mid(n.x0, n.x1) - mid(w.x0, w.x1)));
  const out: Found[] = [];
  for (const r of body) {
    const line: Found = { row: r, ref: '', label: '', qty: null, price: null, amount: null, vat: null, box: boxOf(r, page, size) }, taken: Word[] = [];
    for (const n of r.nums) {
      const [w, k] = [...title].map(([k, w]) => [near(n, w), k] as const).sort((a, b) => a[0] - b[0])[0]!;
      const role = roles.find(x => x === k);
      if (role && w < page.width * 0.05 && line[role] == null) { line[role] = n.value; taken.push(...r.words.filter(x => x.x0 >= n.x0 - 1 && x.x1 <= n.x1 + 1)); }
    }
    const words = r.words.filter(w => !taken.includes(w) && w.confidence > 35 && w.x0 < next - size * 0.5);
    if (!taken.length || !hasName(words)) continue;
    out.push({ ...line, ...names(words, name, size) });
  }
  return out;
}

/**
 * Simple papers, often written by hand, give a name and an amount and nothing else. The quantity and the price stay empty:
 * nothing on the paper proves them. An amount without a name is kept too, for the person to say what it is.
 */
function namesAndAmounts(body: Row[], page: Page, size: number, wide: number): Found[] {
  const rows = body.filter(r => !/\b(tel|fax|gsm)\b/.test(label(r))).map(r => ({ r, n: r.nums.filter(n => n.decimals > 1 && n.value > 0).at(-1) })).filter(x => x.n != null) as { r: Row; n: Num }[];
  const name = (r: Row, n: Num) => r.words.filter(w => w.x1 < n.x0 && w.confidence > 35 && /[\p{L}\d]/u.test(w.text));
  const named = (r: Row, n: Num) => name(r, n).some(w => /\p{L}{2}/u.test(w.text));
  const column = rows.map(a => rows.filter(b => Math.abs(a.n.x1 - b.n.x1) < wide)).sort((a, b) => b.length - a.length)[0] ?? [];
  if (column.filter(x => named(x.r, x.n)).length < 2) return [];
  return column.map(({ r, n }) => ({ row: r, ...names(name(r, n), undefined, size), qty: null, price: null, amount: n.value, vat: null, box: boxOf(r, page, size) }));
}

/** A list such as "5 Ampoule LED": whole numbers one under the other, each followed by a name. A column that only counts the lines says nothing. */
function quantitiesAndNames(body: Row[], page: Page, size: number, wide: number): Found[] {
  const rows = body.flatMap(r => { const w = r.words[0], n = w && r.nums.find(n => n.word === w && n.decimals === 0 && n.value > 0); return n && hasName(r.words.slice(1)) ? [{ r, n }] : []; });
  const column = rows.map(a => rows.filter(b => Math.abs(a.n.x0 - b.n.x0) < wide)).sort((a, b) => b.length - a.length)[0] ?? [];
  if (column.length < 3 || column.length < body.length * 0.6 || column.every((x, i) => x.n.value === (i + 1) * 1000)) return [];
  return column.map(({ r, n }) => ({ row: r, ...names(r.words.slice(1), undefined, size), qty: n.value, price: null, amount: null, vat: null, box: boxOf(r, page, size) }));
}

const far = (n: Num, w: Word | undefined) => (w ? Math.abs(mid(n.x0, n.x1) - mid(w.x0, w.x1)) : -n.x1);

/** Splits the start of a line in reference and name. The reference is the first word, when it looks like a code. */
function names(words: Word[], title: Word | undefined, size: number) {
  const list = words.map(w => ({ t: clean(w.text), w })).filter(x => x.t && /[\p{L}\d]/u.test(x.t));
  // The sign of multiplication, as in 5 x 18,400.
  while (list.length > 1 && /^[x×*]$/i.test(list[0]!.t)) list.shift();
  while (list.length > 1 && /^[x×*]$/i.test(list.at(-1)!.t)) list.pop();
  // Marks at the edge of the paper or of the table, far from the text.
  while (list.length > 1 && list[0]!.t.length < 3 && list[1]!.w.x0 - list[0]!.w.x1 > size * 2) list.shift();
  // The unit of the paper, such as a lonely P, stands in a column of its own.
  while (list.length > 1 && list.at(-1)!.t.length < 3 && list.at(-1)!.w.x0 - list.at(-2)!.w.x1 > size * 1.5) list.pop();
  const one = list[0], two = list[1];
  const code = one && /\d/.test(one.t) && /^[\w./-]{4,}$/.test(one.t) && !/^\d+[x*]\d+/i.test(one.t);
  const apart = one && two && (two.w.x0 - one.w.x1 > size * 1.2 || (title && one.w.x1 < title.x0 - size && two.w.x0 < title.x0));
  const isRef = code && (apart || !two);
  return { ref: isRef ? one.t : '', label: (isRef ? list.slice(1) : list).map(x => x.t).join(' ') };
}

function boxOf(r: Row, page: Page, size: number): Box {
  const ws = r.words.filter(w => w.confidence > 50);
  const list = ws.length ? ws : r.words;
  const f = (v: number, by: number) => Math.min(1, Math.max(0, Math.round((v / by) * 1e4) / 1e4));
  return { x0: f(Math.min(...list.map(w => w.x0)) - size, page.width), x1: f(Math.max(...list.map(w => w.x1)) + size, page.width), y0: f(Math.min(...list.map(w => w.y0)) - size * 0.4, page.height), y1: f(Math.max(...list.map(w => w.y1)) + size * 0.4, page.height) };
}

const TOTAL: [keyof Totals, RegExp][] = [['stamp', /timbre/], ['ttc', /ttc|payer/], ['vat', /(total|montant).*tva|^tva/], ['ht', /(total|net|montant).* h\.?t|h\.?t.* net/]];
const CHARGES = /\b(transport|port|fodec|frais|livraison)\b/;
/** A T written by hand is often read as a J. */
const label = (r: Row) => normalize(r.words.filter(w => w.confidence > 40).map(w => w.text).join(' ')).replace(/\bjotal\b/g, 'total');
const isTotal = (r: Row) => /(total|net).*(h\.?t|ttc|tva|payer)|net a payer|timbre|base h\.?t/.test(label(r)) && r.words.filter(w => /\p{L}{2}/u.test(w.text)).length <= 9 && triples(r.nums).length === 0;

/** The totals at the bottom. They are kept only as printed; whether they agree is checked elsewhere. */
function readTotals(rows: Row[], sum: number | null): { totals: Totals; charges: number[] } {
  const seen: Record<keyof Totals, number[]> = { ht: [], vat: [], stamp: [], ttc: [] }, charges: number[] = [];
  const from = rows.findIndex(r => triples(r.nums).length);
  const titled = (r: Row) => TOTAL.some(([, re]) => re.test(label(r))) && triples(r.nums).length === 0 && r.nums.some(n => n.decimals === 3);
  const below = rows.slice(from + 1);
  // Some papers print them above the table.
  for (const r of below.some(titled) ? below : rows.slice(0, Math.max(0, from))) {
    if (triples(r.nums).length) continue;
    // A row can hold two tables side by side, so each amount belongs to the words just before it.
    const items = [...r.words].sort((a, b) => a.x0 - b.x0);
    for (const n of r.nums.filter(n => n.decimals === 3)) {
      const before: string[] = [];
      for (const w of items.filter(w => w.x1 < n.x0).reverse()) { if (r.nums.some(m => m !== n && m.decimals > 0 && m.x0 <= w.x0 && m.x1 >= w.x0)) break; if (w.confidence > 40) before.unshift(w.text); }
      const words = normalize(before.join(' '));
      if (/brut/.test(words)) continue;
      if (CHARGES.test(words) && !/total|ttc/.test(words)) { if (n.value) charges.push(n.value); continue; }
      const key = TOTAL.find(([, re]) => re.test(words))?.[0];
      if (key) seen[key].push(n.value);
    }
  }
  // Printed amounts that add up recognise each other, even when the page is too bent to match them with their titles.
  const rest = rows.slice(rows.findLastIndex(r => triples(r.nums).length) + 1).flatMap(r => r.nums).filter(n => n.decimals === 3).map(n => n.value);
  const stamps = [...new Set([...seen.stamp, 0])];
  // Without their titles, they must also agree with the lines: a table of VAT adds up too.
  const fits = (ht: number, all: number) => sum != null && (Math.abs(ht - sum) <= 10 || Math.abs(all - sum) <= 10);
  const addUp = (ttcs: number[], hts: number[], vats: number[], titled: boolean) => {
    let sure: Totals | null = null;
    for (const ttc of ttcs) for (const ht of hts) for (const vat of vats) for (const stamp of stamps)
      if (vat > 0 && vat < ht * 0.195 && Math.abs(ht + vat + stamp - ttc) <= 2 && ttc > (sure?.ttc ?? 0) && (titled || fits(ht, ttc - stamp))) sure = { ht, vat, stamp: seen.stamp.length ? stamp : null, ttc };
    return sure;
  };
  const sure = addUp(rest, rest, rest, false) ?? addUp(seen.ttc, seen.ht, seen.vat, true);
  const totals: Totals = sure ?? { ht: seen.ht.at(-1) ?? null, vat: seen.vat.at(-1) ?? null, stamp: seen.stamp.at(-1) ?? null, ttc: seen.ttc.at(-1) ?? null };
  // A simple paper has one total and does not say which. It is what has to be paid.
  const bare = rows.filter(r => BARE.test(label(r)) && r.nums.length === 1 && triples(r.nums).length === 0).map(r => r.nums[0]!).findLast(n => n.decimals > 1 || n.value === sum)?.value;
  if (totals.ttc == null && bare && (totals.ht == null || bare >= totals.ht)) totals.ttc = bare;
  return { totals, charges };
}

/** A slash written by hand is often read as a 1: 5/3/2026 becomes 51312026. Beside the word date, and only when a single day fits. */
function loose(words: { w: Word; v: number }[]): string | null {
  for (const [i, { w }] of words.entries()) {
    const t = clean(w.text), seen = new Set<string>();
    if (!/^(date|le|1e)\W*$/i.test(words[i - 1]?.w.text ?? '') || !/^[\d/]{6,10}$/.test(t)) continue;
    for (const a of [1, 2]) for (const b of [1, 2]) {
      const d = new RegExp(`^(\\d{${a}})[/1](\\d{${b}})[/1](20\\d{2}|\\d{2})$`).exec(t);
      const iso = d && `${d[3]!.length === 2 ? `20${d[3]}` : d[3]}-${d[2]!.padStart(2, '0')}-${d[1]!.padStart(2, '0')}`;
      if (iso && !Number.isNaN(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso)) seen.add(iso);
    }
    if (seen.size === 1) return [...seen][0]!;
  }
  return null;
}

const KINDS: [DocKind, RegExp][] = [['credit', /\bavoir\b/g], ['delivery', /bon de livraison|\bb\.? ?l\.? ?n|\bbl ?\d{2,}/g], ['order', /bon de commande/g], ['quote', /\bdevis\b|facture pro ?forma/g], ['invoice', /\bfacture\b(?! pro)/g]];

const PREFIX: Record<string, DocKind> = { BL: 'delivery', DE: 'quote', DV: 'quote', FA: 'invoice', FC: 'invoice', FV: 'invoice', BC: 'order', AV: 'credit' };

/** What stands above the table: the kind of document, its number and its date. */
function headOf(rows: Row[], size: number, top: number): Pick<Reading, 'kind' | 'number' | 'date'> {
  const all = normalize(rows.map(r => r.words.map(w => w.text).join(' ')).join('\n'));
  const above = rows.filter(r => r.v < top).flatMap(r => r.words.map(w => ({ w, v: r.v })));
  const title = normalize(above.map(x => x.w.text).join(' '));
  const votes = KINDS.map(([k, re]) => [k, (title.match(re)?.length ?? 0) * 2 + (all.match(re)?.length ?? 0)] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const voted = votes.length && votes[0]![1] > (votes[1]?.[1] ?? 0) ? votes[0]![0] : null;

  let date: string | null = null;
  for (const { w } of above) {
    const d = /(?<![\d/.-])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?![\d/.-])/.exec(clean(w.text));
    if (!d) continue;
    const iso = `${d[3]!.length === 2 ? `20${d[3]}` : d[3]}-${d[2]!.padStart(2, '0')}-${d[1]!.padStart(2, '0')}`;
    if (!Number.isNaN(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso)) { date = iso; break; }
  }
  date ??= loose(above);
  // The number is just below or to the right of its title.
  const page = above.filter(x => /^page$/i.test(clean(x.w.text)));
  const marks = above.filter(x => (/^(numero|n[°o]|num|number|ticket)$/.test(normalize(clean(x.w.text)).replace(/[.:]/g, '')) || x.w.text === '#' || /^n°/i.test(x.w.text))
    && !page.some(p => Math.abs(p.v - x.v) < size && x.w.x0 > p.w.x0 && x.w.x0 - p.w.x1 < size * 2));
  const codes = above.filter(x => x.w.confidence > 45 && /^[A-Z]{0,5}[-/]?\d[\d/-]{0,14}$/i.test(clean(x.w.text)) && !/\d{1,2}[/.-]\d{1,2}[/.-]\d{2}/.test(x.w.text)
    && !above.some(y => /^(date|le)\W*$/i.test(y.w.text) && Math.abs(y.v - x.v) < size * 0.5 && y.w.x1 <= x.w.x0 && x.w.x0 - y.w.x1 < size * 3));
  let number = '', near = Infinity;
  for (const m of marks) for (const c of codes) {
    const dx = mid(c.w.x0, c.w.x1) - mid(m.w.x0, m.w.x1), dy = c.v - m.v;
    if (dy < -size || dy > size * 5 || dx < -size * 5) continue;
    // A very short number is only believed right beside its title.
    if (clean(c.w.text).length < 3 && (Math.abs(dy) > size * 0.8 || c.w.x0 < m.w.x0 || c.w.x0 - m.w.x1 > size * 3)) continue;
    const d = Math.hypot(dx, Math.abs(dy) < size * 0.8 ? 0 : dy * 2);
    if (d < near && d < size * 16) { near = d; number = clean(c.w.text); }
  }
  // Written against its title, as in N°0147.
  if (!number) number = above.map(x => /^(?:n[°o]|num[ée]ro|no)\W*([A-Z]{0,5}[-/]?\d[\d/-]{0,14})$/i.exec(x.w.text)?.[1]).find(t => t) ?? '';
  // Or it announces itself, as in BL1234.
  if (!number) number = codes.map(c => clean(c.w.text)).find(t => /^(BL|FA|FC|FV|DE|DV|AV)[-/]?\d{3,}[\d/-]*$/i.test(t)) ?? '';
  // Many programs number their papers by kind: BL1234, DE250001.
  const kind = voted ?? (votes.length ? null : PREFIX[/^[A-Z]+/i.exec(number)?.[0].toUpperCase() ?? ''] ?? null);
  return { kind, number, date };
}
