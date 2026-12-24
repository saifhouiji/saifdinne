import { checkNumber, learnReceipt } from './invoices.ts';
import { formatMoney, formatQtyUnit, toBase, withVat } from '../shared/units.ts';
import { audit, can, fail, need, nextNumber, now, once, settings, when, type Ctx } from './db.ts';
import { move, place, stockAt, totalStock } from './stock.ts';
import { cashOut, type Method } from './money.ts';

export interface OrderLine { productId: number; unitId: number | null; qty: number; unitCost: number }

export function unitOf(ctx: Ctx, productId: number, unitId: number | null) {
  const p = ctx.db.get('SELECT * FROM products WHERE id = ?', productId) ?? fail('Article introuvable.', 'not_found', 404);
  if (!unitId) return { product: p, name: p.base_unit as string, factor: 1000, price: p.price as number, proPrice: p.pro_price as number | null };
  const u = ctx.db.get('SELECT * FROM product_units WHERE id = ? AND product_id = ?', unitId, productId) ?? fail('Unité introuvable.', 'not_found', 404);
  const scaled = (v: number | null) => (v == null ? null : Math.round((v * u.factor) / 1000));
  return { product: p, name: u.name as string, factor: u.factor as number, price: (u.price ?? scaled(p.price)) as number, proPrice: (u.pro_price ?? (u.price == null ? scaled(p.pro_price) : null)) as number | null };
}

export function saveSupplier(ctx: Ctx, s: { id?: number; name: string; phone: string; address: string; taxId: string; note: string; active: boolean; opening?: number }) {
  need(ctx, 'suppliers.write');
  return ctx.db.tx(() => {
    if (ctx.db.get('SELECT 1 FROM suppliers WHERE name = ? AND id <> ?', s.name, s.id ?? 0)) fail('Ce fournisseur existe déjà.', 'duplicate', 409);
    const v = [s.name, s.phone, s.address, s.taxId, s.note, s.active ? 1 : 0];
    let id = s.id as number;
    if (id) ctx.db.run('UPDATE suppliers SET name=?, phone=?, address=?, tax_id=?, note=?, active=? WHERE id=?', ...v, id);
    else {
      id = ctx.db.insert('INSERT INTO suppliers (name, phone, address, tax_id, note, active) VALUES (?,?,?,?,?,?)', ...v);
      if (s.opening) ledger(ctx, { supplierId: id, type: 'opening', amount: s.opening });
    }
    audit(ctx, 'save', 'supplier', id, { name: s.name });
    return { id };
  });
}

export function ledger(ctx: Ctx, e: { customerId?: number; supplierId?: number; type: string; amount: number; ref?: string; note?: string }) {
  if (e.amount) ctx.db.run('INSERT INTO ledger (at, customer_id, supplier_id, type, amount, ref, note, user_id) VALUES (?,?,?,?,?,?,?,?)',
    when(ctx), e.customerId ?? null, e.supplierId ?? null, e.type, e.amount, e.ref ?? null, e.note ?? '', ctx.user.id);
}

export function listSuppliers(ctx: Ctx) {
  const money = can(ctx, 'suppliers.write') || can(ctx, 'finance.view');
  return ctx.db.all(`SELECT s.*, COALESCE((SELECT SUM(amount) FROM ledger WHERE supplier_id = s.id), 0) AS balance FROM suppliers s ORDER BY name`)
    .map(({ balance, ...s }) => ({ ...s, balance: money ? balance as number : null }));
}
export function supplierDetail(ctx: Ctx, id: number) {
  if (!can(ctx, 'finance.view')) need(ctx, 'suppliers.write');
  return {
    entries: ctx.db.all('SELECT l.*, u.name AS user FROM ledger l LEFT JOIN users u ON u.id = l.user_id WHERE supplier_id = ? ORDER BY l.id DESC LIMIT 200', id),
    receipts: ctx.db.all('SELECT id, number, doc_number, at, total FROM receipts WHERE supplier_id = ? ORDER BY id DESC LIMIT 100', id),
  };
}

export function saveOrder(ctx: Ctx, input: { id: string; supplierId: number; note: string; lines: OrderLine[] }) {
  need(ctx, 'purchases.write');
  return once(ctx, input.id, 'order', () => {
    const s = ctx.db.get('SELECT active FROM suppliers WHERE id = ?', input.supplierId);
    if (!s?.active) fail("Ce fournisseur n'est pas autorisé.");
    if (!input.lines.length) fail('Ajoutez au moins un article.');
    const number = nextNumber(ctx.db, 'BC');
    const id = ctx.db.insert(`INSERT INTO purchase_orders (number, supplier_id, at, status, note, user_id) VALUES (?,?,?,'draft',?,?)`, number, input.supplierId, now(), input.note, ctx.user.id);
    for (const l of input.lines) {
      const u = unitOf(ctx, l.productId, l.unitId);
      ctx.db.run('INSERT INTO purchase_order_lines (order_id, product_id, unit_name, factor, qty, unit_cost) VALUES (?,?,?,?,?,?)', id, l.productId, u.name, u.factor, l.qty, l.unitCost);
    }
    audit(ctx, 'create', 'order', id, { number });
    return { id, number };
  });
}
export function setOrderStatus(ctx: Ctx, id: number, status: 'approved' | 'cancelled') {
  need(ctx, 'purchases.approve');
  const from = status === 'approved' ? ['draft', 'draft'] : ['draft', 'approved'];
  if (!ctx.db.run('UPDATE purchase_orders SET status=?, approved_by=? WHERE id=? AND status IN (?,?)', status, ctx.user.id, id, ...from).changes)
    fail("L'état de cette commande a changé entre-temps.", 'done', 409);
  audit(ctx, status, 'order', id);
  return { ok: true };
}
/** Preparing an order needs its prices. Someone who only receives goods works without them. */
export const seesOrderPrices = (ctx: Ctx) => can(ctx, 'purchases.write') || can(ctx, 'costs.view') || can(ctx, 'purchases.approve');

export function listOrders(ctx: Ctx) {
  const prices = seesOrderPrices(ctx);
  const lines = Map.groupBy(ctx.db.all('SELECT l.*, p.name AS product, p.base_unit, p.default_location_id FROM purchase_order_lines l JOIN products p ON p.id = l.product_id'), l => l.order_id);
  const orders = ctx.db.all(`SELECT o.*, s.name AS supplier, u.name AS user FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT 200`)
    .map(o => ({ ...o, lines: lines.get(o.id) ?? [], total: (lines.get(o.id) ?? []).reduce((a, l) => a + Math.round((l.qty * l.unit_cost) / 1000), 0) as number | null }));
  return prices ? orders : orders.map(o => ({ ...o, total: null, lines: o.lines.map(l => ({ ...l, unit_cost: null })) }));
}

export interface ReceiveInput {
  id: string; supplierId: number; orderId: number | null; docNumber: string; extraCost: number;
  /** Stamp duty of the supplier's invoice: owed, but not part of the cost of the goods. */
  stamp?: number;
  /** Internal only. The public receipt endpoint never accepts computed amounts. */
  review?: string[];
  lines: { productId: number; unitId: number | null; orderLineId?: number | null; qty: number; /** Null: the price of the order. */ unitCost: number | null; locationId: number; /** Rate printed on the document. Without it, the rate of the article. */ vatRate?: number | null; reviewed?: { net: number; gross: number; factor: number } }[];
}
interface Received { id: number | null; number: string | null; total: number | null; pending: boolean; reasons: string[] }

/** The lines with their order line and their price, after the checks that nobody can override. */
function checkReceipt(ctx: Ctx, input: ReceiveInput, statuses: string[], pendingId = 0) {
  const { db } = ctx;
  if (!input.lines.length) fail('Ajoutez au moins un article.');
  if (!db.get('SELECT 1 FROM suppliers WHERE id = ? AND active = 1', input.supplierId)) fail("Ce fournisseur n'est pas autorisé.");
  const doc = input.docNumber.trim() || null;
  if (doc) checkNumber(db, input.supplierId, doc, pendingId);
  if (input.orderId) {
    const o = db.get('SELECT * FROM purchase_orders WHERE id = ?', input.orderId);
    if (!o || o.supplier_id !== input.supplierId || !statuses.includes(o.status)) fail("Cette commande n'est pas approuvée ou est déjà terminée. Rechargez la liste des commandes.", 'done', 409);
  }
  const lines = input.lines.map(l => {
    const ol = l.orderLineId ? db.get('SELECT * FROM purchase_order_lines WHERE id = ? AND order_id = ? AND product_id = ?', l.orderLineId, input.orderId, l.productId) ?? fail('Ligne de commande introuvable.') : null;
    const { product, ...unit } = unitOf(ctx, l.productId, l.unitId);
    const u = ol ? { name: ol.unit_name as string, factor: ol.factor as number } : unit;
    if (l.reviewed && (l.reviewed.factor !== unit.factor || unit.factor !== u.factor))
      fail('Le conditionnement a changé. Refusez puis recomptez la livraison.', 'changed', 409);
    place(ctx, l.locationId);
    const unitCost: number = l.unitCost ?? ol?.unit_cost ?? fail("Votre rôle ne voit pas les prix d'achat : réceptionnez à partir d'une commande.", 'forbidden', 403);
    return { ...l, name: product.name as string, ol, u, unitCost, base: toBase(l.qty, u.factor), ht: l.reviewed?.net ?? Math.round((l.qty * unitCost) / 1000) };
  });
  if (lines.some(l => l.base <= 0)) fail('Les quantités doivent être supérieures à zéro.');
  return { doc, lines };
}

/** How a delivery differs from what was approved. Quantities are added up first: the same line can come twice in one form. */
function differences(ctx: Ctx, input: ReceiveInput, lines: ReturnType<typeof checkReceipt>['lines']) {
  if (!input.orderId) return [];
  const { costTolerance } = settings(ctx.db);
  const out: string[] = [];
  for (const [id, group] of Map.groupBy(lines, l => l.ol?.id as number | undefined)) {
    const { ol, name, u } = group[0]!;
    if (!id || !ol) { for (const l of group) out.push(`${l.name} : absent de la commande.`); continue; }
    const qty = group.reduce((a, l) => a + l.qty, 0), left = Math.max(0, ol.qty - ol.received);
    if (qty > left) out.push(`${name} : ${formatQtyUnit(qty, u.name)} pour ${formatQtyUnit(left, u.name)} à recevoir.`);
    const other = group.find(l => Math.abs(l.unitCost - ol.unit_cost) * 100 > costTolerance * ol.unit_cost);
    if (other) out.push(`${name} : prix de ${formatMoney(other.unitCost)} au lieu de ${formatMoney(ol.unit_cost)}.`);
  }
  return out;
}

/**
 * Unit costs are entered before VAT, as on a supplier invoice. The debt recorded includes VAT.
 * A delivery that differs from its order waits for approval, unless the person receiving may approve.
 */
export function receive(ctx: Ctx, input: ReceiveInput): Received {
  need(ctx, 'stock.receive');
  return once(ctx, input.id, 'receive', () => {
    // A price that the person cannot see is not taken from the form either.
    if (!seesOrderPrices(ctx)) input = { ...input, lines: input.lines.map(l => ({ ...l, unitCost: null })) };
    const { doc, lines } = checkReceipt(ctx, input, ['approved', 'partial']);
    const reasons = [...(input.review ?? []), ...differences(ctx, input, lines)];
    if (reasons.length && !can(ctx, 'purchases.approve')) {
      const id = ctx.db.insert('INSERT INTO pending_receipts (at, user_id, supplier_id, order_id, doc_number, input, reasons) VALUES (?,?,?,?,?,?,?)',
        now(), ctx.user.id, input.supplierId, input.orderId, doc, JSON.stringify(input), JSON.stringify(reasons));
      audit(ctx, 'submit', 'receipt', id, { flags: reasons });
      return { id: null, number: null, total: null, pending: true, reasons: seesOrderPrices(ctx) ? reasons : [] };
    }
    const r = record(ctx, input, doc, lines, ctx.user.id, reasons);
    return { ...r, total: seesOrderPrices(ctx) ? r.total : null, pending: false, reasons };
  });
}

function record(ctx: Ctx, input: ReceiveInput, doc: string | null, lines: ReturnType<typeof checkReceipt>['lines'], userId: number, reasons: string[]) {
  const { db } = ctx;
  const goods = lines.reduce((a, l) => a + l.ht, 0);
  const vat = (id: number) => db.get('SELECT vat_rate FROM products WHERE id = ?', id)!.vat_rate as number;
  const total = lines.reduce((a, l) => a + (l.reviewed?.gross ?? withVat(l.ht, l.vatRate ?? vat(l.productId))), 0) + input.extraCost + (input.stamp ?? 0);
  const number = nextNumber(db, 'BR');
  const id = db.insert('INSERT INTO receipts (number, supplier_id, order_id, doc_number, at, extra_cost, total, user_id) VALUES (?,?,?,?,?,?,?,?)',
    number, input.supplierId, input.orderId, doc, now(), input.extraCost, total, userId);
  for (const l of lines) {
    const value = l.ht + (goods ? Math.round((input.extraCost * l.ht) / goods) : 0);
    const before = Math.max(0, totalStock(ctx, l.productId));
    const old = db.get('SELECT avg_cost FROM products WHERE id = ?', l.productId)!.avg_cost as number;
    const unitCost = Math.round((value * 1e6) / l.base);
    const avg = Math.round((before * old + value * 1e6) / (before + l.base));
    move(ctx, { productId: l.productId, locationId: l.locationId, qty: l.base, type: 'purchase', ref: number, unitCost });
    if (value > 0) db.run('UPDATE products SET avg_cost = ? WHERE id = ?', avg, l.productId);
    db.run('INSERT INTO receipt_lines (receipt_id, product_id, location_id, unit_name, factor, qty, unit_cost) VALUES (?,?,?,?,?,?,?)', id, l.productId, l.locationId, l.u.name, l.u.factor, l.qty, l.unitCost);
    if (l.ol) db.run('UPDATE purchase_order_lines SET received = received + ? WHERE id = ?', l.qty, l.ol.id);
  }
  if (input.orderId) {
    const open = db.get('SELECT 1 FROM purchase_order_lines WHERE order_id = ? AND received < qty', input.orderId);
    db.run('UPDATE purchase_orders SET status = ? WHERE id = ?', open ? 'partial' : 'received', input.orderId);
  }
  ledger(ctx, { supplierId: input.supplierId, type: 'purchase', amount: total, ref: number, note: doc ?? '' });
  audit(ctx, 'receive', 'receipt', id, { number, total, ...(reasons.length ? { flags: reasons } : {}) }, !input.orderId && !can(ctx, 'purchases.approve'));
  return { id, number, total };
}

export function pendingReceipts(ctx: Ctx) {
  need(ctx, 'stock.receive');
  const prices = seesOrderPrices(ctx);
  return ctx.db.all(`SELECT r.id, r.at, r.doc_number, r.input, r.reasons, s.name AS supplier, u.name AS user, o.number AS "order",
    (SELECT id FROM documents WHERE status='done' AND result ->> '$.pendingId' = r.id) AS paper
    FROM pending_receipts r JOIN suppliers s ON s.id = r.supplier_id JOIN users u ON u.id = r.user_id LEFT JOIN purchase_orders o ON o.id = r.order_id WHERE r.status = 'pending' ORDER BY r.id`).map(({ input, reasons, paper, ...r }) => {
    const draft = JSON.parse(input) as ReceiveInput;
    const total = prices && paper && draft.lines.every(l => l.reviewed)
      ? draft.lines.reduce((a, l) => a + l.reviewed!.gross, draft.extraCost + (draft.stamp ?? 0)) : null;
    return {
      ...r, id: r.id as number, reasons: prices ? JSON.parse(reasons) as string[] : [],
      documentId: prices ? paper : null, total,
      lines: draft.lines.map(l => {
        const ol = l.orderLineId ? ctx.db.get('SELECT * FROM purchase_order_lines WHERE id = ?', l.orderLineId) : null;
        const { product, name } = unitOf(ctx, l.productId, l.unitId);
        return {
          product: product.name as string, unit: (ol?.unit_name ?? name) as string, qty: l.qty, ordered: (ol?.qty ?? null) as number | null, received: (ol?.received ?? null) as number | null,
          location: ctx.db.get('SELECT code FROM locations WHERE id = ?', l.locationId)!.code as string, ...(prices ? { unitCost: l.unitCost ?? ol?.unit_cost ?? null, orderCost: ol?.unit_cost ?? null } : {}),
        };
      }),
    };
  });
}
export function decideReceipt(ctx: Ctx, id: number, approve: boolean) {
  need(ctx, 'purchases.approve');
  return ctx.db.tx(() => {
    const p = ctx.db.get(`SELECT * FROM pending_receipts WHERE id = ? AND status = 'pending'`, id) ?? fail('Cette réception a déjà été traitée.', 'done', 409);
    let receipt: { id: number; number: string } | null = null;
    if (approve) {
      const input = JSON.parse(p.input) as ReceiveInput;
      // Another delivery may have completed the order since.
      const { doc, lines } = checkReceipt(ctx, input, ['approved', 'partial', 'received'], id);
      receipt = record(ctx, input, doc, lines, p.user_id, [...(input.review ?? []), ...differences(ctx, input, lines)]);
      const paper = ctx.db.get(`SELECT draft FROM documents WHERE status='done' AND result ->> '$.pendingId' = ?`, id);
      if (paper) learnReceipt(ctx.db, JSON.parse(paper.draft), ctx.user.id);
    }
    ctx.db.run('UPDATE pending_receipts SET status=?, decided_by=?, decided_at=?, receipt_id=? WHERE id=?', approve ? 'approved' : 'rejected', ctx.user.id, now(), receipt?.id ?? null, id);
    if (!approve) audit(ctx, 'reject', 'receipt', id, { flags: JSON.parse(p.reasons) });
    return { number: receipt?.number ?? null };
  });
}

export function supplierReturn(ctx: Ctx, input: { id: string; supplierId: number; productId: number; locationId: number; qty: number; amount: number; note: string }) {
  need(ctx, 'suppliers.write');
  return once(ctx, input.id, 'supplier_return', () => {
    if (stockAt(ctx, input.productId, input.locationId) < input.qty) fail("Il n'y a pas assez de stock à cet emplacement.", 'not_enough', 409);
    const number = nextNumber(ctx.db, 'RF');
    move(ctx, { productId: input.productId, locationId: input.locationId, qty: -input.qty, type: 'supplier_return', ref: number, note: input.note });
    ledger(ctx, { supplierId: input.supplierId, type: 'return', amount: -input.amount, ref: number, note: input.note });
    audit(ctx, 'return', 'supplier', input.supplierId, { number, amount: input.amount });
    return { number };
  });
}

export function paySupplier(ctx: Ctx, input: { id: string; supplierId: number; method: Method; amount: number; reference: string; dueDate: string | null; fromTill: boolean }) {
  need(ctx, 'suppliers.write');
  return once(ctx, input.id, 'pay_supplier', () => {
    const s = ctx.db.get('SELECT name FROM suppliers WHERE id = ?', input.supplierId) ?? fail('Fournisseur introuvable.', 'not_found', 404);
    ctx.db.run(`INSERT INTO payments (at, direction, supplier_id, method, amount, reference, due_date, status, user_id) VALUES (?,'out',?,?,?,?,?,?,?)`,
      now(), input.supplierId, input.method, input.amount, input.reference, input.dueDate, ['cheque', 'bill'].includes(input.method) ? 'pending' : 'done', ctx.user.id);
    if (input.method === 'cash' && input.fromTill) cashOut(ctx, input.amount, 'supplier', s.name);
    ledger(ctx, { supplierId: input.supplierId, type: 'payment', amount: -input.amount, ref: input.reference, note: input.method });
    audit(ctx, 'pay', 'supplier', input.supplierId, { amount: input.amount, method: input.method });
    return { ok: true };
  });
}
