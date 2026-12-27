import { createHash } from 'node:crypto';
import { DEFAULT_TEMPLATE, isDefault } from '../shared/invoice-template.ts';
import { formatMoney, lineTotal, toBase, vatOf } from '../shared/units.ts';
import { audit, can, clock, dayStart, fail, need, nextNumber, now, once, settings, when, type Ctx, type Row, type Settings } from './db.ts';
import { addPayment, cashIn, cashOut, customerBalance, limitCashOut, type Method } from './money.ts';
import { ledger, unitOf } from './purchases.ts';
import { allocate, isPlace, move } from './stock.ts';

export interface SaleInput {
  id: string; docType: 'ticket' | 'invoice'; customerId: number | null; project: string; offline: boolean; draftId?: number | null;
  /** Milliseconds since the sale was made, for one made offline. An age, not a date: the clock of a phone can be wrong. */
  madeAgo?: number;
  lines: { productId: number | null; unitId: number | null; label?: string; qty: number; unitPrice: number; /** Normal price that the seller had on screen. */ listPrice?: number; /** Shelf named by the seller. Otherwise the shop comes first, then the largest stock. */ locationId?: number | null }[];
  payments: { method: Method; amount: number; reference: string; dueDate: string | null }[];
}

/** Identical details are stored once, whatever the number of sales. */
function identity(ctx: Ctx, details: object) {
  const data = JSON.stringify(details);
  return (ctx.db.get('SELECT id FROM identities WHERE data = ?', data)?.id ?? ctx.db.insert('INSERT INTO identities (data) VALUES (?)', data)) as number;
}
/** The template goes with the invoice, so a copy printed later is the same paper. Sales without one had the look of the start. */
const seller = ({ shopName, address, phone, taxId, receiptFooter, invoiceTemplate }: Settings) => ({ shopName, address, phone, taxId, receiptFooter, ...(isDefault(invoiceTemplate) ? {} : { invoiceTemplate }) });

/** What makes two requests the same sale. How and when it was sent does not count. */
const digest = (s: SaleInput) => createHash('sha256').update(JSON.stringify([s.docType, s.customerId, s.lines.map(l => [l.productId, l.unitId, l.productId ? '' : l.label, l.qty, l.unitPrice]), s.payments.map(p => [p.method, p.amount])])).digest('base64url');

export function createSale(caller: Ctx, input: SaleInput) {
  const ctx: Ctx = input.offline && input.madeAgo ? { ...caller, at: new Date(clock.now() - input.madeAgo).toISOString() } : caller;
  need(ctx, 'sales.sell');
  return once(ctx, input.id, 'sale', () => {
    const { db } = ctx;
    if (!input.lines.length) fail('Le panier est vide.');
    const conf = settings(db);
    const customer = input.customerId ? db.get('SELECT * FROM customers WHERE id = ? AND active = 1', input.customerId) ?? fail('Client introuvable.', 'not_found', 404) : null;
    const flags: string[] = [];
    /** Online, a broken rule stops the sale. A sale made offline already happened, so it is saved and flagged. */
    const rule = (broken: boolean, message: string, code: string, status = 403) => {
      if (!broken) return;
      if (input.offline) flags.push(message); else fail(message, code, status);
    };

    const lines = input.lines.map(l => {
      if (!l.productId) {
        if (!l.label?.trim()) fail("Décrivez l'article divers.");
        if (l.unitPrice <= 0) fail("Indiquez le prix de l'article divers.");
        return { ...l, label: l.label!.trim(), unit: 'pièce', factor: 1000, base: 0, list: l.unitPrice, total: lineTotal(l.qty, l.unitPrice), vat: conf.vatRate, cost: 0, sku: null, from: null };
      }
      const u = unitOf(ctx, l.productId, l.unitId);
      const list = customer?.kind === 'pro' && u.proPrice != null ? u.proPrice : u.price;
      // A price can change on another device while the basket is open. The seller sees the new one before the customer pays.
      if (!input.offline && l.listPrice != null && l.listPrice !== list) fail(`Le prix de « ${u.product.name} » a changé : ${formatMoney(list)}. Vérifiez le panier, puis encaissez de nouveau.`, 'price_changed', 409);
      const floor = Math.ceil((list * (100 - conf.maxDiscount)) / 100);
      if (!can(ctx, 'sales.discount')) {
        rule(list === 0, `« ${u.product.name} » n'a pas encore de prix de vente.`, 'no_price');
        rule(l.unitPrice < floor, `Le prix de « ${u.product.name} » est inférieur au minimum autorisé.`, 'discount');
      }
      const base = toBase(l.qty, u.factor);
      if (base <= 0) fail('Quantité trop petite.');
      const gone = !!l.locationId && !isPlace(ctx, l.locationId);
      rule(gone, `L'emplacement choisi pour « ${u.product.name} » a été supprimé du plan.`, 'place_gone', 409);
      if (ctx.at && db.get(`SELECT 1 FROM count_lines l JOIN counts c ON c.id = l.count_id WHERE l.product_id = ? AND l.at > ? AND c.status <> 'rejected'`, l.productId, ctx.at))
        flags.push(`« ${u.product.name} » a été compté après cette vente, avant son envoi : vérifiez son stock.`);
      return { ...l, sku: u.product.sku as string, from: gone ? null : l.locationId ?? null, label: u.product.name as string, unit: u.name, factor: u.factor, base, list, total: lineTotal(l.qty, l.unitPrice), vat: u.product.vat_rate as number, cost: u.product.avg_cost as number };
    });

    const stamp = input.docType === 'invoice' ? conf.stampDuty : 0;
    const total = lines.reduce((a, l) => a + l.total, 0) + stamp;
    const paid = input.payments.reduce((a, p) => a + p.amount, 0);
    if (paid > total) fail('Le paiement dépasse le total.');
    const credit = total - paid;
    if (input.docType === 'invoice' && !customer) fail('Une facture doit avoir un client.');
    if (credit > 0) {
      if (!customer) fail('Une vente à crédit doit avoir un client.', 'customer_required');
      const after = customerBalance(ctx, customer!.id) + credit;
      if (!can(ctx, 'credit.override')) rule(after > customer!.credit_limit, 'Le plafond de crédit de ce client serait dépassé.', 'credit_limit');
    }

    const number = nextNumber(db, input.docType === 'invoice' ? 'F' : 'T');
    db.run('INSERT INTO sales (id, number, doc_type, at, customer_id, project, stamp, total, credit, user_id, offline, recorded_at, seller_id, buyer_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      input.id, number, input.docType, when(ctx), input.customerId, input.project.trim(), stamp, total, credit, ctx.user.id, input.offline ? 1 : 0, ctx.at ? now() : null,
      identity(ctx, seller(conf)), customer ? identity(ctx, { name: customer.name, address: customer.address, taxId: customer.tax_id, phone: customer.phone }) : null);
    if (input.draftId && !db.run('UPDATE drafts SET closed = 1, sale_id = ? WHERE id = ? AND closed = 0', input.id, input.draftId).changes) {
      const by = db.get('SELECT s.number FROM drafts d JOIN sales s ON s.id = d.sale_id WHERE d.id = ?', input.draftId)?.number;
      rule(true, by ? `Ce panier a déjà été encaissé : ${by}.` : 'Ce panier a déjà été repris ou classé par quelqu\'un d\'autre.', 'draft_done', 409);
    }
    for (const l of lines) {
      db.run('INSERT INTO sale_lines (sale_id, product_id, label, unit_name, factor, qty, list_price, unit_price, total, vat_rate, unit_cost, sku) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        input.id, l.productId, l.label, l.unit, l.factor, l.qty, l.list, l.unitPrice, l.total, l.vat, l.cost, l.sku);
      if (l.productId) for (const a of allocate(ctx, l.productId, l.base, l.from)) move(ctx, { productId: l.productId, locationId: a.locationId, qty: -a.qty, type: 'sale', ref: number, unitCost: l.cost });
    }
    for (const p of input.payments) {
      addPayment(ctx, { ...p, saleId: input.id, customerId: input.customerId });
      if (p.method === 'cash' && cashIn(ctx, p.amount, 'sale', number)) flags.push("La caisse de cette vente était déjà fermée : le montant attendu à la clôture a été corrigé.");
    }
    if (credit > 0) ledger(ctx, { customerId: customer!.id, type: 'sale', amount: credit, ref: number, note: input.project });
    const discounted = lines.some(l => l.unitPrice < l.list);
    audit(ctx, 'create', 'sale', input.id, { number, total, credit, ...(discounted ? { discounted } : {}), ...(flags.length ? { flags } : {}) }, flags.length > 0);
    return { id: input.id, number, total, credit };
  }, digest(input));
}

export function saleDetail(ctx: Ctx, id: string) {
  const sale = ctx.db.get(`SELECT s.*, u.name AS user, seller.data AS seller, COALESCE(buyer.data, json_object('name', c.name, 'address', c.address, 'taxId', c.tax_id, 'phone', c.phone)) AS buyer
    FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN identities seller ON seller.id = s.seller_id LEFT JOIN identities buyer ON buyer.id = s.buyer_id WHERE s.id = ?`, id) ?? fail('Vente introuvable.', 'not_found', 404);
  const lines = ctx.db.all(`SELECT l.id, l.product_id, l.label, l.unit_name, l.factor, l.qty, l.unit_price, l.list_price, l.total, l.vat_rate, l.sku,
    COALESCE((SELECT SUM(qty) FROM return_lines WHERE sale_line_id = l.id), 0) AS returned FROM sale_lines l WHERE sale_id = ? ORDER BY l.id`, id);
  const vat = vatOf(lines as { total: number; vat_rate: number }[]);
  // The papers of a sale keep the names and addresses, and the look, of that day.
  const { seller: from, buyer, ...own } = sale;
  const shop = from ? JSON.parse(from) : {};
  const to = JSON.parse(buyer);
  return {
    ...own as Row, customer: to.name, customer_address: to.address, customer_tax_id: to.taxId, customer_phone: to.phone, lines, vat,
    refundable: refundableCash(ctx, sale), origins: Object.fromEntries([...new Set(lines.map(l => l.product_id))].filter(Boolean).map(p => [p, origins(ctx, sale, p)])), payments: ctx.db.all('SELECT * FROM payments WHERE sale_id = ? ORDER BY id', id),
    returns: ctx.db.all('SELECT * FROM returns WHERE sale_id = ? ORDER BY at', id), shop: { ...settings(ctx.db), ...shop, invoiceTemplate: { ...DEFAULT_TEMPLATE, ...shop.invoiceTemplate } },
  };
}
export function listSales(ctx: Ctx, from: string, to: string, q: string) {
  const all = can(ctx, 'finance.view') || can(ctx, 'sales.return');
  return ctx.db.all(`SELECT s.id, s.number, s.at, s.doc_type, s.total, s.credit, s.project, s.offline, u.name AS user, c.name AS customer,
    COALESCE((SELECT SUM(total) FROM returns WHERE sale_id = s.id), 0) AS returned
    FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
    WHERE s.at >= ? AND s.at < ? AND (? OR s.user_id = ?) AND (? = '' OR s.number LIKE ? OR c.name LIKE ? OR s.project LIKE ?) ORDER BY s.at DESC LIMIT 500`,
    dayStart(from), dayStart(to, 1), all ? 1 : 0, ctx.user.id, q, `%${q}%`, `%${q}%`, `%${q}%`);
}

/** The shelves a product was sold from, with what has not come back yet. */
function origins(ctx: Ctx, sale: Row, productId: number) {
  return ctx.db.all<{ id: number; code: string; active: number; site: number; qty: number }>(`SELECT l.id, l.code, l.active, l.site_id AS site,
      -SUM(m.qty) - COALESCE((SELECT SUM(b.qty) FROM stock_movements b JOIN returns r ON r.number = b.ref WHERE b.product_id = m.product_id AND b.type = 'return' AND r.sale_id = ? AND b.location_id = l.id), 0) AS qty
    FROM stock_movements m JOIN locations l ON l.id = m.location_id WHERE m.product_id = ? AND m.type = 'sale' AND m.ref = ? GROUP BY l.id ORDER BY MIN(m.id)`, sale.id, productId, sale.number)
    // A shelf removed since then is replaced by the place without a rack of the same site.
    .map(o => (o.active ? o : { ...o, ...ctx.db.get<{ id: number; code: string }>('SELECT id, code FROM locations WHERE site_id = ? AND rack_id IS NULL ORDER BY id LIMIT 1', o.site)! }))
    .map(({ id, code, qty }) => ({ id, code, qty }));
}
function putBack(ctx: Ctx, sale: Row, productId: number, qty: number, chosen: number | null) {
  if (chosen) return [{ id: chosen, qty }];
  const from = origins(ctx, sale, productId), out: { id: number; qty: number }[] = [];
  for (const o of from) {
    const n = Math.min(qty, Math.max(0, o.qty));
    if (n) out.push({ id: o.id, qty: n });
    qty -= n;
  }
  if (qty > 0) out.push({ id: from[0]?.id ?? 1, qty });
  return out;
}

/**
 * What can be handed back in cash for this sale: the money that really came in, less what was already given back.
 * A payment on the customer's account is not tied to a sale. As in most accounts, it settles the oldest sales first,
 * so what is still owed belongs to the latest ones. Cheques that are not cleared do not count as paid.
 */
function refundableCash(ctx: Ctx, sale: Row) {
  const sum = (sql: string, ...args: unknown[]) => ctx.db.get<{ v: number }>(sql, ...args)!.v;
  const received = sum(`SELECT COALESCE(SUM(amount),0) AS v FROM payments WHERE sale_id = ? AND status = 'done'`, sale.id);
  const refunded = sum(`SELECT COALESCE(SUM(total),0) AS v FROM returns WHERE sale_id = ? AND refund = 'cash'`, sale.id);
  let repaid = 0;
  if (sale.credit > 0) {
    const owed = customerBalance(ctx, sale.customer_id) + sum(`SELECT COALESCE(SUM(amount),0) AS v FROM payments WHERE customer_id = ? AND sale_id IS NULL AND direction = 'in' AND status = 'pending'`, sale.customer_id);
    const net = `MAX(0, s.credit - COALESCE((SELECT SUM(total) FROM returns WHERE sale_id = s.id AND refund = 'credit'), 0))`;
    const credit = sum(`SELECT ${net} AS v FROM sales s WHERE id = ?`, sale.id);
    const later = sum(`SELECT COALESCE(SUM(${net}), 0) AS v FROM sales s WHERE customer_id = ? AND credit > 0 AND (at, id) > (?, ?)`, sale.customer_id, sale.at, sale.id);
    repaid = credit - Math.min(credit, Math.max(0, owed - later));
  }
  return Math.max(0, received + repaid - refunded);
}

export function createReturn(ctx: Ctx, input: { id: string; saleId: string; refund: 'cash' | 'credit'; lines: { saleLineId: number; qty: number; restock: boolean; /** Overrides the usual place for returned goods. */ locationId?: number | null }[] }) {
  need(ctx, 'sales.return');
  return once(ctx, input.id, 'return', () => {
    const { db } = ctx;
    const sale = db.get('SELECT * FROM sales WHERE id = ?', input.saleId) ?? fail('Vente introuvable.', 'not_found', 404);
    if (!input.lines.length) fail('Choisissez au moins un article à reprendre.');
    if (new Set(input.lines.map(l => l.saleLineId)).size !== input.lines.length) fail('Une ligne apparaît deux fois.');
    // Refunds use the price paid on the original sale, whatever the price is today.
    const lines = input.lines.map(l => {
      const s = db.get('SELECT * FROM sale_lines WHERE id = ? AND sale_id = ?', l.saleLineId, input.saleId) ?? fail('Ligne introuvable.', 'not_found', 404);
      const done = db.get('SELECT COALESCE(SUM(qty),0) AS qty, COALESCE(SUM(total),0) AS total FROM return_lines WHERE sale_line_id = ?', s.id)!;
      if (l.qty <= 0 || done.qty + l.qty > s.qty) fail(`La quantité reprise dépasse la quantité vendue pour « ${s.label} ».`, 'too_much', 409);
      const amount = done.qty + l.qty === s.qty ? s.total - done.total : Math.round((s.total * l.qty) / s.qty);
      return { ...l, s, amount };
    });
    const total = lines.reduce((a, l) => a + l.amount, 0);
    if (input.refund === 'cash') {
      const cash = refundableCash(ctx, sale);
      if (total > cash) fail(`${cash ? `Seulement ${formatMoney(cash)} peuvent être rendus en espèces` : 'Rien ne peut être rendu en espèces'} : cette vente n'est pas entièrement payée. Déduisez le retour du compte client.`, 'not_paid', 409);
      limitCashOut(ctx, total);
    } else if (!sale.customer_id) fail("Cette vente n'a pas de client : remboursez en espèces.");
    const number = nextNumber(db, 'AV');
    const usual = settings(db).returnLocationId;
    const returnTo = usual && isPlace(ctx, usual) ? usual : null;
    db.run('INSERT INTO returns (id, number, sale_id, at, total, refund, user_id) VALUES (?,?,?,?,?,?,?)', input.id, number, sale.id, now(), total, input.refund, ctx.user.id);
    for (const l of lines) {
      const restock = l.restock && !!l.s.product_id;
      db.run('INSERT INTO return_lines (return_id, sale_line_id, qty, total, restocked) VALUES (?,?,?,?,?)', input.id, l.s.id, l.qty, l.amount, restock ? 1 : 0);
      if (restock) {
        for (const p of putBack(ctx, sale, l.s.product_id, toBase(l.qty, l.s.factor), l.locationId ?? returnTo))
          move(ctx, { productId: l.s.product_id, locationId: p.id, qty: p.qty, type: 'return', ref: number, unitCost: l.s.unit_cost });
      }
    }
    if (input.refund === 'cash') { if (total) cashOut(ctx, total, 'refund', '', number); }
    else ledger(ctx, { customerId: sale.customer_id, type: 'return', amount: -total, ref: number });
    audit(ctx, 'return', 'sale', sale.id, { number, total, refund: input.refund });
    return { number, total };
  });
}

/** What the seller saw for one line: the price of one unit, and how much of the base unit it holds. Kept with a quote, which says what was agreed. */
export interface Seen { price: number; unit: string; factor: number; /** Normal price, when the seller typed another one. */ list?: number }
export interface DraftLine { key?: string; productId?: number | null; unitId?: number | null; label?: string; qty?: number | null; /** Set only when someone typed a price. */ price?: number | null; was?: Seen }

/** Stops a quote whose price or box is no longer the one on the seller's screen. Nothing is written: the seller looks again, then decides. */
export function checkSeen(ctx: Ctx, pro: boolean, l: DraftLine & { was: Seen }) {
  const u = unitOf(ctx, l.productId!, l.unitId ?? null), price = l.price ?? (pro && u.proPrice != null ? u.proPrice : u.price);
  if (price !== l.was.price) fail(`Le prix de « ${u.product.name} » a changé : ${formatMoney(price)}. Aucun devis n'est enregistré : vérifiez, puis recommencez.`, 'price_changed', 409);
  if (u.factor !== l.was.factor) fail(`Le contenu de l'unité « ${u.name} » de « ${u.product.name} » a changé. Aucun devis n'est enregistré : vérifiez, puis recommencez.`, 'price_changed', 409);
  return u;
}

export function saveDraft(ctx: Ctx, input: { id: string; kind: 'quote' | 'hold'; customerId: number | null; total: number; cart: DraftLine[]; replaces?: number | null }) {
  need(ctx, 'sales.sell');
  return once(ctx, input.id, 'draft', () => {
    if (input.kind === 'quote') {
      const pro = !!input.customerId && ctx.db.get('SELECT kind FROM customers WHERE id = ?', input.customerId)?.kind === 'pro';
      for (const l of input.cart) if (l.productId && l.was) checkSeen(ctx, pro, { ...l, was: l.was });
    }
    if (input.replaces && !ctx.db.run('UPDATE drafts SET closed = 1 WHERE id = ? AND closed = 0', input.replaces).changes) fail('Ce panier a déjà été encaissé ou repris par quelqu\'un d\'autre.', 'draft_done', 409);
    const number = nextNumber(ctx.db, input.kind === 'quote' ? 'D' : 'ATT');
    const id = ctx.db.insert('INSERT INTO drafts (number, kind, at, customer_id, total, cart, user_id) VALUES (?,?,?,?,?,?,?)', number, input.kind, now(), input.customerId, input.total, JSON.stringify(input.cart), ctx.user.id);
    return { id, number };
  });
}
export function listDrafts(ctx: Ctx) {
  need(ctx, 'sales.sell');
  return ctx.db.all(`SELECT d.*, c.name AS customer, u.name AS user, q.code AS showroom FROM drafts d LEFT JOIN showroom_quotes q ON q.draft_id = d.id LEFT JOIN customers c ON c.id = d.customer_id JOIN users u ON u.id = d.user_id WHERE d.closed = 0 ORDER BY d.id DESC LIMIT 100`)
    .map(d => ({ ...d, cart: JSON.parse(d.cart) }));
}
export function closeDraft(ctx: Ctx, id: number) {
  need(ctx, 'sales.sell');
  ctx.db.run('UPDATE drafts SET closed = 1 WHERE id = ?', id);
  return { ok: true };
}
export function missedSale(ctx: Ctx, input: { label: string; productId: number | null; qty: number | null }) {
  need(ctx, 'sales.sell');
  ctx.db.run('INSERT INTO missed_sales (at, label, product_id, qty, user_id) VALUES (?,?,?,?,?)', now(), input.label, input.productId, input.qty, ctx.user.id);
  return { ok: true };
}
