import { formatMoney, formatQty, lineTotal, normalize, withoutVat, withVat } from './units.ts';

/** What a photographed paper can be. Only an invoice or a delivery note can bring goods in. */
export const DOC_KINDS = ['invoice', 'delivery', 'quote', 'order', 'credit', 'other'] as const;
export type DocKind = typeof DOC_KINDS[number];
/** Part of a photo, as fractions of its width and height. */
export interface Box { x0: number; y0: number; x1: number; y1: number }
/** Transport, carriage, FODEC… billed on top of the goods. Before VAT, with its own rate. */
export interface Charges { amount: number; vat: number }
export interface Totals { ht: number | null; vat: number | null; stamp: number | null; ttc: number | null }
/** One line of the paper, with the article it means here. Empty fields were not readable: they are never guessed. */
export interface DocLine {
  ref: string; label: string; qty: number | null; /** Price of one unit of the paper after its discount, before VAT unless the document is `ttc`. */ price: number | null; amount: number | null; vat: number | null;
  page: number | null; box: Box | null; uncertain?: boolean;
  productId: number | null; unitId: number | null; countedFactor?: number | null; /** Counted at the door. */ delivered: number | null; locationId: number | null; skip: boolean;
}
export interface Draft {
  kind: DocKind | null; /** True: written by this shop for a customer. False: by a supplier. Null: nobody said yet. */ own: boolean | null;
  supplierId: number | null; customerId: number | null; number: string; date: string | null; /** Prices and amounts include VAT. */ ttc: boolean;
  orderId: number | null; /** Delivery already recorded, that this paper belongs to. */ receiptId: number | null;
  totals: Totals; charges?: Charges | null; /** Why a difference between the paper and its lines is accepted. */ reason?: string; lines: DocLine[];
}
export type Action = 'receive' | 'attach' | 'order' | 'quote' | 'keep';

export const emptyDraft = (): Draft => ({ kind: null, own: null, supplierId: null, customerId: null, number: '', date: null, ttc: false, orderId: null, receiptId: null, totals: { ht: null, vat: null, stamp: null, ttc: null }, charges: null, reason: '', lines: [] });
export const emptyLine = (): DocLine => ({ ref: '', label: '', qty: null, price: null, amount: null, vat: null, page: null, box: null, productId: null, unitId: null, delivered: null, locationId: null, skip: false });

/** What a document may become. A quote never adds stock, and a paper of the shop is never a purchase. */
export function actionsFor(d: Draft): Action[] {
  if (!d.kind || d.own === null) return [];
  if (d.own) return d.kind === 'quote' ? ['quote', 'keep'] : ['keep'];
  if (d.kind === 'invoice' || d.kind === 'delivery') return d.receiptId ? ['attach'] : ['receive', 'keep'];
  return d.kind === 'quote' ? ['order', 'keep'] : ['keep'];
}

/** True when quantity × price gives the amount, up to the rounding of a price printed with three decimals. */
export const multiplies = (qty: number, price: number, amount: number) => Math.abs((qty * price) / 1000 - amount) <= Math.max(2, (qty / 1000) * 0.5 + 1);
/** Each program rounds in its own way, up to a few millimes per line. */
export const rounding = (n: number) => Math.max(10, n * 2);
const near = (a: number, b: number, n: number) => Math.abs(a - b) <= rounding(n);

/** What is wrong with one line as printed, or null. `qty` is what the price and the amount imply, to compare with the paper. */
export function lineProblem(l: DocLine): { text: string; qty?: number } | null {
  const implied = l.price && l.amount ? Math.round(l.amount / l.price) * 1000 : 0;
  const hint = implied > 0 && multiplies(implied, l.price!, l.amount!) ? { qty: implied } : {};
  if (l.qty == null) return { text: 'Quantité non lue.', ...hint };
  if (l.price == null) return { text: 'Prix non lu.' };
  if (l.amount == null) return { text: 'Montant non lu.' };
  if (!multiplies(l.qty, l.price, l.amount)) return { text: `${formatQty(l.qty)} × ${formatMoney(l.price, false)} donne ${formatMoney(lineTotal(l.qty, l.price))}, le papier dit ${formatMoney(l.amount)}.`, ...(hint.qty !== l.qty ? hint : {}) };
  return null;
}

export interface Check { ok: boolean; problems: string[]; /** What has to be filled in: nobody can accept it as it is. */ missing: string[]; /** Amounts that disagree. A reason makes them acceptable. */ differences: string[] }

/** Compares the lines with the totals of the paper. Nothing is corrected: a difference is shown. */
export function checkTotals(d: Draft): Check {
  const missing: string[] = [], differences: string[] = [], { ht, vat, ttc } = d.totals, stamp = d.totals.stamp ?? 0, n = d.lines.length;
  const billed = d.kind === 'invoice' && d.own === false && !d.receiptId;
  const blank = d.lines.filter(l => l.qty == null || l.price == null || l.amount == null).length, bad = d.lines.filter(lineProblem).length - blank;
  if (blank) missing.push(blank === 1 ? '1 ligne à compléter.' : `${blank} lignes à compléter.`);
  if (bad) differences.push(bad === 1 ? '1 ligne à vérifier.' : `${bad} lignes à vérifier.`);

  const sum = d.lines.reduce((a, l) => a + (l.amount ?? 0), 0), rated = n > 0 && d.lines.every(l => l.vat != null && l.amount != null);
  const taxes = [...Map.groupBy(d.lines, l => l.vat ?? 0)].reduce((a, [rate, ls]) => { const s = ls.reduce((x, l) => x + (l.amount ?? 0), 0); return a + (d.ttc ? s - withoutVat(s, rate) : withVat(s, rate) - s); }, 0);
  const extra = d.charges?.amount ?? 0, extraVat = extra ? withVat(extra, d.charges!.vat) - extra : 0;
  const lines = d.ttc ? sum + extra + extraVat : sum;
  const compare = (/** Papers print the charges inside their total HT, or beside it. */ inside: number, beside: number) => {
    const out: string[] = [], goal = d.ttc ? (ttc == null ? null : ttc - stamp) : ht;
    const more = inside ? ' avec les frais' : '';
    if (goal != null) { if (n && !near(lines + inside, goal, n)) out.push(`Les lignes font ${formatMoney(lines + inside)}${more}, le papier dit ${formatMoney(goal)}. Une ligne manque peut-être, ou un montant est mal lu.`); }
    else if (!rated || ttc == null) out.push(`Total ${d.ttc ? 'TTC' : 'HT'} non lu : les lignes ne peuvent pas être comparées.`);
    else if (!near(sum + taxes + extra + extraVat + stamp, ttc, n)) out.push(`Les lignes font ${formatMoney(sum + taxes + extra + extraVat + stamp)} TTC, le papier dit ${formatMoney(ttc)}.`);
    if (ht != null && vat != null && ttc != null && !near(ht + beside + vat + stamp, ttc, 1)) out.push(`HT, TVA${beside ? ', frais' : ''} et timbre font ${formatMoney(ht + beside + vat + stamp)}, le papier dit ${formatMoney(ttc)}.`);
    return out;
  };
  const beside = compare(0, extra), inside = extra ? compare(d.ttc ? 0 : extra, 0) : beside;
  differences.push(...(inside.length < beside.length ? inside : beside));
  if (vat != null && rated && !near(taxes + extraVat, vat, n + 2)) differences.push(`La TVA des lignes fait ${formatMoney(taxes + extraVat)}, le papier dit ${formatMoney(vat)}.`);
  if (billed) {
    if (!d.number.trim()) missing.push('Indiquez le numéro de la facture.');
    if (ttc == null) missing.push('Saisissez le montant TTC de la facture.');
    if (d.lines.some(l => l.vat == null && !l.skip)) missing.push('Confirmez la TVA de chaque article, même à 0 %.');
  }
  return { ok: !missing.length && !differences.length, problems: [...missing, ...differences], missing, differences };
}

/** Charges printed on a paper are only believed when they make every total agree, with the rate of VAT that does it. */
export function provenCharges(d: Draft, amounts: number[]): Charges | null {
  if (!checkTotals(d).differences.length) return null;
  for (const amount of amounts) for (const vat of [19, 7, 13, 0]) if (!checkTotals({ ...d, charges: { amount, vat } }).problems.some(p => !/numéro/.test(p))) return { amount, vat };
  return null;
}

/** Price before VAT of one unit of the paper, as purchases are recorded. */
export const costOf = (d: Draft, l: DocLine, productVat: number) => (l.price == null ? null : d.ttc ? withoutVat(l.price, l.vat ?? productVat) : l.price);

const words = (t: string) => normalize(t).replace(/(\d)\s*(mm²|mm|cm|kg|ml|m|v|w)(?![\p{L}\d])/gu, '$1 $2')
  .replace(/[^\p{L}\p{N}.x/]+/gu, ' ').split(' ').map(w => w.replace(/^[.x/]+|[./]+$/g, '')).filter(Boolean);
const measures = new Set(['mm²', 'mm', 'cm', 'kg', 'ml', 'm', 'v', 'w']);
const sizesOf = (tokens: string[]) => tokens.filter(w => /\d/.test(w));
const unitsOf = (tokens: string[]) => tokens.filter((w, i) => measures.has(w) && i && /\d/.test(tokens[i - 1]!));
type Searchable = { name: string; search: string; active: boolean };
// Reuse the tokenisation of the same catalogue across every line on the invoice.
const tokens = new WeakMap<Searchable, { own: string[]; text: string[]; sizes: string[]; units: string[] }>();
function tokensOf(p: Searchable) {
  const cached = tokens.get(p);
  if (cached) return cached;
  const own = words(p.name);
  const entry = { own, text: words(p.search), sizes: sizesOf(own), units: unitsOf(own) };
  tokens.set(p, entry);
  return entry;
}

/** All explicit sizes need to agree. A common length alone cannot identify a screw. */
export function resembling<P extends Searchable>(products: P[], label: string, limit = 3): P[] {
  const parts = words(label), asked = [...new Set(parts)], sizes = sizesOf(asked), units = unitsOf(parts);
  const key = normalize(label);
  const names = asked.filter(w => !/\d/.test(w) && w.length > 2 && !measures.has(w));
  if (!names.length) return [];
  const matches: { p: P; score: number }[] = [];
  for (const p of products) {
    if (!p.active) continue;
    const t = tokensOf(p);
    if (t.sizes.length && sizes.some(w => !t.sizes.includes(w))) continue;
    if (t.units.length && units.some(u => !t.units.includes(u))) continue;
    if (units.length && t.units.length && parts.some((w, i) => measures.has(w) && i > 0 && /\d/.test(parts[i - 1]!) &&
      !t.own.some((v, j) => v === w && t.own[j - 1] === parts[i - 1]))) continue;
    const hits = names.filter(w => t.text.includes(w) || (w.length > 3 && t.text.some(x => x.length > 3 && (x.startsWith(w) || w.startsWith(x))))).length;
    if (hits * 2 < names.length) continue;
    const same = sizes.filter(w => t.text.includes(w)).length;
    const exact = normalize(p.name) === key;
    matches.push({ p, score: Number(exact) * 10 + hits / names.length + same * 0.5 - Math.abs(t.own.length - asked.length) * 0.02 });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit).map(x => x.p);
}

/** Keep prices in their original tax basis until the entire line has been
 * extended. Allocate group rounding by differences of cumulative sums. */
export function receiptAmounts(d: Draft, fallback: (line: DocLine) => number, invoiced = false) {
  const sums = new Map<number, number>();
  const kept = d.lines.filter(l => !l.skip);
  let goods = 0, ht = 0;
  const lines = kept.map(l => {
    const qty = (invoiced ? l.qty : l.delivered) ?? 0;
    const rate = l.vat ?? fallback(l);
    const raw = qty && qty === l.qty && l.amount != null && l.price != null && multiplies(qty, l.price, l.amount)
      ? l.amount : lineTotal(qty, l.price ?? 0);
    const prev = sums.get(rate) ?? 0;
    const end = prev + raw;
    sums.set(rate, end);
    const net = d.ttc ? withoutVat(end, rate) - withoutVat(prev, rate) : raw;
    const gross = d.ttc ? raw : withVat(end, rate) - withVat(prev, rate);
    goods += gross;
    ht += net;
    return { net, gross, rate };
  });
  const charges = d.charges?.amount ?? 0, chargesVat = charges ? withVat(charges, d.charges!.vat) - charges : 0;
  const computed = goods + charges + chargesVat + (d.totals.stamp ?? 0);
  // Everything invoiced has arrived: what is owed is what the invoice says, to the millime. Part of it: what arrived.
  const whole = d.kind === 'invoice' && d.totals.ttc != null && kept.length === d.lines.length && kept.every(l => invoiced || (l.qty != null && l.delivered === l.qty));
  const total = whole && !invoiced ? d.totals.ttc! : computed;
  return { total, ht: ht + charges, lines, charges, /** Owed, but not part of the cost of the goods. */ apart: chargesVat + total - computed };
}
