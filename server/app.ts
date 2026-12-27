import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import cookie from '@fastify/cookie';
import statics from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ALL_PERMISSIONS, PERMISSIONS, type Permission } from '../shared/permissions.ts';
import { DOC_KINDS } from '../shared/documents.ts';
import { FINISHES, keys, MOTIFS, ROLES, USES } from '../shared/showroom.ts';
import { formatQty } from '../shared/units.ts';
import * as auth from './auth.ts';
import type { Backups } from './backup.ts';
import * as catalog from './catalog.ts';
import { correct, listSpending } from './corrections.ts';
import { Documents, type Reader } from './documents.ts';
import { AppError, audit, need, now, settings, today, type Ctx, type Db } from './db.ts';
import { addresses } from './https.ts';
import * as money from './money.ts';
import { PAPERS, PrintQueue, type Paper } from './printing.ts';
import * as purchases from './purchases.ts';
import { guardRemote, isRemote } from './remote.ts';
import * as reports from './reports.ts';
import * as sales from './sales.ts';
import { RemoteStock } from './remote-stock.ts';
import { articleOf, photoOf, saveArticle, Showroom, takesProjects } from './showroom.ts';
import { createSpecimens, deleteSpecimens, isDemo, listSpecimens } from './specimen.ts';
import * as stock from './stock.ts';

z.config(z.locales.fr());
const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const COOKIE = 'rackwell';
const id = z.number().int().positive();
const opId = z.string().min(8).max(64);
const text = z.string().trim().max(500).default('');
const name = z.string().trim().min(1, 'Le nom est obligatoire.').max(200);
const amount = z.number().int().min(0).max(1e12);
/** The price and the content of a unit, as the seller saw them. */
const seen = z.object({ price: amount, unit: z.string().max(200), factor: z.number().int().min(1).max(1e12), list: amount.optional() });
const paid = z.number().int().positive().max(1e12);
const qty = z.number().int().positive().max(1e12);
const method = z.enum(['cash', 'card', 'transfer', 'cheque', 'bill']);
const dueDate = z.iso.date().nullable().default(null);
const username = z.string().trim().regex(/^[\w.-]{3,40}$/, "L'identifiant doit avoir au moins 3 lettres ou chiffres, sans espace.");
const password = z.string().min(8, 'Le mot de passe doit avoir au moins 8 caractères.').max(200);
const day = z.iso.date();

export function buildApp(db: Db, opts: { dist?: string; backups?: Backups; /** Folder of the photographed documents. */ photos?: string; reader?: Reader; /** Port of the https address, once it is open. */ securePort?: number | null; /** Keeps the showroom site up to date by itself. */ publish?: boolean } = {}) {
  const app = Fastify({ bodyLimit: 8 * 1024 * 1024, forceCloseConnections: true });
  app.register(cookie);
  const printing = new PrintQueue();
  app.addHook('preClose', async () => printing.stop());

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ code: err.code, message: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ code: 'invalid', message: err.issues[0]?.message ?? 'Vérifiez les champs saisis.', fields: err.issues.map(i => i.path.join('.')) });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ code: 'invalid', message: 'Demande invalide.' });
    console.error(now(), req.method, req.url, err);
    return reply.code(500).send({ code: 'server', message: "Une erreur s'est produite. Rien n'a été enregistré." });
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff').header('X-Frame-Options', 'DENY').header('Referrer-Policy', 'same-origin')
      .header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'none'");
  });

  guardRemote(app);

  const setCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'strict', secure: process.env.HTTPS === '1' || isRemote(reply.request), maxAge: 14 * 3600 });
  const ctxOf = (req: FastifyRequest): Ctx => {
    const user = auth.userFromToken(db, req.cookies[COOKIE]);
    if (!user || (isRemote(req) && !user.permissions.has('admin'))) throw new AppError(401, 'login', 'Connectez-vous pour continuer.');
    return { db, user };
  };
  /** A signed-in route: parses the input, then calls the service, which checks its own permission. */
  const get = (path: string, fn: (ctx: Ctx, req: { params: any; query: any; remote: boolean }) => unknown) =>
    app.get(`/api${path}`, async req => {
      const ctx = ctxOf(req), remote = isRemote(req), read = () => fn(ctx, { params: req.params, query: req.query, remote });
      return remote ? db.reading(read) : read();
    });
  const post = <T extends z.ZodType>(path: string, schema: T, fn: (ctx: Ctx, body: z.infer<T>, params: any) => unknown) =>
    app.post(`/api${path}`, async req => { const ctx = ctxOf(req); return fn(ctx, schema.parse(req.body ?? {}), req.params); });
  const large = (path: string) => (app.post as Function).bind(app, `/api${path}`, { bodyLimit: 24 * 1024 * 1024 });
  const none = z.object({}).passthrough();
  const num = (v: string) => id.parse(Number(v));

  /* Session */
  /** Fails when the database cannot be read, so the installer and any monitor see a real answer. */
  app.get('/api/health', async () => { db.get('SELECT COUNT(*) FROM settings'); return { ok: true, version: VERSION }; });
  app.get('/api/me', async req => {
    const remote = isRemote(req), found = auth.userFromToken(db, req.cookies[COOKIE]), user = remote && !found?.permissions.has('admin') ? null : found;
    return { remote, setup: !remote && auth.needsSetup(db), user: user && { id: user.id, name: user.name, permissions: [...user.permissions] }, settings: user ? settings(db) : null, securePort: opts.securePort ?? null, projects: !!user && takesProjects(db), demo: isDemo(db) };
  });
  app.post('/api/setup', async (req, reply) => {
    const b = z.object({ name, username, password, shopName: name }).parse(req.body);
    setCookie(reply, auth.setup(db, b));
    return { ok: true };
  });
  app.post('/api/login', async (req, reply) => {
    const b = z.object({ username: z.string().max(100), password: z.string().max(200) }).parse(req.body);
    setCookie(reply, auth.login(db, b.username.trim(), b.password, isRemote(req)));
    return { ok: true };
  });
  app.post('/api/logout', async (req, reply) => {
    if (req.cookies[COOKIE]) auth.closeSession(db, req.cookies[COOKIE]!);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  /* Catalogue */
  get('/products', ctx => catalog.listProducts(ctx));
  get('/products/changes', (ctx, r) => catalog.productChanges(ctx, String(r.query.since ?? '')));
  get('/products/:id/history', (ctx, r) => catalog.productHistory(ctx, num(r.params.id)));
  const price = amount.nullable().default(null);
  const jpeg = z.string().max(11e6).regex(/^[A-Za-z0-9+/]+=*$/, "Cette photo n'est pas lisible.").transform(s => Buffer.from(s, 'base64'));
  const mm = z.number().int().min(10, 'Un carreau mesure au moins 1 cm.').max(3200, 'Un carreau mesure au plus 320 cm.');
  const tile = z.object({ shown: z.boolean(), width: mm, height: mm, use: z.enum(keys(USES)), finish: z.enum(keys(FINISHES)), motif: z.enum(keys(MOTIFS)), parentId: id.nullable(), role: z.enum(keys(ROLES)).nullable(), photo: jpeg.optional() });
  const showroom = new Showroom(db), remoteStock = new RemoteStock(db, showroom);
  if (opts.publish) app.addHook('onReady', async () => { showroom.start(); remoteStock.start(); });
  app.addHook('onClose', async () => { showroom.stop(); remoteStock.stop(); });
  post('/products', z.object({
    fromInvoice: z.boolean().optional(), id: id.optional(), sku: z.string().trim().max(40).optional(), name, category: text, brand: text, specs: text, synonyms: text, baseUnit: z.string().trim().min(1).max(30),
    price: amount, proPrice: price, vatRate: z.number().int().min(0).max(100), minStock: amount, maxStock: amount, defaultLocationId: id.nullable().default(null), active: z.boolean().default(true),
    units: z.array(z.object({ id: id.optional(), name: z.string().trim().min(1).max(30), factor: qty, price, proPrice: price })).max(20),
    barcodes: z.array(z.object({ code: z.string().trim().max(60), unitId: id.nullable().optional(), unitName: z.string().nullable().optional() })).max(20),
    showroom: tile.optional(),
  }), (ctx, { showroom: shown, ...b }) => {
    const saved = db.tx(() => { const p = catalog.saveProduct(ctx, b); if (shown) saveArticle(ctx, p.id, shown); return p; });
    if (shown) void showroom.sync();
    if (!b.fromInvoice) return saved;
    return { ...saved, units: ctx.db.all('SELECT id, name FROM product_units WHERE product_id = ? AND active = 1', saved.id) };
  });
  post('/products/import', z.object({ csv: z.string().max(7e6), dryRun: z.boolean() }), (ctx, b) => catalog.importProducts(ctx, b.csv, b.dryRun));

  /* Showroom */
  get('/showroom', (ctx, r) => {
    const all = showroom.overview(ctx);
    // The key can change the site, so it never leaves the shop.
    return r.remote && all.manage ? { ...all, manage: { ...all.manage, key: '' } } : all;
  });
  get('/showroom/articles/:id', (ctx, r) => { need(ctx, 'showroom.write'); return articleOf(ctx, Number(r.params.id) || 0); });
  app.get('/api/showroom/photos/:hash', async (req, reply) => {
    const photo = photoOf(ctxOf(req), String((req.params as any).hash));
    return reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=31536000, immutable').send(photo);
  });
  post('/showroom', z.object({ url: z.string().max(300), open: z.boolean(), hours: z.number().int().min(1).max(720), showPrices: z.boolean(), showStock: z.boolean(), projects: z.boolean(),
    whatsapp: z.string().trim().max(30).refine(v => !v || /^(\d{8}|\d{10,15})$/.test(v.replace(/\D/g, '').replace(/^00/, '')), "Le numéro WhatsApp n'est pas valable."),
    logo: z.string().max(400_000, 'Ce logo est trop lourd.').regex(/^(data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/]+=*)?$/, "Ce logo n'est pas valable.") }), (ctx, b) => showroom.saveSite(ctx, b));
  post('/showroom/signs', z.object({ code: z.string().regex(/^[A-Z2-9]{8}$/).optional(), name, active: z.boolean() }), (ctx, b) => showroom.saveSign(ctx, b));
  post('/showroom/key', none, ctx => showroom.newKey(ctx));
  post('/showroom/send', none, ctx => showroom.sendNow(ctx));
  get('/showroom/projects/:code', (ctx, r) => showroom.openProject(ctx, String(r.params.code), String(r.query.devis ?? '')));
  post('/showroom/projects/:code/quote', z.object({ id: opId, at: z.string().max(40), customerId: id.nullable(), lines: z.array(z.object({ productId: id, unitId: id.nullable(), qty, was: seen })).min(1).max(100),
    areas: z.array(z.array(amount.nullable()).max(20)).max(20), left: z.string().max(2000) }), (ctx, b, p) => showroom.quote(ctx, String(p.code), b));

  /* The stock on the administrators' phones, away from the shop */
  get('/remote-stock', ctx => remoteStock.overview(ctx));
  post('/remote-stock/phones', z.object({ userId: id }), (ctx, b) => remoteStock.invite(ctx, b.userId));
  post('/remote-stock/phones/:id/remove', none, (ctx, _b, p) => remoteStock.remove(ctx, String(p.id)));

  /* Stock */
  get('/layout', ctx => stock.layout(ctx));
  const cm = z.number().int().min(0).max(100_000);
  post('/racks', z.object({ id: id.optional(), siteId: id, code: z.string().trim().regex(/^[A-Za-z0-9]{1,8}$/, 'Le code doit avoir 1 à 8 lettres ou chiffres.'), name: text, x: cm, y: cm, width: cm.min(20), depth: cm.min(20),
    height: cm.min(20), rotation: z.union([z.literal(0), z.literal(90)]), bays: z.number().int().min(1).max(40), levels: z.number().int().min(1).max(12) }), (ctx, b) => stock.saveRack(ctx, b));
  post('/sites', z.object({ id, name, width: cm.min(100), depth: cm.min(100) }), (ctx, b) => stock.saveSite(ctx, b));
  post('/transfers', z.object({ id: opId, productId: id, fromId: id, toId: id, qty, note: text }), (ctx, b) => stock.transfer(ctx, b));
  post('/adjustments', z.object({ id: opId, productId: id, locationId: id, qty: z.number().int().min(-1e12).max(1e12), reason: z.enum(['damaged', 'missing', 'found', 'own_use']), note: text }), (ctx, b) => {
    const sign = b.reason === 'found' ? 1 : -1;
    return stock.adjust(ctx, { ...b, qty: sign * Math.abs(b.qty) });
  });
  const decision = z.object({ approve: z.boolean() });
  post('/adjustments/:id/decide', decision, (ctx, b, p) => stock.decideAdjustment(ctx, num(p.id), b.approve));
  get('/stock/tasks', ctx => stock.stockTasks(ctx));
  post('/counts', z.object({ locationId: id }), (ctx, b) => stock.openCount(ctx, b.locationId));
  post('/counts/:id/lines', z.object({ productId: id, counted: amount }), (ctx, b, p) => stock.countLine(ctx, num(p.id), b.productId, b.counted));
  post('/counts/:id/submit', none, (ctx, _b, p) => stock.submitCount(ctx, num(p.id)));
  post('/counts/:id/decide', decision, (ctx, b, p) => stock.decideCount(ctx, num(p.id), b.approve));

  /* Purchases */
  get('/suppliers', ctx => purchases.listSuppliers(ctx));
  get('/suppliers/:id', (ctx, r) => purchases.supplierDetail(ctx, num(r.params.id)));
  post('/suppliers', z.object({ id: id.optional(), name, phone: text, address: text, taxId: text, note: text, active: z.boolean().default(true), opening: amount.optional() }), (ctx, b) => purchases.saveSupplier(ctx, b));
  post('/suppliers/pay', z.object({ id: opId, supplierId: id, method, amount: paid, reference: text, dueDate, fromTill: z.boolean() }), (ctx, b) => purchases.paySupplier(ctx, b));
  post('/suppliers/return', z.object({ id: opId, supplierId: id, productId: id, locationId: id, qty, amount, note: text }), (ctx, b) => purchases.supplierReturn(ctx, b));
  get('/orders', ctx => { need(ctx, ctx.user.permissions.has('stock.receive') ? 'stock.receive' : 'purchases.write'); return purchases.listOrders(ctx); });
  post('/orders', z.object({ id: opId, supplierId: id, note: text, lines: z.array(z.object({ productId: id, unitId: id.nullable(), qty, unitCost: amount })).min(1).max(300) }), (ctx, b) => purchases.saveOrder(ctx, b));
  post('/orders/:id/status', z.object({ status: z.enum(['approved', 'cancelled']) }), (ctx, b, p) => purchases.setOrderStatus(ctx, num(p.id), b.status));
  post('/receipts', z.object({ id: opId, supplierId: id, orderId: id.nullable().default(null), docNumber: text, extraCost: amount.default(0),
    lines: z.array(z.object({ productId: id, unitId: id.nullable(), orderLineId: id.nullable().optional(), qty, unitCost: amount.nullable(), locationId: id })).min(1).max(300) }), (ctx, b) => purchases.receive(ctx, b));
  get('/receipts/pending', ctx => purchases.pendingReceipts(ctx));
  post('/receipts/:id/decide', decision, (ctx, b, p) => purchases.decideReceipt(ctx, num(p.id), b.approve));

  /* Photographed documents */
  const documents = new Documents(db, opts.photos ?? null, opts.reader);
  const box = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() }).nullable();
  const maybe = amount.nullable(), ref = id.nullable();
  const draft = z.object({
    kind: z.enum(DOC_KINDS).nullable(), own: z.boolean().nullable(), supplierId: ref, customerId: ref, number: z.string().trim().max(60), date: dueDate, ttc: z.boolean(), orderId: ref, receiptId: ref,
    totals: z.object({ ht: maybe, vat: maybe, stamp: maybe, ttc: maybe }), charges: z.object({ amount, vat: z.number().int().min(0).max(100) }).nullable().default(null), reason: z.string().max(300).default(''),
    lines: z.array(z.object({ ref: z.string().trim().max(60), label: z.string().trim().max(200), qty: maybe, price: maybe, amount: maybe, vat: z.number().int().min(0).max(100).nullable(), page: ref, box, uncertain: z.boolean().optional(),
      productId: ref, unitId: ref, countedFactor: amount.nullable().optional(), delivered: maybe, locationId: ref, skip: z.boolean() })).max(300),
  });
  get('/documents', ctx => documents.list(ctx));
  get('/documents/:id', (ctx, r) => documents.detail(ctx, num(r.params.id)));
  large('/documents/pages')(async (req: FastifyRequest) => documents.addPage(ctxOf(req), z.object({ id: opId, documentId: ref.default(null), manual: z.boolean().optional(), photo: jpeg }).parse(req.body)));
  large('/documents/pages/:id/read')(async (req: FastifyRequest) => documents.readAgain(ctxOf(req), num((req.params as any).id), z.object({ photo: jpeg.optional() }).parse(req.body)));
  post('/documents/:id', z.object({ version: id, draft }), (ctx, b, p) => documents.save(ctx, num(p.id), b.version, b.draft));
  post('/documents/:id/strip', z.object({
    version: id, pageId: id, top: z.number().min(0).max(1), bottom: z.number().min(0).max(1), vision: z.boolean(),
  }).refine(b => b.bottom - b.top >= 0.005 && b.bottom - b.top <= 0.251), (ctx, b, p) => documents.strip(ctx, num(p.id), b));
  post('/documents/:id/suggest', z.object({ version: id, pageId: id }), (ctx, b, p) => documents.suggest(ctx, num(p.id), b.version, b.pageId));
  post('/documents/:id/confirm', z.object({ id: opId, version: id, action: z.enum(['receive', 'attach', 'order', 'quote', 'keep']) }), (ctx, b, p) => documents.confirm(ctx, num(p.id), b));
  post('/documents/:id/dismiss', none, (ctx, _b, p) => documents.dismiss(ctx, num(p.id)));
  post('/documents/:id/reopen', none, (ctx, _b, p) => documents.reopen(ctx, num(p.id)));
  app.get('/api/documents/photos/:file', async (req, reply) => {
    const file = documents.photo(ctxOf(req), String((req.params as any).file));
    return reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, no-store').send(createReadStream(file));
  });
  app.addHook('onClose', () => documents.close());
  get('/replenishment', ctx => reports.replenishment(ctx));

  /* Customers and sales */
  get('/customers', ctx => money.listCustomers(ctx));
  get('/customers/:id', (ctx, r) => money.customerDetail(ctx, num(r.params.id)));
  post('/customers', z.object({ id: id.optional(), name, phone: text, address: text, taxId: text, kind: z.enum(['individual', 'pro']), creditLimit: amount.default(0), note: text, active: z.boolean().default(true), opening: amount.optional() }), (ctx, b) => money.saveCustomer(ctx, b));
  post('/customers/pay', z.object({ id: opId, customerId: id, method, amount: paid, reference: text, dueDate }), (ctx, b) => money.customerPayment(ctx, b));
  post('/sales', z.object({
    id: opId, docType: z.enum(['ticket', 'invoice']), customerId: id.nullable().default(null), project: text, offline: z.boolean().default(false), madeAgo: z.number().int().min(0).max(1e12).optional(), draftId: id.nullable().optional(),
    lines: z.array(z.object({ productId: id.nullable(), unitId: id.nullable().default(null), label: z.string().max(200).optional(), qty, unitPrice: amount, listPrice: amount.optional(), locationId: id.nullable().optional() })).min(1).max(300),
    payments: z.array(z.object({ method, amount: paid, reference: text, dueDate })).max(10),
  }), (ctx, b) => sales.createSale(ctx, b));
  get('/sales', (ctx, r) => { need(ctx, 'sales.sell'); return sales.listSales(ctx, day.parse(r.query.from ?? today()), day.parse(r.query.to ?? today()), String(r.query.q ?? '').slice(0, 100)); });
  get('/sales/:id', (ctx, r) => { need(ctx, 'sales.sell'); return sales.saleDetail(ctx, String(r.params.id)); });
  post('/returns', z.object({ id: opId, saleId: z.string(), refund: z.enum(['cash', 'credit']), lines: z.array(z.object({ saleLineId: id, qty, restock: z.boolean(), locationId: id.nullable().optional() })).min(1) }), (ctx, b) => sales.createReturn(ctx, b));
  post('/print', z.object({ saleId: z.string().max(64), paper: z.enum(PAPERS) }), (ctx, b) => printing.add(ctx, b.saleId, b.paper));
  app.get('/api/print/next', async (req, reply) => {
    const papers = z.array(z.enum(PAPERS)).min(1).parse(String((req.query as { papers?: string }).papers ?? '').split(',')) as Paper[];
    return { job: await printing.next(ctxOf(req), papers, stop => reply.raw.once('close', stop)) };
  });
  get('/drafts', ctx => sales.listDrafts(ctx));
  post('/drafts', z.object({ id: opId, kind: z.enum(['quote', 'hold']), customerId: id.nullable(), total: amount, cart: z.array(z.looseObject({ productId: id.nullish(), unitId: id.nullish(), qty: z.number().nullish(), price: amount.nullish(), was: seen.optional() })).max(300), replaces: id.nullable().optional() }), (ctx, b) => sales.saveDraft(ctx, b));
  post('/drafts/:id/close', none, (ctx, _b, p) => sales.closeDraft(ctx, num(p.id)));
  post('/missed-sales', z.object({ label: name, productId: id.nullable().default(null), qty: qty.nullable().default(null) }), (ctx, b) => sales.missedSale(ctx, b));

  /* Cash and finance */
  get('/cash', ctx => money.cashState(ctx));
  post('/cash/open', z.object({ opening: amount }), (ctx, b) => money.openCash(ctx, b.opening));
  post('/cash/close', z.object({ counted: amount, note: text }), (ctx, b) => money.closeCash(ctx, b.counted, b.note));
  post('/expenses', z.object({ id: opId, category: name, amount: paid, note: text, fromTill: z.boolean() }), (ctx, b) => money.addExpense(ctx, b));
  get('/spending', (ctx, r) => listSpending(ctx, day.parse(r.query.from), day.parse(r.query.to)));
  post('/corrections', z.object({ id: opId, kind: z.enum(['entry', 'expense', 'withdrawal', 'cost']), target: id, amount, reason: z.string().trim().min(3, 'Indiquez le motif de la correction.').max(300) }), (ctx, b) => correct(ctx, b));
  get('/payments/pending', ctx => money.pendingPayments(ctx));
  post('/payments/:id/settle', z.object({ ok: z.boolean() }), (ctx, b, p) => money.settlePayment(ctx, num(p.id), b.ok));
  get('/home', ctx => ({ ...reports.home(ctx), backupProblems: ctx.user.permissions.has('admin') ? opts.backups?.status.problems ?? [] : [] }));
  get('/reports', (ctx, r) => reports.report(ctx, day.parse(r.query.from), day.parse(r.query.to)));

  /* Administration */
  get('/admin', ctx => {
    need(ctx, 'admin');
    return {
      users: db.all('SELECT u.id, u.name, u.username, u.active, u.role_id AS roleId, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.name'),
      roles: db.all('SELECT * FROM roles ORDER BY id').map(r => ({ ...r, permissions: JSON.parse(r.permissions) })),
      permissions: PERMISSIONS, version: VERSION, backup: opts.backups?.status ?? null, addresses: addresses(),
    };
  });
  get('/audit', (ctx, r) => {
    need(ctx, 'admin');
    return db.all('SELECT a.*, u.name AS user FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.id < ? ORDER BY a.id DESC LIMIT 100', Number(r.query.before) || Number.MAX_SAFE_INTEGER);
  });
  post('/audit/:id/reviewed', none, (ctx, _b, p) => reports.markReviewed(ctx, num(p.id)));
  post('/users', z.object({ id: id.optional(), name, username, password: password.optional(), roleId: id, active: z.boolean() }), (ctx, b) => auth.saveUser(ctx, b));
  post('/roles', z.object({ id: id.optional(), name, permissions: z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]])) }), (ctx, b) => auth.saveRole(ctx, b));
  post('/settings', z.object({ shopName: name, address: text, phone: text, taxId: text, receiptFooter: text, stampDuty: amount, maxDiscount: z.number().int().min(0).max(100), adjustmentLimit: amount, vatRate: z.number().int().min(0).max(100),
    maxCashOut: amount.optional(), costTolerance: z.number().int().min(0).max(100).optional(), returnLocationId: id.nullable().optional() }), (ctx, b) => {
    need(ctx, 'admin');
    if (b.returnLocationId) stock.place(ctx, b.returnLocationId);
    db.tx(() => {
      for (const [k, v] of Object.entries(b)) db.run('INSERT OR REPLACE INTO settings VALUES (?,?)', k, JSON.stringify(v));
      audit(ctx, 'update', 'settings', null, b);
    });
    return settings(db);
  });

  /* Test invoices, refused everywhere but in the demonstration */
  const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/, "Ce mois n'est pas valable."), percent = z.number().int().min(1).max(90);
  get('/specimens', ctx => listSpecimens(ctx));
  post('/specimens', z.object({ month, total: paid.max(1e10), dailyVariation: percent.default(20), totalVariation: percent.default(10), productIds: z.array(id).min(1, 'Choisissez au moins un article.').max(100_000).nullable().default(null) }), (ctx, b) => createSpecimens(ctx, b));
  post('/specimens/:month/delete', none, (ctx, _b, p) => deleteSpecimens(ctx, month.parse(p.month)));

  /* Files */
  app.get('/api/export/products.csv', async (req, reply) => {
    const ctx = ctxOf(req);
    need(ctx, 'admin');
    const m = (v: number | null | undefined) => (v == null ? '' : (v / 1000).toFixed(3).replace('.', ','));
    const rows = [['Référence', 'Désignation', 'Catégorie', 'Marque', 'Caractéristiques', 'Synonymes', 'Unité', 'Prix', 'Prix pro', "Prix d'achat", 'TVA', 'Code-barres', 'Stock min', 'Stock max', 'Quantité totale'],
      ...catalog.listProducts(ctx).map(p => [p.sku, p.name, p.category, p.brand, p.specs, p.synonyms, p.baseUnit, m(p.price), m(p.proPrice), m(Math.round((p.avgCost ?? 0) / 1000)), p.vatRate, p.barcodes[0]?.code ?? '', formatQty(p.minStock), formatQty(p.maxStock), formatQty(p.qty)])];
    return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="articles-${today()}.csv"`)
      .send('\ufeff' + rows.map(r => r.map(reports.csvCell).join(';')).join('\r\n'));
  });
  app.get('/api/backup', async (req, reply) => {
    const ctx = ctxOf(req);
    need(ctx, 'admin');
    if (!opts.backups) throw new AppError(404, 'not_found', 'Sauvegarde indisponible.');
    const file = await opts.backups.run();
    audit(ctx, 'download', 'backup', null);
    return reply.header('Content-Type', 'application/octet-stream').header('Content-Disposition', `attachment; filename="houijistore-${today()}.db"`).send(createReadStream(file));
  });

  const dist = opts.dist ?? resolve(import.meta.dirname, '../dist');
  if (existsSync(join(dist, 'index.html'))) {
    // Built files have their content in their name and never change; everything else is checked at each visit.
    app.register(statics, { root: dist, cacheControl: false, setHeaders: (res, path) => { res.header('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'); } });
    app.setNotFoundHandler((req, reply) =>
      /^\/(api|assets)\//.test(req.url) || req.method !== 'GET' ? reply.code(404).send({ code: 'not_found', message: 'Introuvable.' }) : reply.sendFile('index.html'));
  }
  return app;
}
