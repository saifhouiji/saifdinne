import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveProduct } from '../server/catalog.ts';
import * as money from '../server/money.ts';
import { report } from '../server/reports.ts';
import { clock, today } from '../server/db.ts';
import { createReturn, createSale, listSales, saleDetail, saveDraft } from '../server/sales.ts';
import { DT, uid, world } from './helpers.ts';

const code = (c: string) => (e: any) => e.code === c;

test('the same sale sent twice is recorded once', () => {
  const w = world();
  const id = w.product();
  w.stockUp(id, 10 * DT);
  const s = w.sale(id, 2 * DT, 2 * DT);
  assert.deepEqual(createSale(w.employee, s), createSale(w.employee, s));
  assert.equal(w.qty(id), 8 * DT);
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM sales')!.n, 1);
  assert.equal(w.db.get('SELECT SUM(amount) AS v FROM cash_movements')!.v, 4 * DT);
});

test('a price changed on another device stops the sale until the seller has seen it', () => {
  const w = world(), id = w.product({ price: 25 * DT });
  const seen = (listPrice: number, over = {}) => { const s = w.sale(id, DT, listPrice, over); return { ...s, lines: [{ ...s.lines[0]!, listPrice }] }; };
  w.db.run('UPDATE products SET price = ? WHERE id = ?', 10 * DT, id);
  const old = seen(25 * DT);
  assert.throws(() => createSale(w.employee, old), (e: any) => e.code === 'price_changed' && e.message.includes('10'));
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM sales')!.n, 0);
  createSale(w.employee, { ...seen(10 * DT), id: old.id });
  createSale(w.employee, seen(25 * DT, { offline: true })); // already happened, so it is kept
  assert.deepEqual(w.db.all('SELECT total FROM sales ORDER BY rowid').map(s => s.total), [10 * DT, 25 * DT]);
});

test('a quote made at the counter keeps the price on the screen, or is refused', () => {
  const w = world(), id = w.product({ price: 25 * DT, proPrice: 20 * DT }), n = () => w.db.get('SELECT COUNT(*) AS n FROM drafts')!.n;
  const quote = (price: number, typed: number | null = null, customerId: number | null = null) => saveDraft(w.employee, { id: uid(), kind: 'quote', customerId, total: price, cart: [{ productId: id, unitId: null, label: 'x', qty: DT, price: typed, was: { price, unit: 'pièce', factor: 1000 } }] });
  assert.throws(() => quote(24 * DT), code('price_changed'));
  assert.throws(() => quote(25 * DT, null, w.customer(0, 'pro')), code('price_changed'));
  assert.equal(n(), 0);
  quote(25 * DT);
  quote(20 * DT, null, w.customer(0, 'pro'));
  quote(24 * DT, 24 * DT);
  assert.equal(n(), 3);
});

test('two employees sell the last item: both sales stand and the gap shows', () => {
  const w = world();
  const id = w.product();
  w.stockUp(id, 1 * DT);
  createSale(w.employee, w.sale(id, DT, 2 * DT));
  createSale(w.admin, w.sale(id, DT, 2 * DT));
  assert.equal(w.qty(id), -1 * DT);
  assert.ok(w.consistent());
});

test('a sale empties the shop before the warehouse', () => {
  const w = world();
  const id = w.product();
  w.stockUp(id, 10 * DT, DT, 2);
  w.stockUp(id, 2 * DT, DT, 1);
  createSale(w.employee, w.sale(id, 5 * DT, 2 * DT));
  assert.deepEqual(w.db.all('SELECT location_id AS l, qty FROM stock WHERE product_id = ? ORDER BY 1', id), [{ l: 1, qty: 0 }, { l: 2, qty: 7 * DT }]);
});

test('a failed sale leaves nothing behind', () => {
  const w = world();
  const id = w.product();
  w.stockUp(id, 10 * DT);
  money.closeCash(w.employee, 100 * DT, '');
  assert.throws(() => createSale(w.employee, w.sale(id, DT, 2 * DT)), code('no_cash_session'));
  assert.equal(w.qty(id), 10 * DT);
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM sales')!.n, 0);
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM counters WHERE key LIKE \'T-%\'')!.n, 0, 'no number is skipped');
});

test('discounts beyond the limit need permission', () => {
  const w = world();
  const id = w.product();
  assert.throws(() => createSale(w.employee, w.sale(id, DT, 1 * DT)), code('discount'));
  createSale(w.admin, w.sale(id, DT, 1 * DT));
  w.db.run(`INSERT INTO settings VALUES ('maxDiscount', '10')`);
  createSale(w.employee, w.sale(id, DT, 1800));
  assert.throws(() => createSale(w.employee, w.sale(id, DT, 1799)), code('discount'));
});

test('an offline sale is saved even when a rule was broken, and flagged', () => {
  const w = world();
  const id = w.product();
  createSale(w.employee, w.sale(id, DT, 1 * DT, { offline: true }));
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM audit_log WHERE review = 1')!.n, 1);
});

test('professional customers get their price', () => {
  const w = world();
  const id = w.product({ proPrice: 1500 });
  assert.throws(() => createSale(w.employee, w.sale(id, DT, 1500)), code('discount'));
  createSale(w.employee, w.sale(id, DT, 1500, { customerId: w.customer(0, 'pro') }));
});

test('credit stops at the limit; payments free it again', () => {
  const w = world();
  const id = w.product();
  const customerId = w.customer(10 * DT);
  const credit = (qty: number) => w.sale(id, qty, 2 * DT, { customerId, payments: [] });
  assert.throws(() => createSale(w.employee, { ...credit(DT), customerId: null }), code('customer_required'));
  createSale(w.employee, credit(4 * DT));
  assert.throws(() => createSale(w.employee, credit(2 * DT)), code('credit_limit'));
  assert.throws(() => money.customerPayment(w.employee, { id: uid(), customerId, method: 'cash', amount: 9 * DT, reference: '', dueDate: null }));
  money.customerPayment(w.employee, { id: uid(), customerId, method: 'cash', amount: 5 * DT, reference: '', dueDate: null });
  createSale(w.employee, credit(2 * DT));
  assert.equal(money.customerBalance(w.admin, customerId), 7 * DT);
});

test('a return refunds the price paid, even after a price change', () => {
  const w = world();
  const id = w.product();
  w.stockUp(id, 10 * DT);
  const s = createSale(w.employee, w.sale(id, 3 * DT, 2 * DT));
  saveProduct(w.admin, { id, name: 'Article', category: '', brand: '', specs: '', synonyms: '', baseUnit: 'pièce', price: 9 * DT, proPrice: null, vatRate: 19, minStock: 0, maxStock: 0, defaultLocationId: null, active: true, units: [], barcodes: [] });
  const saleLineId = saleDetail(w.admin, s.id).lines[0]!.id;
  const back = (qty: number, restock = true) => createReturn(w.employee, { id: uid(), saleId: s.id, refund: 'cash', lines: [{ saleLineId, qty, restock }] });
  assert.equal(back(DT).total, 2 * DT);
  assert.equal(w.qty(id), 8 * DT);
  back(DT, false); // damaged: refunded, not put back on the shelf
  assert.equal(w.qty(id), 8 * DT);
  assert.throws(() => back(2 * DT), code('too_much'));
});

test('an unpaid sale is never refunded in cash', () => {
  const w = world();
  const id = w.product();
  const customerId = w.customer(100 * DT);
  const s = createSale(w.employee, w.sale(id, 5 * DT, 2 * DT, { customerId, payments: [] }));
  const saleLineId = saleDetail(w.admin, s.id).lines[0]!.id;
  const r = { id: uid(), saleId: s.id, lines: [{ saleLineId, qty: 5 * DT, restock: true }] };
  assert.throws(() => createReturn(w.employee, { ...r, refund: 'cash' }), code('not_paid'));
  createReturn(w.employee, { ...r, refund: 'credit' });
  assert.equal(money.customerBalance(w.admin, customerId), 0);
});

test('an unpaid cheque goes back on the customer account', () => {
  const w = world();
  const id = w.product();
  const customerId = w.customer();
  createSale(w.employee, w.sale(id, DT, 2 * DT, { customerId, payments: [{ method: 'cheque', amount: 2 * DT, reference: '0012', dueDate: null }] }));
  assert.equal(money.customerBalance(w.admin, customerId), 0);
  money.settlePayment(w.admin, money.pendingPayments(w.admin)[0]!.id, false);
  assert.equal(money.customerBalance(w.admin, customerId), 2 * DT);
});

test('closing the till finds the difference', () => {
  const w = world();
  createSale(w.employee, w.sale(w.product(), 3 * DT, 2 * DT));
  money.addExpense(w.employee, { id: uid(), category: 'Transport', amount: 4 * DT, note: '', fromTill: true });
  assert.deepEqual(money.closeCash(w.employee, 101 * DT, ''), { expected: 102 * DT, counted: 101 * DT, difference: -1 * DT });
});

test('the margin uses amounts before VAT and the cost at the time of sale', () => {
  const w = world();
  const id = w.product({ price: 2380 });
  w.stockUp(id, 10 * DT, 1 * DT);
  createSale(w.admin, w.sale(id, 5 * DT, 2380));
  w.stockUp(id, 10 * DT, 5 * DT); // a later, dearer purchase changes nothing
  const r = report(w.admin, today(), today());
  assert.equal(r.revenueTtc, 11_900);
  assert.equal(r.revenue, 10_000);
  assert.equal(r.margin, 5_000);
  assert.throws(() => report(w.employee, today(), today()), code('forbidden'));
});

test('reports and lists use the Tunisian day, one hour ahead of UTC', () => {
  const w = world();
  const p = w.product();
  const real = clock.now;
  try {
    for (const at of ['2026-03-09T22:59:59Z', '2026-03-09T23:00:00Z', '2026-03-10T22:59:59Z', '2026-03-10T23:00:00Z']) {
      clock.now = () => Date.parse(at);
      createSale(w.admin, w.sale(p, 1000, 2 * DT));
    }
  } finally { clock.now = real; }
  assert.equal(listSales(w.admin, '2026-03-10', '2026-03-10', '').length, 2);
  const r = report(w.admin, '2026-03-10', '2026-03-10');
  assert.equal(r.sales, 2);
  assert.deepEqual(r.days.map(d => [d.day, d.n]), [['2026-03-10', 2]]);
});
