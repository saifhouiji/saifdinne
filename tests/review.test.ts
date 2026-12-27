/** The cases found by the shop-readiness review of 2026-12-22, each with the rule that now holds. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { importProducts, listProducts, saveProduct } from '../server/catalog.ts';
import { clock, Db, type Ctx } from '../server/db.ts';
import * as money from '../server/money.ts';
import * as purchases from '../server/purchases.ts';
import { home, markReviewed } from '../server/reports.ts';
import * as sales from '../server/sales.ts';
import { migrations } from '../server/schema.ts';
import * as stock from '../server/stock.ts';
import { DEFAULT_TEMPLATE, templateFor } from '../shared/invoice-template.ts';
import { linesWithoutVat, vatOf } from '../shared/units.ts';
import { DT, uid, world } from './helpers.ts';
import { folder } from './server.ts';

const code = (c: string) => (e: any) => e.code === c;
type World = ReturnType<typeof world>;
const at = (w: World, productId: number) => Object.fromEntries(w.db.all('SELECT location_id AS l, qty FROM stock WHERE product_id = ? AND qty <> 0', productId).map(s => [s.l, s.qty / DT]));
const flags = (w: World) => w.db.all('SELECT detail FROM audit_log WHERE review = 1').flatMap(a => JSON.parse(a.detail).flags ?? []) as string[];
const rack = (w: World, over: object = {}) => stock.saveRack(w.admin, { siteId: 1, code: 'R1', name: '', x: 0, y: 0, width: 100, depth: 50, height: 200, rotation: 0, bays: 1, levels: 2, ...over });
const locationId = (w: World, name: string) => w.db.get('SELECT id FROM locations WHERE code = ?', name)!.id as number;
/** Runs `fn` as if it were `hours` ago. */
function ago<T>(hours: number, fn: () => T) {
  const real = clock.now;
  clock.now = () => Date.now() - hours * 3600_000;
  try { return fn(); } finally { clock.now = real; }
}

/* ---- Baskets on hold ---- */
test('a basket on hold becomes one sale only', () => {
  const w = world(), p = w.product();
  w.stockUp(p, 10 * DT);
  const draft = sales.saveDraft(w.employee, { id: uid(), kind: 'hold', customerId: null, total: 2 * DT, cart: [] });
  const first = w.sale(p, DT, 2 * DT, { draftId: draft.id });
  const done = sales.createSale(w.employee, first);
  assert.throws(() => sales.createSale(w.admin, w.sale(p, DT, 2 * DT, { draftId: draft.id })), (e: any) => e.code === 'draft_done' && e.message.includes(done.number));
  assert.equal(w.qty(p), 9 * DT);
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM sales')!.n, 1);
  assert.deepEqual(sales.createSale(w.employee, first), done, 'the answer that was lost is given again');
});

test('a sale that fails gives the basket back, and putting it on hold again also takes it once', () => {
  const w = world(), p = w.product();
  const hold = (replaces?: number) => sales.saveDraft(w.employee, { id: uid(), kind: 'hold', customerId: null, total: 0, cart: [], replaces });
  const draft = hold();
  assert.throws(() => sales.createSale(w.employee, w.sale(p, DT, 1 * DT, { draftId: draft.id })), code('discount'));
  money.closeCash(w.employee, 100 * DT, '');
  assert.throws(() => sales.createSale(w.employee, w.sale(p, DT, 2 * DT, { draftId: draft.id })), code('no_cash_session'));
  assert.equal(sales.listDrafts(w.employee).length, 1);
  hold(draft.id);
  assert.throws(() => hold(draft.id), code('draft_done'));
  assert.throws(() => sales.createSale(w.admin, w.sale(p, DT, 2 * DT, { draftId: draft.id })), code('draft_done'));
  assert.equal(sales.listDrafts(w.employee).length, 1);
});

test('two devices sold the same basket offline: both are recorded, and the second is flagged', () => {
  const w = world(), p = w.product();
  const { id: draftId } = sales.saveDraft(w.employee, { id: uid(), kind: 'hold', customerId: null, total: 0, cart: [] });
  for (let i = 0; i < 2; i++) sales.createSale(w.employee, w.sale(p, DT, 2 * DT, { draftId, offline: true }));
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM sales')!.n, 2);
  assert.match(flags(w).join(), /déjà été encaissé/);
});

/* ---- Offline sales ---- */
test('an offline sale keeps its hour, and its money goes to the till that was open then', () => {
  const w = world(), p = w.product();
  w.db.run('UPDATE cash_sessions SET opened_at = ?', new Date(Date.now() - 10 * 3600_000).toISOString());
  ago(5, () => money.closeCash(w.employee, 102 * DT, '')); // counted with the money of the waiting sale: 2 DT too much
  ago(4, () => money.openCash(w.employee, 0));
  const s = sales.createSale(w.employee, w.sale(p, DT, 2 * DT, { offline: true, madeAgo: 6 * 3600_000 }));
  const row = w.db.get('SELECT * FROM sales WHERE id = ?', s.id)!;
  assert.ok(Math.abs(Date.parse(row.at) - (Date.now() - 6 * 3600_000)) < 5000);
  assert.ok(Math.abs(Date.parse(row.recorded_at) - Date.now()) < 5000);
  for (const table of ['payments', 'cash_movements', 'stock_movements']) assert.equal(w.db.get(`SELECT MAX(at) AS at FROM ${table}`)!.at, row.at, table);
  const till = money.cashState(w.employee);
  assert.deepEqual(till.session!.movements, []);
  assert.deepEqual([till.history[0]!.expected, till.history[0]!.counted], [102 * DT, 102 * DT]);
  assert.match(flags(w).join(), /caisse de cette vente était déjà fermée/);
});

test('an article counted before the offline sale arrived is flagged', () => {
  const w = world(), p = w.product();
  w.stockUp(p, 10 * DT);
  const c = stock.openCount(w.employee, 1);
  stock.countLine(w.employee, c.id, p, 9 * DT);
  sales.createSale(w.employee, w.sale(p, DT, 2 * DT, { offline: true, madeAgo: 3600_000 }));
  assert.match(flags(w).join(), /compté après cette vente/);
});

test('the same sale id with another content is refused, not swallowed', () => {
  const w = world(), p = w.product();
  const s = w.sale(p, DT, 2 * DT);
  const { number } = sales.createSale(w.employee, s);
  assert.equal(sales.createSale(w.employee, { ...s, offline: true, madeAgo: 9000 }).number, number, 'the way it was sent does not matter');
  assert.throws(() => sales.createSale(w.employee, { ...w.sale(p, 2 * DT, 2 * DT), id: s.id }), (e: any) => e.code === 'changed' && e.message.includes(number));
});

/* ---- Codes ---- */
test('a reference and a barcode cannot be the same for two articles', () => {
  const w = world();
  const a = w.product({ sku: 'ABC1', barcodes: [{ code: '012345678905' }] });
  assert.throws(() => w.product({ barcodes: [{ code: 'abc1' }] }), code('duplicate'));
  assert.throws(() => w.product({ sku: '012345678905' }), code('duplicate'));
  assert.throws(() => w.product({ barcodes: [{ code: '0012345678905' }] }), code('duplicate'), 'the same code read with a zero in front');
  const b = w.product({ sku: 'XYZ' });
  const edit = (over: object) => saveProduct(w.admin, { ...listProducts(w.admin, [b])[0]!, ...over });
  assert.throws(() => edit({ sku: 'abc1' }), code('duplicate'));
  assert.throws(() => edit({ barcodes: [{ code: 'ABC1' }] }), code('duplicate'));
  const file = importProducts(w.admin, 'Référence;Désignation;Code-barres\nN1;Vis;ABC1\nN2;Clou;999\nN3;Écrou;999\nN4;Joint;n2', false);
  assert.deepEqual(file.errors.map(e => e.row), [2, 4, 5]);
  const sku = (id: number) => w.db.get('SELECT sku FROM products WHERE id = ?', id)!.sku;
  assert.equal(sku(w.product({ barcodes: [{ code: 'a00002' }] })), 'A00001');
  assert.equal(sku(w.product()), 'A00003', 'automatic references step over a barcode');
  assert.ok(a);
});

test('the code of a box never sells a piece', () => {
  const w = world();
  const box = { name: 'boîte', factor: 100 * DT, price: null, proPrice: null };
  assert.throws(() => w.product({ sku: 'V1', units: [box], barcodes: [{ code: 'V1', unitName: 'boîte' }] }), code('duplicate'));
  assert.throws(() => w.product({ units: [box], barcodes: [{ code: '55', unitName: 'boîte' }, { code: '55' }] }), code('duplicate'));
  const id = w.product({ sku: 'V1', name: 'Vis', units: [box], barcodes: [{ code: '5555', unitName: 'boîte' }] });
  const p = listProducts(w.admin, [id])[0]!;
  assert.throws(() => saveProduct(w.admin, { ...p, units: [] }), /n'existe plus/);
  importProducts(w.admin, 'Référence;Désignation;Code-barres\nV1;Vis;5555', false);
  assert.deepEqual(listProducts(w.admin, [id])[0]!.barcodes, p.barcodes, 'importing the exported file keeps the unit of the code');
});

test('conflicts saved before the rule are counted, and do not block a price change', () => {
  const w = world();
  const a = w.product({ sku: 'OLD' }), b = w.product(), c = w.product();
  assert.equal(home(w.employee).sharedCodes, 0);
  w.db.run(`INSERT INTO barcodes VALUES ('old', ?, NULL), ('123456789012', ?, NULL), ('0123456789012', ?, NULL)`, b, b, c);
  assert.equal(home(w.employee).sharedCodes, 2);
  saveProduct(w.admin, { ...listProducts(w.admin, [b])[0]!, price: 9 * DT });
  assert.ok(a);
});

/* ---- Deliveries ---- */
function order(w: World, qty = 10 * DT, unitCost = DT) {
  const productId = w.product();
  const o = purchases.saveOrder(w.employee, { id: uid(), supplierId: w.supplierId, note: '', lines: [{ productId, unitId: null, qty, unitCost }] });
  purchases.setOrderStatus(w.admin, o.id, 'approved');
  const orderLineId = w.db.get('SELECT id FROM purchase_order_lines WHERE order_id = ?', o.id)!.id as number;
  const deliver = (ctx: Ctx, qtys: number[], over: { unitCost?: number | null; docNumber?: string; extraCost?: number; orderId?: null } = {}) => purchases.receive(ctx, { id: uid(), supplierId: w.supplierId, orderId: over.orderId === null ? null : o.id, docNumber: over.docNumber ?? '', extraCost: over.extraCost ?? 0,
    lines: qtys.map(q => ({ productId, unitId: null, orderLineId: over.orderId === null ? null : orderLineId, qty: q, unitCost: over.unitCost === undefined ? DT : over.unitCost, locationId: 1 })) });
  const state = () => w.db.get('SELECT status FROM purchase_orders WHERE id = ?', o.id)!.status;
  return { productId, deliver, state };
}
test('more than the order waits for approval, and changes nothing until then', () => {
  const w = world(), o = order(w);
  assert.equal(o.deliver(w.employee, [7 * DT]).pending, false);
  const r = o.deliver(w.employee, [5 * DT], { docNumber: 'BL-9' });
  assert.equal(r.pending, true);
  assert.match(r.reasons[0]!, /5\spièces pour 3\spièces/);
  assert.equal(w.qty(o.productId), 7 * DT);
  assert.equal(o.state(), 'partial');
  assert.equal(purchases.listSuppliers(w.admin)[0]!.balance, 8330, '7 DT and VAT');
  assert.throws(() => o.deliver(w.employee, [DT], { docNumber: 'BL-9' }), code('duplicate'), 'the same paper typed again');
  const [p] = purchases.pendingReceipts(w.admin);
  assert.throws(() => purchases.decideReceipt(w.employee, p!.id, true), code('forbidden'));
  assert.equal(home(w.admin).pendingReceipts, 1);
  o.deliver(w.employee, [3 * DT]); // the order is completed by someone else meanwhile
  assert.equal(o.state(), 'received');
  purchases.decideReceipt(w.admin, p!.id, true);
  assert.throws(() => purchases.decideReceipt(w.admin, p!.id, true), code('done'));
  assert.equal(w.qty(o.productId), 15 * DT);
  assert.equal(w.db.get('SELECT user_id FROM receipts ORDER BY id DESC')!.user_id, w.employee.user.id, 'recorded under the name of who received it');
});

test('the same order line twice in one form is added up, and a refused delivery leaves nothing', () => {
  const w = world(), o = order(w);
  assert.equal(o.deliver(w.employee, [6 * DT, 6 * DT]).pending, true);
  purchases.decideReceipt(w.admin, purchases.pendingReceipts(w.admin)[0]!.id, false);
  assert.equal(w.qty(o.productId), 0);
  assert.equal(o.state(), 'approved');
  assert.equal(o.deliver(w.admin, [6 * DT, 6 * DT]).pending, false, 'someone who may approve does not wait');
  assert.match(w.db.get(`SELECT detail FROM audit_log WHERE action = 'receive' ORDER BY id DESC`)!.detail, /12\spièces pour 10\spièces/);
});

test('a price far from the order waits for approval, a small difference does not', () => {
  const w = world(), o = order(w);
  assert.equal(o.deliver(w.employee, [DT], { unitCost: 1050 }).pending, false);
  assert.equal(o.deliver(w.employee, [DT], { unitCost: 1060 }).pending, true);
  assert.equal(o.deliver(w.employee, [DT], { unitCost: 900 }).pending, true);
});

test('an employee cannot add debt that nobody approved: charges, or a delivery without an order', () => {
  const w = world(), o = order(w);
  const owed = () => purchases.listSuppliers(w.admin)[0]!.balance;
  for (const over of [{ extraCost: 5000 * DT }, { extraCost: 1 }, { orderId: null }] as const) {
    assert.equal(o.deliver(w.employee, [DT], over).pending, true);
    assert.deepEqual([w.qty(o.productId), owed()], [0, 0]);
  }
  const waiting = purchases.pendingReceipts(w.admin);
  assert.deepEqual(waiting.map(p => /Transport.*DT|sans commande/.test(p.reasons.join())), [true, true, true]);
  purchases.decideReceipt(w.admin, waiting[0]!.id, false);
  purchases.decideReceipt(w.admin, waiting[2]!.id, true);
  assert.deepEqual([w.qty(o.productId), owed()], [DT, 1190]);
  assert.equal(o.deliver(w.admin, [DT], { extraCost: 2 * DT }).pending, false);
});

test('someone who only receives never sees or sets a purchase price', () => {
  const w = world(), o = order(w, 10 * DT, 3 * DT);
  const clerk: Ctx = { ...w.employee, user: { ...w.employee.user, permissions: new Set(['stock.receive']) } };
  const seen = purchases.listOrders(clerk)[0]!;
  assert.deepEqual([seen.total, seen.lines[0]!.unit_cost], [null, null]);
  assert.equal(o.deliver(clerk, [2 * DT], { unitCost: 1 }).total, null);
  assert.equal(w.db.get('SELECT unit_cost FROM receipt_lines')!.unit_cost, 3 * DT);
  o.deliver(clerk, [20 * DT]);
  assert.ok(!JSON.stringify(purchases.pendingReceipts(clerk)).includes('Cost'));
  assert.throws(() => purchases.receive(clerk, { id: uid(), supplierId: w.supplierId, orderId: null, docNumber: '', extraCost: 0, lines: [{ productId: o.productId, unitId: null, qty: DT, unitCost: 5, locationId: 1 }] }), code('forbidden'));
});

/* ---- Papers ---- */
test('an old invoice does not change with the customer, the shop or the article', () => {
  const w = world(), p = w.product({ sku: 'P1', name: 'Marteau' }), customerId = w.customer();
  const set = (k: string, v: string) => w.db.run('INSERT OR REPLACE INTO settings VALUES (?,?)', k, JSON.stringify(v));
  set('shopName', 'Avant');
  const { id } = sales.createSale(w.admin, w.sale(p, DT, 2 * DT, { customerId, docType: 'invoice' }));
  const paper = () => { const { shop, lines, vat, customer, customer_address, customer_tax_id, customer_phone, total, number, at } = sales.saleDetail(w.admin, id) as any; return { name: shop.shopName, address: shop.address, tax: shop.taxId, lines, vat, customer, customer_address, customer_tax_id, customer_phone, total, number, at }; };
  const before = paper();
  assert.equal(before.name, 'Avant');
  assert.equal(before.customer, 'Client');
  money.saveCustomer(w.admin, { id: customerId, name: 'Autre', phone: '1', address: 'Ailleurs', taxId: '9', kind: 'pro', creditLimit: 0, note: '', active: true });
  for (const k of ['shopName', 'address', 'phone', 'taxId']) set(k, 'Après');
  saveProduct(w.admin, { ...listProducts(w.admin, [p])[0]!, sku: 'P2', name: 'Masse', vatRate: 7, price: DT });
  assert.deepEqual(paper(), before);
  assert.equal((sales.saleDetail(w.admin, sales.createSale(w.admin, w.sale(p, DT, DT, { customerId })).id) as any).customer, 'Autre');
});

test('an invoice keeps the look it was made with', () => {
  const w = world(), p = w.product({}), customerId = w.customer();
  const sell = () => sales.createSale(w.admin, w.sale(p, DT, DT, { customerId, docType: 'invoice' })).id;
  const look = (id: string) => (sales.saleDetail(w.admin, id) as any).shop.invoiceTemplate;
  const first = sell();
  w.db.run(`INSERT INTO settings VALUES ('invoiceTemplate', '{"color":"#123456","invoiceNote":"Payable à 30 jours"}')`);
  assert.deepEqual(look(first), DEFAULT_TEMPLATE);
  const second = sell(), template = { ...DEFAULT_TEMPLATE, color: '#123456', invoiceNote: 'Payable à 30 jours' };
  assert.deepEqual(look(second), template);
  w.db.run(`UPDATE settings SET value = '{}' WHERE key = 'invoiceTemplate'`);
  assert.deepEqual(look(second), template);
});

test('a test invoice of the demonstration never takes the template of the shop', () => {
  const own = { ...DEFAULT_TEMPLATE, details: 'RC du magasin' };
  assert.equal(templateFor('F-2026-0001', own), own);
  assert.equal(templateFor('SPECIMEN-2026-11-01', own), DEFAULT_TEMPLATE);
});

test('lines without VAT add up to the total without VAT of the invoice', () => {
  const lines = [...Array.from({ length: 7 }, () => ({ total: 1_000, vat_rate: 19 })), { total: 333, vat_rate: 7 }, { total: 5, vat_rate: 0 }];
  const ht = linesWithoutVat(lines);
  for (const v of vatOf(lines)) {
    assert.equal(ht.filter((_, i) => lines[i]!.vat_rate === v.rate).reduce((a, x) => a + x, 0), v.ht);
    assert.equal(v.ht + v.vat, lines.filter(l => l.vat_rate === v.rate).reduce((a, l) => a + l.total, 0));
  }
});

test('an update freezes the papers of earlier sales, and brings goods back from removed shelves', t => {
  const file = join(folder(t), 'rackwell.db');
  const old = new Database(file);
  old.exec(migrations[0]! + migrations[1]!);
  old.pragma('user_version = 2');
  old.exec(`INSERT INTO roles VALUES (1, 'Administrateur', '["admin"]', 1), (2, 'Employé', '["cash.use"]', 0), (3, 'Gérant', '["cash.use","finance.view"]', 0), (4, 'Magasinier', '["stock.receive"]', 0);
    INSERT INTO users VALUES (1, 'Patron', 'patron', 'x:x', 1, 1, '2026-01-01');
    INSERT INTO settings VALUES ('shopName', '"L''ancienne « boutique »"');
    INSERT INTO customers (id, name, kind, created_at) VALUES (1, 'Client "d''avant"', 'pro', '2026-01-01');
    INSERT INTO racks VALUES (1, 2, 'D1', '', 0, 0, 100, 50, 200, 0, 1, 1);
    INSERT INTO locations VALUES (10, 2, 'D1-01-N2', 1, 1, 2, 0);
    INSERT INTO products (id, sku, name, search, base_unit, default_location_id, created_at) VALUES (1, 'A1', 'Vis', 'vis', 'pièce', 10, '2026-01-01');
    INSERT INTO stock_movements (at, product_id, location_id, qty, type, unit_cost) VALUES ('2026-01-01', 1, 10, 5000, 'purchase', 1);
    INSERT INTO sales (id, number, doc_type, at, customer_id, total, user_id) VALUES ('vente-1', 'F-1', 'invoice', '2026-01-02', 1, 100, 1), ('vente-2', 'T-1', 'ticket', '2026-01-02', NULL, 100, 1);
    INSERT INTO sale_lines (sale_id, product_id, label, unit_name, factor, qty, list_price, unit_price, total, vat_rate, unit_cost) VALUES ('vente-1', 1, 'Vis', 'pièce', 1000, 1000, 100, 100, 100, 19, 1);`);
  old.close();
  const db = new Db(file);
  try {
    const ctx: Ctx = { db, user: { id: 1, name: 'Patron', permissions: new Set(['sales.sell', 'cash.use']) } };
    db.run(`UPDATE settings SET value = '"Nouvelle"' WHERE key = 'shopName'`);
    db.run(`UPDATE customers SET name = 'Nouveau'`);
    const s = sales.saleDetail(ctx, 'vente-1') as any;
    assert.deepEqual([s.shop.shopName, s.customer, s.lines[0].sku, s.restated], ["L'ancienne « boutique »", `Client "d'avant"`, 'A1', 1]);
    assert.equal((sales.saleDetail(ctx, 'vente-2') as any).customer, null);
    assert.deepEqual(db.all('SELECT location_id AS l, qty FROM stock ORDER BY 1'), [{ l: 2, qty: 5000 }, { l: 10, qty: 0 }]);
    assert.equal(db.get('SELECT default_location_id AS l FROM products')!.l, null);
    const roles = db.all('SELECT permissions FROM roles ORDER BY id').map(r => JSON.parse(r.permissions) as string[]);
    assert.ok(roles[0]!.includes('cash.withdraw'));
    assert.deepEqual(roles.slice(1), [['cash.use', 'cash.expense'], ['cash.use', 'finance.view', 'cash.expense', 'cash.withdraw'], ['stock.receive']]);
    // A new sale by the same shop shares the stored details.
    db.run(`UPDATE settings SET value = '"L''ancienne « boutique »"' WHERE key = 'shopName'`);
    db.run(`UPDATE products SET price = 100`);
    money.openCash(ctx, 0);
    const n = () => db.get('SELECT COUNT(*) AS n FROM identities')!.n;
    const before = n();
    sales.createSale(ctx, { id: uid(), docType: 'ticket', customerId: null, project: '', offline: false, lines: [{ productId: 1, unitId: null, qty: DT, unitPrice: 100 }], payments: [{ method: 'cash', amount: 100, reference: '', dueDate: null }] });
    assert.equal(n(), before);
  } finally { db.raw.close(); }
});

/* ---- Returns ---- */
test('returned goods go back to the shelves they came from, even in several returns', () => {
  const w = world(), p = w.product();
  w.stockUp(p, 2 * DT, DT, 1);
  w.stockUp(p, 5 * DT, DT, 2);
  const s = sales.createSale(w.employee, w.sale(p, 7 * DT, 2 * DT));
  assert.deepEqual(at(w, p), {});
  const saleLineId = sales.saleDetail(w.admin, s.id).lines[0]!.id;
  const back = (qty: number, locationId?: number) => sales.createReturn(w.employee, { id: uid(), saleId: s.id, refund: 'cash', lines: [{ saleLineId, qty, restock: true, locationId }] });
  back(3 * DT);
  assert.deepEqual(at(w, p), { 1: 2, 2: 1 });
  back(4 * DT);
  assert.deepEqual(at(w, p), { 1: 2, 2: 5 });
  assert.ok(w.consistent());
});

test('the place for returns can be set for the shop or for one return', () => {
  const w = world(), p = w.product();
  rack(w);
  const zone = locationId(w, 'R1-01-N1'), other = locationId(w, 'R1-01-N2');
  w.stockUp(p, 3 * DT);
  const s = sales.createSale(w.employee, w.sale(p, 3 * DT, 2 * DT));
  const saleLineId = sales.saleDetail(w.admin, s.id).lines[0]!.id;
  const back = (locationId?: number) => sales.createReturn(w.employee, { id: uid(), saleId: s.id, refund: 'cash', lines: [{ saleLineId, qty: DT, restock: true, locationId }] });
  w.db.run(`INSERT INTO settings VALUES ('returnLocationId', ?)`, String(zone));
  back();
  back(other);
  assert.deepEqual(at(w, p), { [zone]: 1, [other]: 1 });
  rack(w, { id: 1, code: 'R1', levels: 2 });
  stock.transfer(w.admin, { id: uid(), productId: p, fromId: other, toId: 1, qty: DT, note: '' });
  rack(w, { id: 1, levels: 1 });
  assert.throws(() => back(other), code('place_gone'));
});

test('a shelf removed after the sale is replaced by the place without a rack', () => {
  const w = world(), p = w.product();
  const { id } = rack(w);
  const top = locationId(w, 'R1-01-N2');
  w.stockUp(p, DT, DT, top);
  const s = sales.createSale(w.employee, w.sale(p, DT, 2 * DT));
  rack(w, { id, levels: 1 });
  sales.createReturn(w.employee, { id: uid(), saleId: s.id, refund: 'cash', lines: [{ saleLineId: sales.saleDetail(w.admin, s.id).lines[0]!.id, qty: DT, restock: true }] });
  assert.deepEqual(at(w, p), { 1: 1 });
});

/* ---- Refunds after credit ---- */
test('a credit sale that was paid back can be refunded in cash, an unpaid one cannot', () => {
  const w = world(), p = w.product(), customerId = w.customer(1000 * DT);
  const credit = (hours: number) => ago(hours, () => sales.createSale(w.employee, w.sale(p, 5 * DT, 2 * DT, { customerId, payments: [] })).id);
  const first = credit(3), second = credit(2);
  const pay = (amount: number, method: money.Method = 'cash') => money.customerPayment(w.employee, { id: uid(), customerId, method, amount, reference: '', dueDate: null });
  const cash = (id: string) => (sales.saleDetail(w.admin, id) as any).refundable / DT;
  const refund = (id: string, qty: number, how: 'cash' | 'credit' = 'cash') => sales.createReturn(w.employee, { id: uid(), saleId: id, refund: how, lines: [{ saleLineId: sales.saleDetail(w.admin, id).lines[0]!.id, qty, restock: true }] });
  assert.deepEqual([cash(first), cash(second)], [0, 0]);
  pay(10 * DT, 'cheque');
  assert.deepEqual([cash(first), cash(second)], [0, 0], 'a cheque that is not cleared is not money yet');
  money.settlePayment(w.admin, money.pendingPayments(w.admin)[0]!.id, true);
  assert.deepEqual([cash(first), cash(second)], [10, 0], 'the oldest sale is settled first');
  assert.throws(() => refund(second, DT), code('not_paid'));
  refund(first, 2 * DT);
  assert.deepEqual([cash(first), cash(second)], [6, 0]);
  pay(4 * DT);
  assert.deepEqual([cash(first), cash(second)], [6, 4]);
  assert.throws(() => refund(second, 3 * DT), /Seulement 4,000/);
  refund(second, 3 * DT, 'credit');
  assert.equal(money.customerBalance(w.admin, customerId), 0);
  refund(first, 3 * DT);
  assert.equal(cash(first), 0);
});

/* ---- Cash handed out ---- */
test('an employee pays small expenses, and only the administrator takes money out', () => {
  const w = world();
  const out = (ctx: Ctx, category: string, amount: number) => money.addExpense(ctx, { id: uid(), category, amount, note: '', fromTill: true });
  assert.throws(() => out(w.employee, 'Retrait du propriétaire', DT), code('forbidden'));
  assert.throws(() => out(w.employee, 'Transport', 100 * DT + 1), code('cash_limit'));
  out(w.employee, 'Transport', 100 * DT);
  out(w.admin, 'Retrait du propriétaire', 5000 * DT);
  const p = w.product({ price: 60 * DT });
  const s = sales.createSale(w.employee, w.sale(p, 2 * DT, 60 * DT));
  const back = (ctx: Ctx) => sales.createReturn(ctx, { id: uid(), saleId: s.id, refund: 'cash', lines: [{ saleLineId: sales.saleDetail(w.admin, s.id).lines[0]!.id, qty: 2 * DT, restock: true }] });
  assert.throws(() => back(w.employee), code('cash_limit'));
  back(w.admin);
});

/* ---- Shelves ---- */
test('nothing arrives on a removed shelf, and it is nobody\'s usual place any more', () => {
  const w = world();
  const { id } = rack(w);
  const top = locationId(w, 'R1-01-N2');
  const p = w.product({ defaultLocationId: top });
  assert.equal(rack(w, { id, levels: 1 }).homeless, 1);
  assert.equal(listProducts(w.admin, [p])[0]!.defaultLocationId, null);
  w.stockUp(p, DT);
  for (const attempt of [
    () => w.stockUp(p, DT, DT, top),
    () => stock.transfer(w.admin, { id: uid(), productId: p, fromId: 1, toId: top, qty: DT, note: '' }),
    () => stock.adjust(w.employee, { id: uid(), productId: p, locationId: top, qty: DT, reason: 'found', note: '' }),
    () => stock.openCount(w.employee, top),
    () => w.product({ defaultLocationId: top }),
  ]) assert.throws(attempt, code('place_gone'));
  assert.deepEqual(at(w, p), { 1: 1 });
});

test('the seller can name the shelf the goods came from', () => {
  const w = world(), p = w.product();
  w.stockUp(p, 5 * DT, DT, 1);
  w.stockUp(p, 5 * DT, DT, 2);
  const s = w.sale(p, 2 * DT, 2 * DT);
  sales.createSale(w.employee, { ...s, lines: [{ ...s.lines[0]!, locationId: 2 }] });
  assert.deepEqual(at(w, p), { 1: 5, 2: 3 });
});

/* ---- Daily review ---- */
test('a flagged operation leaves the list once someone has looked at it', () => {
  const w = world();
  sales.createSale(w.employee, w.sale(w.product(), DT, DT, { offline: true }));
  const list = () => (home(w.admin) as any).review as { id: number }[];
  assert.equal(list().length, 1);
  assert.throws(() => markReviewed(w.employee, list()[0]!.id), code('forbidden'));
  markReviewed(w.admin, list()[0]!.id);
  assert.equal(list().length, 0);
  assert.equal(w.db.get('SELECT reviewed_by FROM audit_log WHERE review = 1')!.reviewed_by, w.admin.user.id);
});

test('a change of VAT or of the content of a box is written with both values, and shown to the administrator', () => {
  const { db, admin, employee, product } = world(), id = product({ name: 'Faïence', baseUnit: 'm²', units: [{ name: 'boîte', factor: 1440, price: null, proPrice: null }] });
  const p = listProducts(admin, [id])[0]!, save = (who: Ctx, over: object) => saveProduct(who, { ...p, ...over } as never), units = (factor: number) => [{ ...p.units[0]!, factor }];
  const last = () => { const a = db.get('SELECT * FROM audit_log ORDER BY id DESC LIMIT 1')!; return [JSON.parse(a.detail).flags, a.review]; };
  save(employee, { name: 'Faïence bleue' });
  assert.deepEqual(last(), [undefined, 0]);
  save(employee, { vatRate: 7, units: units(1500) });
  assert.deepEqual(last(), [['TVA : 19 % → 7 %.', 'Contenu de « boîte » : 1,44 → 1,5 m².'], 1]);
  const waiting = () => (home(admin) as { toReview: number }).toReview;
  assert.equal(waiting(), 1);
  save(admin, { vatRate: 19, units: units(1440) });
  assert.deepEqual([last()[1], waiting()], [0, 1], 'their own change needs no check');
  save(employee, { vatRate: 19, units: [] });
  save(employee, { vatRate: 19, units: [{ name: 'boîte', factor: 2000, price: null, proPrice: null }] });
  assert.deepEqual(last(), [['Contenu de « boîte » : 1,44 → 2 m².', 'Unité ajoutée : « boîte », 2 m².'], 1], 'removing the box first does not hide it');
});
