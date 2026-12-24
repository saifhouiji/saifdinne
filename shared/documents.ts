import { formatMoney, formatQty, lineTotal, normalize, withoutVat, withVat } from './units.ts';

/** What a photographed paper can be. Only an invoice or a delivery note can bring goods in. */
export const DOC_KINDS = ['invoice', 'delivery', 'quote', 'order', 'credit', 'other'] as const;
export type DocKind = typeof DOC_KINDS[number];
/** Part of a photo, as fractions of its width and height. */
export interface Box { x0: number; y0: number; x1: number; y1: number }
export interface Totals { ht: number | null; vat: number | null; stamp: number | null; ttc: number | null }
/** One line of the paper, with the article it means here. Empty fields were not readable: they are never guessed. */
export interface DocLine {
  ref: string; label: string; qty: number | null; /** Price of one unit of the paper after its discount, before VAT unless the document is `ttc`. */ price: number | null; amount: number | null; vat: number | null;
  page: number | null; box: Box | null;
  productId: number | null; unitId: number | null; countedFactor?: number | null; /** Counted at the door. */ delivered: number | null; locationId: number | null; skip: boolean;
}
export interface Draft {
  kind: DocKind | null; /** True: written by this shop for a customer. False: by a supplier. Null: nobody said yet. */ own: boolean | null;
  supplierId: number | null; customerId: number | null; number: string; date: string | null; /** Prices and amounts include VAT. */ ttc: boolean;
  orderId: number | null; /** Delivery already recorded, that this paper belongs to. */ receiptId: number | null;
  totals: Totals; lines: DocLine[];
}
export type Action = 'receive' | 'attach' | 'order' | 'quote' | 'keep';

export const emptyDraft = (): Draft => ({ kind: null, own: null, supplierId: null, customerId: null, number: '', date: null, ttc: false, orderId: null, receiptId: null, totals: { ht: null, vat: null, stamp: null, ttc: null }, lines: [] });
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
const near = (a: number, b: number, n: number) => Math.abs(a - b) <= Math.max(3, n * 2);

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

/** Compares the lines with the totals of the paper. Nothing is corrected: a difference is shown. */
export function checkTotals(d: Draft): { ok: boolean; problems: string[] } {
  const problems: string[] = [], { ht, vat, stamp, ttc } = d.totals, n = d.lines.length;
  const bad = d.lines.filter(lineProblem).length;
  if (bad) problems.push(bad === 1 ? '1 ligne à vérifier.' : `${bad} lignes à vérifier.`);
  const sum = d.lines.reduce((a, l) => a + (l.amount ?? 0), 0);
  const goal = d.ttc ? (ttc == null ? null : ttc - (stamp ?? 0)) : ht;
  if (goal == null) problems.push(`Total ${d.ttc ? 'TTC' : 'HT'} non lu : les lignes ne peuvent pas être comparées.`);
  else if (n && !near(sum, goal, n)) problems.push(`Les lignes font ${formatMoney(sum)}, le papier dit ${formatMoney(goal)}. Une ligne manque peut-être, ou un montant est mal lu.`);
  if (ht != null && vat != null && ttc != null && Math.abs(ht + vat + (stamp ?? 0) - ttc) > 3) problems.push(`HT, TVA et timbre font ${formatMoney(ht + vat + (stamp ?? 0))}, le papier dit ${formatMoney(ttc)}.`);
  if (vat != null && n && d.lines.every(l => l.vat != null && l.amount != null)) {
    const own = [...Map.groupBy(d.lines, l => l.vat!)].reduce((a, [rate, ls]) => { const s = ls.reduce((x, l) => x + l.amount!, 0); return a + (d.ttc ? s - withoutVat(s, rate) : withVat(s, rate) - s); }, 0);
    if (!near(own, vat, n + 2)) problems.push(`La TVA des lignes fait ${formatMoney(own)}, le papier dit ${formatMoney(vat)}.`);
  }
  if (d.kind === 'invoice' && d.own === false && !d.receiptId) {
    if (!d.number.trim()) problems.push('Indiquez le numéro de la facture.');
    if (ttc == null) problems.push('Saisissez le montant TTC de la facture.');
    if (d.lines.some(l => l.vat == null && !l.skip)) problems.push('Confirmez la TVA de chaque article, même à 0 %.');
    if (!bad && ttc != null && n && d.lines.every(l => l.vat != null && !l.skip)) {
      const expected = receiptAmounts(d, () => 0, true);
      if (expected.total !== ttc || (ht != null && expected.ht !== ht) || (vat != null && expected.total - expected.ht - (stamp ?? 0) !== vat))
        problems.push('Les montants calculés pour la facture diffèrent du papier. Vérifiez les prix et les taxes.');
    }
  }
  return { ok: !problems.length, problems };
}

/** Price before VAT of one unit of the paper, as purchases are recorded. */
export const costOf = (d: Draft, l: DocLine, productVat: number) => (l.price == null ? null : d.ttc ? withoutVat(l.price, l.vat ?? productVat) : l.price);

const words = (t: string) => normalize(t).replace(/[^\p{L}\p{N}.x/]+/gu, ' ').split(' ').map(w => w.replace(/^[.x/]+|[./]+$/g, '')).filter(w => w.length > 1 || /\d/.test(w));
/** Articles whose name resembles the words of the paper, best first. An article with another size is left out: 4x40 is not 4x70. */
export function resembling<P extends { name: string; search: string; active: boolean }>(products: P[], label: string, limit = 3): P[] {
  const asked = [...new Set(words(label))], sizes = new Set(asked.filter(w => /\d/.test(w))), names = asked.filter(w => !/\d/.test(w) && w.length > 2);
  if (!names.length) return [];
  return products.filter(p => p.active).map(p => {
    const own = words(p.name), text = new Set(words(p.search));
    if (sizes.size && own.some(w => /\d/.test(w)) && !own.filter(w => /\d/.test(w)).some(w => sizes.has(w))) return { p, score: 0 };
    const hits = names.filter(w => text.has(w) || (w.length > 3 && [...text].some(t => t.length > 3 && (t.startsWith(w) || w.startsWith(t))))).length;
    const same = [...sizes].filter(w => text.has(w)).length;
    return { p, score: hits / names.length < 0.5 ? 0 : hits / names.length + same * 0.5 - Math.abs(own.length - asked.length) * 0.02 };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(x => x.p);
}

/** Keep prices in their original tax basis until the entire line has been
 * extended. Allocate group rounding by differences of cumulative sums. */
export function receiptAmounts(d: Draft, fallback: (line: DocLine) => number, invoiced = false) {
  const sums = new Map<number, number>();
  let total = d.totals.stamp ?? 0, ht = 0;
  const lines = d.lines.filter(l => !l.skip).map(l => {
    const qty = (invoiced ? l.qty : l.delivered) ?? 0;
    const rate = l.vat ?? fallback(l);
    const raw = qty && qty === l.qty && l.amount != null && l.price != null && multiplies(qty, l.price, l.amount)
      ? l.amount : lineTotal(qty, l.price ?? 0);
    const prev = sums.get(rate) ?? 0;
    const end = prev + raw;
    sums.set(rate, end);
    const net = d.ttc ? withoutVat(end, rate) - withoutVat(prev, rate) : raw;
    const gross = d.ttc ? raw : withVat(end, rate) - withVat(prev, rate);
    total += gross;
    ht += net;
    return { net, gross, rate };
  });
  return { total, ht, lines };
}
