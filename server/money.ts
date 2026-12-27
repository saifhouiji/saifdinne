import { audit, can, fail, need, now, once, settings, when, type Ctx, type Row } from './db.ts';
import { withCurrent } from './corrections.ts';
import { ledger } from './purchases.ts';
import { formatMoney } from '../shared/units.ts';

export type Method = 'cash' | 'card' | 'transfer' | 'cheque' | 'bill';

export const openSessionOf = (ctx: Ctx) => ctx.db.get('SELECT * FROM cash_sessions WHERE user_id = ? AND closed_at IS NULL', ctx.user.id);

/** The open till, or for something that happened earlier, the one that was open then. */
function sessionAt(ctx: Ctx) {
  const then = ctx.at && ctx.db.get('SELECT * FROM cash_sessions WHERE user_id = ? AND opened_at <= ? AND (closed_at IS NULL OR closed_at > ?) ORDER BY id DESC LIMIT 1', ctx.user.id, ctx.at, ctx.at);
  return then || openSessionOf(ctx) || (ctx.at && ctx.db.get('SELECT * FROM cash_sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1', ctx.user.id)) || fail("Ouvrez d'abord votre caisse.", 'no_cash_session', 409);
}
/** True when the till was already closed: its money was counted, so only the expected amount was wrong. */
function record(ctx: Ctx, type: string, amount: number, ref: string | null, note: string): boolean {
  const s = sessionAt(ctx);
  ctx.db.run('INSERT INTO cash_movements (session_id, at, type, amount, ref, note) VALUES (?,?,?,?,?,?)', s.id, when(ctx), type, amount, ref, note);
  if (s.closed_at) ctx.db.run('UPDATE cash_sessions SET expected = expected + ? WHERE id = ?', amount, s.id);
  return !!s.closed_at;
}
/** Money handed out by an employee stays under a limit; above it, someone with the permission does it. */
export function limitCashOut(ctx: Ctx, amount: number) {
  const { maxCashOut } = settings(ctx.db);
  if (amount > maxCashOut && !can(ctx, 'cash.withdraw')) fail(`Au-delà de ${formatMoney(maxCashOut)}, une sortie d'espèces doit être faite par l'administrateur.`, 'cash_limit', 403);
}
export const cashIn = (ctx: Ctx, amount: number, type: string, ref: string | null = null, note = '') => record(ctx, type, amount, ref, note);
export const cashOut = (ctx: Ctx, amount: number, type: string, note = '', ref: string | null = null) => record(ctx, type, -amount, ref, note);

export function openCash(ctx: Ctx, opening: number) {
  need(ctx, 'cash.use');
  if (openSessionOf(ctx)) fail('Votre caisse est déjà ouverte.', 'done', 409);
  const id = ctx.db.insert('INSERT INTO cash_sessions (user_id, opened_at, opening) VALUES (?,?,?)', ctx.user.id, now(), opening);
  audit(ctx, 'open', 'cash', id, { opening });
  return { id };
}
export function closeCash(ctx: Ctx, counted: number, note: string) {
  need(ctx, 'cash.use');
  return ctx.db.tx(() => {
    const s = openSessionOf(ctx) ?? fail("Votre caisse n'est pas ouverte.", 'no_cash_session', 409);
    const expected = s.opening + ctx.db.get('SELECT COALESCE(SUM(amount),0) AS v FROM cash_movements WHERE session_id = ?', s.id)!.v;
    ctx.db.run('UPDATE cash_sessions SET closed_at=?, expected=?, counted=?, note=? WHERE id=?', now(), expected, counted, note, s.id);
    audit(ctx, 'close', 'cash', s.id, { expected, counted, difference: counted - expected }, counted !== expected);
    return { expected, counted, difference: counted - expected };
  });
}
/** While the till is open the cashier sees movements but not the expected total, so the closing count is honest. */
export function cashState(ctx: Ctx) {
  const s = openSessionOf(ctx);
  const all = can(ctx, 'finance.view');
  return {
    session: s ? { id: s.id, openedAt: s.opened_at, opening: s.opening, movements: ctx.db.all('SELECT * FROM cash_movements WHERE session_id = ? ORDER BY id DESC', s.id) } : null,
    /** Every open till, for whoever follows the money of the shop. */
    open: all ? ctx.db.all('SELECT c.id, c.opened_at AS openedAt, c.opening, u.name AS user FROM cash_sessions c JOIN users u ON u.id = c.user_id WHERE c.closed_at IS NULL ORDER BY c.id')
      .map(o => ({ ...o, movements: ctx.db.all('SELECT * FROM cash_movements WHERE session_id = ? ORDER BY id DESC', o.id) })) : [],
    history: ctx.db.all(`SELECT c.*, u.name AS user FROM cash_sessions c JOIN users u ON u.id = c.user_id WHERE c.closed_at IS NOT NULL AND (? OR c.user_id = ?) ORDER BY c.id DESC LIMIT 60`, all ? 1 : 0, ctx.user.id),
  };
}
export function addExpense(ctx: Ctx, input: { id: string; category: string; amount: number; note: string; fromTill: boolean }) {
  const isExpense = input.category !== 'Retrait du propriétaire';
  if (!input.fromTill) need(ctx, 'finance.view');
  else { need(ctx, 'cash.use'); need(ctx, isExpense ? 'cash.expense' : 'cash.withdraw'); limitCashOut(ctx, input.amount); }
  return once(ctx, input.id, 'expense', () => {
    if (isExpense) ctx.db.run('INSERT INTO expenses (at, category, amount, note, from_till, user_id) VALUES (?,?,?,?,?,?)', now(), input.category, input.amount, input.note, input.fromTill ? 1 : 0, ctx.user.id);
    if (input.fromTill) cashOut(ctx, input.amount, isExpense ? 'expense' : 'withdrawal', [input.category, input.note].filter(Boolean).join(' : '));
    audit(ctx, 'create', 'expense', null, input);
    return { ok: true };
  });
}

export function saveCustomer(ctx: Ctx, c: { id?: number; name: string; phone: string; address: string; taxId: string; kind: string; creditLimit: number; note: string; active: boolean; opening?: number }) {
  need(ctx, 'customers.write');
  return ctx.db.tx(() => {
    const old = c.id ? ctx.db.get('SELECT * FROM customers WHERE id = ?', c.id) ?? fail('Client introuvable.', 'not_found', 404) : null;
    const credit = can(ctx, 'customers.credit');
    const limit = credit ? c.creditLimit : old?.credit_limit ?? 0;
    // The professional price is a price decision, so it needs the same permission as credit.
    const kind = credit ? c.kind : old?.kind ?? 'individual';
    const v = [c.name, c.phone, c.address, c.taxId, kind, limit, c.note, c.active ? 1 : 0];
    let id = c.id as number;
    if (old) ctx.db.run('UPDATE customers SET name=?, phone=?, address=?, tax_id=?, kind=?, credit_limit=?, note=?, active=? WHERE id=?', ...v, id);
    else {
      id = ctx.db.insert('INSERT INTO customers (name, phone, address, tax_id, kind, credit_limit, note, active, created_at) VALUES (?,?,?,?,?,?,?,?,?)', ...v, now());
      if (c.opening && credit) ledger(ctx, { customerId: id, type: 'opening', amount: c.opening });
    }
    audit(ctx, 'save', 'customer', id, { limit, kind });
    return { id };
  });
}
export const customerBalance = (ctx: Ctx, id: number) => ctx.db.get<{ v: number }>('SELECT COALESCE(SUM(amount),0) AS v FROM ledger WHERE customer_id = ?', id)!.v;

export function listCustomers(ctx: Ctx) {
  return ctx.db.all(`SELECT c.id, c.name, c.phone, c.address, c.tax_id AS taxId, c.kind, c.credit_limit AS creditLimit, c.note, c.active,
    COALESCE((SELECT SUM(amount) FROM ledger WHERE customer_id = c.id), 0) AS balance FROM customers c ORDER BY c.name COLLATE NOCASE`).map(c => ({ ...c, active: !!c.active }));
}
export function customerDetail(ctx: Ctx, id: number) {
  let running = 0;
  const entries = ctx.db.all('SELECT id, at, type, amount, ref, note FROM ledger WHERE customer_id = ? ORDER BY id', id).map(e => ({ ...e, balance: (running += e.amount) }));
  return {
    entries: withCurrent<Row>(entries).reverse(),
    sales: ctx.db.all('SELECT id, number, at, total, credit, project FROM sales WHERE customer_id = ? ORDER BY at DESC LIMIT 100', id),
    projects: ctx.db.all(`SELECT project, COUNT(*) AS n, SUM(total) AS total FROM sales WHERE customer_id = ? AND project <> '' GROUP BY project ORDER BY MAX(at) DESC`, id),
  };
}
export function customerPayment(ctx: Ctx, input: { id: string; customerId: number; method: Method; amount: number; reference: string; dueDate: string | null }) {
  need(ctx, 'sales.sell');
  return once(ctx, input.id, 'customer_payment', () => {
    const c = ctx.db.get('SELECT name FROM customers WHERE id = ?', input.customerId) ?? fail('Client introuvable.', 'not_found', 404);
    if (input.amount > customerBalance(ctx, input.customerId)) fail('Le montant dépasse ce que le client doit.');
    addPayment(ctx, { ...input, saleId: null });
    if (input.method === 'cash') cashIn(ctx, input.amount, 'customer', null, c.name);
    ledger(ctx, { customerId: input.customerId, type: 'payment', amount: -input.amount, ref: input.reference, note: input.method });
    audit(ctx, 'payment', 'customer', input.customerId, { amount: input.amount, method: input.method });
    return { balance: customerBalance(ctx, input.customerId) };
  });
}
export function addPayment(ctx: Ctx, p: { saleId: string | null; customerId: number | null; method: Method; amount: number; reference: string; dueDate: string | null }) {
  const later = p.method === 'cheque' || p.method === 'bill';
  if (p.method === 'bill' && !p.dueDate) fail("Indiquez l'échéance de la traite.");
  if (later && !p.customerId) fail('Choisissez un client pour un paiement par chèque ou traite.');
  ctx.db.run(`INSERT INTO payments (at, direction, sale_id, customer_id, method, amount, reference, due_date, status, user_id) VALUES (?,'in',?,?,?,?,?,?,?,?)`,
    when(ctx), p.saleId, p.customerId, p.method, p.amount, p.reference, p.method === 'bill' ? p.dueDate : null, later ? 'pending' : 'done', ctx.user.id);
}

/** Cheques and bills (traites) still to be cashed or paid. */
export function pendingPayments(ctx: Ctx) {
  need(ctx, 'finance.view');
  return ctx.db.all(`SELECT p.*, c.name AS customer, s.name AS supplier FROM payments p LEFT JOIN customers c ON c.id = p.customer_id LEFT JOIN suppliers s ON s.id = p.supplier_id
    WHERE p.method IN ('cheque','bill') AND (p.status = 'pending' OR p.at > ?) ORDER BY p.status = 'pending' DESC, COALESCE(p.due_date, p.at)`, new Date(Date.now() - 30 * 864e5).toISOString());
}
export function settlePayment(ctx: Ctx, id: number, ok: boolean) {
  need(ctx, 'finance.view');
  return ctx.db.tx(() => {
    const p = ctx.db.get(`SELECT * FROM payments WHERE id = ? AND status = 'pending'`, id) ?? fail('Ce paiement a déjà été traité.', 'done', 409);
    ctx.db.run('UPDATE payments SET status = ? WHERE id = ?', ok ? 'done' : 'bounced', id);
    // An unpaid cheque puts the money back on the account.
    if (!ok) ledger(ctx, { ...(p.direction === 'in' ? { customerId: p.customer_id } : { supplierId: p.supplier_id }), type: 'bounced', amount: p.amount, ref: p.reference, note: p.method });
    audit(ctx, ok ? 'cleared' : 'bounced', 'payment', id, { amount: p.amount }, !ok);
    return { ok: true };
  });
}
