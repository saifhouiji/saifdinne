/**
 * Every amount is an integer in millimes (1 TND = 1000) and every quantity is
 * an integer in thousandths of a unit (1,5 m = 1500). No floats are stored.
 * Unit costs need more precision (one screw can cost 12,345 millimes), so they
 * are integers in thousandths of a millime.
 */
export const ONE = 1000;

export const lineTotal = (qty: number, unitPrice: number) => Math.round((qty * unitPrice) / ONE);
export const costValue = (qty: number, unitCost: number) => Math.round((qty * unitCost) / (ONE * ONE));
/** Quantity in the product's base unit for `qty` sold in a unit worth `factor` base units. */
export const toBase = (qty: number, factor: number) => Math.round((qty * factor) / ONE);
export const withoutVat = (ttc: number, rate: number) => Math.round((ttc * 100) / (100 + rate));
/** The totals of each VAT rate, from prices that include it. */
export function vatOf(lines: { total: number; vat_rate: number }[]) {
  const totals = new Map<number, number>();
  for (const l of lines) totals.set(l.vat_rate, (totals.get(l.vat_rate) ?? 0) + l.total);
  return [...totals].map(([rate, ttc]) => { const ht = withoutVat(ttc, rate); return { rate, ht, vat: ttc - ht }; });
}
/** The total of each line without VAT. Each one takes the rounding left by those before it, so they add up to the totals of `vatOf`. */
export function linesWithoutVat(lines: { total: number; vat_rate: number }[]) {
  const sums = new Map<number, number>();
  return lines.map(l => {
    const before = sums.get(l.vat_rate) ?? 0, after = before + l.total;
    sums.set(l.vat_rate, after);
    return withoutVat(after, l.vat_rate) - withoutVat(before, l.vat_rate);
  });
}
export const withVat = (ht: number, rate: number) => Math.round((ht * (100 + rate)) / 100);

/** Reads "1,5", "1.5" or "1 250,500" as thousandths. Returns null when it is not a number. */
export function parseMilli(text: string): number | null {
  const clean = text.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (!/^-?(\d+(\.\d{0,3})?|\.\d{1,3})$/.test(clean)) return null;
  const value = Math.round(Number(clean) * ONE);
  return Number.isSafeInteger(value) ? value : null;
}

const group = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, '\u00a0');

export function formatMoney(millimes: number, currency = true): string {
  const abs = Math.abs(millimes);
  const text = `${millimes < 0 ? '-' : ''}${group(Math.floor(abs / ONE))},${String(abs % ONE).padStart(3, '0')}`;
  return currency ? `${text}\u00a0DT` : text;
}

export function formatQty(milli: number): string {
  const abs = Math.abs(milli);
  const rest = String(abs % ONE).padStart(3, '0').replace(/0+$/, '');
  return `${milli < 0 ? '-' : ''}${group(Math.floor(abs / ONE))}${rest ? `,${rest}` : ''}`;
}

/** Lower case, no accents, single spaces: "Écrou  Ø8" and "ecrou ø8" match. */
export const normalize = (text: string) =>
  text.normalize('NFD').replace(/[\u0300-\u036f\u064b-\u0652]/g, '').toLowerCase()
    .replace(/[أإآ]/g, 'ا').replace(/ø/g, 'd').replace(/[×*]/g, 'x').replace(/(\d),(\d)/g, '$1.$2').replace(/(\d) ?x ?(?=\d)/g, '$1x').replace(/\s+/g, ' ').trim();

/** "3 pièces", "1 pièce", "12,5 m". Only plain one-word units take a plural. */
export function formatQtyUnit(milli: number, unit: string): string {
  const plural = Math.abs(milli) >= 2 * ONE && /^\p{L}{3,}$/u.test(unit) && !/[sxz]$/.test(unit);
  return `${formatQty(milli)}\u00a0${plural ? unit + (unit.endsWith('eau') ? 'x' : 's') : unit}`;
}
