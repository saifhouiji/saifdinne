/**
 * A month of test invoices, in the demonstration only: one a day, with articles taken at random, to try reports and printing.
 * These are not sales. Each one is marked as a specimen, and the whole month can be erased as if it had never been there.
 */
import { SPECIMEN, SPECIMEN_SHOP } from '../shared/specimen.ts';
import { formatMoney, lineTotal } from '../shared/units.ts';
import { audit, dayStart, fail, need, today, type Ctx, type Db } from './db.ts';
import { allocate, move } from './stock.ts';

/**
 * The database of the demonstration, named by server/demo.ts when it starts. The program of the shop never sets it,
 * and no setting, file or variable can: an installed HouijiStore refuses everything here.
 */
export const demo = { file: '' };
export const isDemo = (db: Db) => !!demo.file && db.raw.name === demo.file;
function guard(ctx: Ctx) {
  need(ctx, 'admin');
  if (!isDemo(ctx.db)) fail("Les factures d'essai n'existent que dans la démonstration.", 'demo_only', 403);
}

export interface SpecimenInput { month: string; total: number; /** Percentages, around the average day and around the total. */ dailyVariation: number; totalVariation: number; /** Null: every article with a price. */ productIds: number[] | null }
interface Item { id: number; price: number }
type Basket = { item: Item; n: number }[];

const between = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]!;

/** The amounts to aim at. Each day stays within its limit, and together they reach a total within its own. */
export function dayTargets(days: number, total: number, daily: number, monthly: number) {
  const d = daily / 100, m = Math.min(daily, monthly) / 100, mean = between(-m, m);
  const u = Array.from({ length: days }, () => between(-d, d)), now = u.reduce((a, x) => a + x, 0) / days;
  // Moves every day towards the same limit, in proportion to the room it has left.
  const k = now < mean ? (mean - now) / (d - now) : (now - mean) / (now + d);
  return u.map(x => (total / days) * (1 + (now < mean ? x + (d - x) * k : x - (x + d) * k)));
}

/** Random articles worth at most `target`, and as close to it as their prices allow. */
function fill(items: Item[], target: number): Basket {
  const basket: Basket = [], wanted = 2 + Math.floor(Math.random() * 5);
  let left = target;
  const add = (item: Item, n: number) => {
    const same = basket.find(l => l.item === item);
    if (same) same.n += n; else basket.push({ item, n });
    left -= n * item.price;
  };
  for (let i = 0; i < wanted; i++) {
    const fits = items.filter(p => p.price <= left && !basket.some(l => l.item === p));
    if (!fits.length) break;
    const item = pick(fits);
    add(item, Math.min(60, Math.max(1, Math.floor((left * between(0.2, 0.7)) / item.price))));
  }
  // The rest goes to the dearest articles first, so that a large amount does not become thousands of screws.
  for (const item of [...items].sort((a, b) => b.price - a.price)) if (item.price <= left && (left / item.price < 60 || item === items[0] || basket.length > 11)) add(item, Math.floor(left / item.price));
  return basket;
}
const worth = (b: Basket) => b.reduce((a, l) => a + l.n * l.item.price, 0);

/** One basket a day, or nothing when these prices cannot reach the amounts asked for. */
export function planMonth(items: Item[], days: number, i: Pick<SpecimenInput, 'total' | 'dailyVariation' | 'totalVariation'>) {
  const average = i.total / days, near = (v: number, goal: number, percent: number) => Math.abs(v - goal) <= (goal * percent) / 100;
  const dearestFirst = [...items].sort((a, b) => b.price - a.price);
  for (let attempt = 0; attempt < 40; attempt++) {
    const plan: Basket[] = [];
    for (const target of dayTargets(days, i.total, i.dailyVariation, i.totalVariation)) {
      let best: Basket = [];
      for (let t = 0; t < 12 && !near(worth(best), target, 0.5); t++) { const b = fill(dearestFirst, target); if (worth(b) > worth(best)) best = b; }
      if (!best.length || !near(worth(best), average, i.dailyVariation)) break;
      plan.push(best);
    }
    if (plan.length === days && near(plan.reduce((a, b) => a + worth(b), 0), i.total, i.totalVariation)) return plan;
  }
  return null;
}

const like = (month: string) => `${SPECIMEN}${month}-*`;

export function listSpecimens(ctx: Ctx) {
  guard(ctx);
  return ctx.db.all<{ month: string; n: number; total: number }>(`SELECT substr(number, ?, 7) AS month, COUNT(*) AS n, SUM(total) AS total FROM sales WHERE number GLOB ? GROUP BY month ORDER BY month DESC`, SPECIMEN.length + 1, `${SPECIMEN}*`);
}

export function createSpecimens(ctx: Ctx, input: SpecimenInput) {
  guard(ctx);
  const { db } = ctx;
  if (input.month > today().slice(0, 7)) fail('Choisissez ce mois-ci ou un mois passé.');
  return db.tx(() => {
    if (db.get('SELECT 1 FROM sales WHERE number GLOB ?', like(input.month))) fail("Ce mois a déjà ses factures d'essai. Supprimez-les d'abord.", 'done', 409);
    const chosen = input.productIds && new Set(input.productIds);
    const products = db.all('SELECT * FROM products WHERE active = 1 AND price > 0').filter(p => !chosen || chosen.has(p.id));
    if (!products.length) fail('Choisissez au moins un article qui a un prix.');
    const [year, month] = input.month.split('-').map(Number), days = new Date(Date.UTC(year!, month!, 0)).getUTCDate();
    const plan = planMonth(products.map(p => ({ id: p.id, price: p.price })), days, input)
      ?? fail(`Les prix de ces articles ne permettent pas d'approcher ${formatMoney(Math.round(input.total / days))} par jour. Ajoutez des articles moins chers, ou acceptez une variation plus grande.`, 'no_match', 409);
    const identity = (details: object) => { const data = JSON.stringify(details); return db.get('SELECT id FROM identities WHERE data = ?', data)?.id ?? db.insert('INSERT INTO identities (data) VALUES (?)', data); };
    const seller = identity(SPECIMEN_SHOP), buyer = identity({ name: 'Client Exemple', address: '', taxId: '', phone: '' });
    const byId = new Map(products.map(p => [p.id, p]));
    plan.forEach((basket, i) => {
      const day = `${input.month}-${String(i + 1).padStart(2, '0')}`, number = SPECIMEN + day, id = `specimen-${day}`, total = worth(basket);
      const then: Ctx = { ...ctx, at: new Date(Date.parse(dayStart(day)) + Math.round(between(8, 17) * 3600_000)).toISOString() };
      db.run(`INSERT INTO sales (id, number, doc_type, at, total, user_id, seller_id, buyer_id) VALUES (?,?,'invoice',?,?,?,?,?)`, id, number, then.at, total, ctx.user.id, seller, buyer);
      for (const { item, n } of basket) {
        const p = byId.get(item.id)!, qty = n * 1000;
        db.run('INSERT INTO sale_lines (sale_id, product_id, label, unit_name, factor, qty, list_price, unit_price, total, vat_rate, unit_cost, sku) VALUES (?,?,?,?,1000,?,?,?,?,?,?,?)', id, p.id, p.name, p.base_unit, qty, p.price, p.price, lineTotal(qty, p.price), p.vat_rate, p.avg_cost, p.sku);
        for (const a of allocate(ctx, p.id, qty)) move(then, { productId: p.id, locationId: a.locationId, qty: -a.qty, type: 'sale', ref: number });
      }
      // Paid by card: the tills of the demonstration are counted by hand and stay as they are.
      db.run(`INSERT INTO payments (at, direction, sale_id, method, amount, status, user_id) VALUES (?,'in',?,'card',?,'done',?)`, then.at, id, total, ctx.user.id);
    });
    const total = plan.reduce((a, b) => a + worth(b), 0);
    audit(ctx, 'create', 'specimen', input.month, { name: input.month, total });
    return { month: input.month, n: days, total };
  });
}

/** Erases the month, as if it had never been generated: stock and reports are again what the rest of the demonstration makes them. */
export function deleteSpecimens(ctx: Ctx, month: string) {
  guard(ctx);
  const { db } = ctx, which = like(month);
  return db.tx(() => {
    const n = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sales WHERE number GLOB ?', which)!.n || fail("Ce mois n'a pas de factures d'essai.", 'not_found', 404);
    const touched = db.all<{ product_id: number; location_id: number }>('SELECT DISTINCT product_id, location_id FROM stock_movements WHERE ref GLOB ?', which);
    // Movements can never be erased. The demonstration alone lifts that, for its own specimens and inside this transaction.
    const lock = db.get<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE name = 'movements_no_delete'`)!.sql;
    db.raw.exec('DROP TRIGGER movements_no_delete');
    db.run('DELETE FROM stock_movements WHERE ref GLOB ?', which);
    db.raw.exec(lock);
    for (const { product_id: p, location_id: l } of touched) {
      const left = db.get<{ n: number; qty: number }>('SELECT COUNT(*) AS n, COALESCE(SUM(qty), 0) AS qty FROM stock_movements WHERE product_id = ? AND location_id = ?', p, l)!;
      db.run('UPDATE stock SET qty = ? WHERE product_id = ? AND location_id = ?', left.qty, p, l);
      if (!left.n) db.run('DELETE FROM stock WHERE product_id = ? AND location_id = ?', p, l);
    }
    for (const table of ['payments', 'sale_lines']) db.run(`DELETE FROM ${table} WHERE sale_id IN (SELECT id FROM sales WHERE number GLOB ?)`, which);
    db.run('DELETE FROM sales WHERE number GLOB ?', which);
    audit(ctx, 'delete', 'specimen', month, { name: month });
    return { n };
  });
}
