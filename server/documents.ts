import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actionsFor, checkTotals, provenCharges, receiptAmounts, costOf, emptyDraft, emptyLine, type Action, type DocLine, type Draft } from '../shared/documents.ts';
import { checkNumber, keysOf, learnReceipt } from './invoices.ts';
import { sameCodes } from '../shared/codes.ts';
import { formatMoney, formatQty, lineTotal, normalize, withVat } from '../shared/units.ts';
import { audit, can, fail, need, now, once, settings, type Ctx, type Db, type Row } from './db.ts';
import { suggestInvoice, visionModel } from './invoice-vision.ts';
import { jpegSize, readPhoto, readStrip, stopReading } from './ocr.ts';
import { receive, saveOrder, seesOrderPrices, unitOf } from './purchases.ts';
import type { Reading } from './reading.ts';
import { saveDraft } from './sales.ts';

export type Reader = (photo: Buffer) => Promise<Reading>;
interface Result { action: Action; number: string | null; receiptId?: number; orderId?: number; draftId?: number; pendingId?: number }

/** A photo of a supplier's paper shows its prices, so only someone who may see them works with documents. */
function allowed(ctx: Ctx) {
  need(ctx, 'stock.receive');
  if (!seesOrderPrices(ctx)) fail("Ces documents montrent les prix d'achat. Votre rôle ne les voit pas.", 'forbidden', 403);
}

export class Documents {
  private db: Db;
  private dir: string;
  private reader: Reader;
  private closed = false;

  constructor(db: Db, dir: string | null, reader: Reader = readPhoto) {
    this.db = db;
    this.dir = dir ?? join(tmpdir(), `rackwell-${randomUUID()}`);
    this.reader = reader;
    // The program stopped while reading. The photo is there, so it can be read again.
    db.run(`UPDATE document_pages SET status = 'failed' WHERE status = 'reading'`);
  }
  close() { this.closed = true; return this.reader === readPhoto ? stopReading() : undefined; }

  private open(id: number) {
    const d = this.db.get('SELECT * FROM documents WHERE id = ?', id) ?? fail('Document introuvable.', 'not_found', 404);
    if (d.status !== 'open') fail('Ce document a déjà été traité.', 'done', 409);
    return d;
  }
  private store(photo: Buffer) {
    if (!jpegSize(photo)) fail("Cette photo n'est pas lisible. Reprenez-la.");
    const file = `${createHash('sha256').update(photo).digest('hex')}.jpg`, path = join(this.dir, file);
    if (!existsSync(path)) {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(`${path}.partiel`, photo, { flush: true });
      renameSync(`${path}.partiel`, path);
    }
    return file;
  }
  photo(ctx: Ctx, file: string) {
    allowed(ctx);
    const path = join(this.dir, file);
    if (!/^[0-9a-f]{64}\.jpg$/.test(file) || !this.db.get('SELECT 1 FROM document_pages WHERE file = ?', file) || !existsSync(path)) fail('Photo introuvable.', 'not_found', 404);
    return path;
  }

  async suggest(ctx: Ctx, id: number, version: number, pageId: number) {
    allowed(ctx);
    this.current(id, version);
    const page = this.db.get('SELECT file FROM document_pages WHERE id = ? AND document_id = ?', pageId, id)
      ?? fail('Page introuvable.', 'not_found', 404);
    const suggestion = await suggestInvoice(this.photo(ctx, page.file));
    this.current(id, version);
    audit(ctx, 'read', 'document', id, { pageId, model: visionModel() });
    return suggestion;
  }

  /** A selection only returns a proposal. It never writes to the draft or changes the page. */
  async strip(ctx: Ctx, id: number, input: { version: number; pageId: number; top: number; bottom: number; vision: boolean }) {
    allowed(ctx);
    const { version, pageId, vision } = input;
    this.current(id, version);
    const page = this.db.get('SELECT file FROM document_pages WHERE id = ? AND document_id = ?', pageId, id)
      ?? fail('Page introuvable.', 'not_found', 404);
    if (vision && !visionModel()) fail('La lecture manuscrite locale est désactivée.');
    const image = readFileSync(this.photo(ctx, page.file));
    const result = await readStrip(image, input).catch(() => fail('Lecture impossible. Ajustez la zone ou ajoutez la ligne à la main.'));
    const lines = result.crop ? (await suggestInvoice(result.crop)).lines : result.lines;
    this.current(id, version);
    audit(ctx, 'read', 'document', id, { pageId, strip: true, model: vision ? visionModel() : 'OCR' });
    return { text: result.text, count: lines.length, line: lines.length === 1 ? lines[0] : null };
  }

  /** Keeps the photo, and reads it in the background. The same photo sent twice is the same document. */
  addPage(ctx: Ctx, input: { id: string; documentId: number | null; photo: Buffer; manual?: boolean }): { id: number; known: boolean } {
    allowed(ctx);
    if (!jpegSize(input.photo)) fail("Cette photo n'est pas lisible. Reprenez-la.");
    const file = this.store(input.photo);
    let page = 0;
    const r = once(ctx, input.id, 'document_page', () => {
      const known = this.db.get(`SELECT d.id FROM document_pages p JOIN documents d ON d.id = p.document_id WHERE p.file = ? AND d.status <> 'dismissed'`, file);
      if (known) {
        if (input.documentId && input.documentId !== known.id) fail('Cette page appartient déjà à un autre document.', 'duplicate', 409);
        return { id: known.id as number, known: true };
      }
      let id = input.documentId;
      if (id) this.open(id);
      else {
        id = this.db.insert('INSERT INTO documents (at, user_id, draft) VALUES (?,?,?)', now(), ctx.user.id, JSON.stringify(input.manual ? { ...emptyDraft(), kind: 'invoice', own: false } : emptyDraft()));
        audit(ctx, 'create', 'document', id);
      }
      if (input.manual) {
        this.db.insert("INSERT INTO document_pages (document_id, file, status, reading) VALUES (?,?,'read',?)", id, file, JSON.stringify({ manual: true }));
        if (input.documentId) this.db.run('UPDATE documents SET version = version + 1 WHERE id = ?', id);
      } else page = this.db.insert(`INSERT INTO document_pages (document_id, file, status) VALUES (?,?,'reading')`, id, file);
      return { id, known: false };
    });
    if (page) this.read(page, input.photo);
    return r;
  }
  /** Reads a page again, for example once it has been turned the right way up. Its lines are replaced. */
  readAgain(ctx: Ctx, pageId: number, input: { photo?: Buffer }) {
    allowed(ctx);
    if (input.photo && !jpegSize(input.photo)) fail("Cette photo n'est pas lisible. Reprenez-la.");
    const file = input.photo && this.store(input.photo);
    const p = this.db.get('SELECT * FROM document_pages WHERE id = ?', pageId) ?? fail('Page introuvable.', 'not_found', 404);
    const photo = input.photo ?? readFileSync(this.photo(ctx, p.file));
    this.open(p.document_id);
    if (!this.db.run(`UPDATE document_pages SET status = 'reading', file = ? WHERE id = ? AND status <> 'reading'`, file ?? p.file, pageId).changes) fail('Cette page est déjà en cours de lecture.', 'busy', 409);
    if (file && file !== p.file) this.forget([p.file]);
    this.read(pageId, photo);
    return { id: p.document_id as number };
  }
  private read(pageId: number, photo: Buffer) {
    this.reader(photo).then(r => { if (!this.closed) this.fill(pageId, r); }).catch(e => {
      if (this.closed) return;
      console.error(now(), 'La lecture du document a échoué :', e);
      this.db.run(`UPDATE document_pages SET status = 'failed' WHERE id = ?`, pageId);
    });
  }

  /** Puts what was read in the draft. A field that already has a value keeps it. */
  private fill(pageId: number, r: Reading) {
    this.db.tx(() => {
      const p = this.db.get('SELECT * FROM document_pages WHERE id = ?', pageId);
      const doc = p && this.db.get(`SELECT * FROM documents WHERE id = ? AND status = 'open'`, p.document_id);
      if (!p || !doc) return;
      this.db.run(`UPDATE document_pages SET status = 'read', reading = ? WHERE id = ?`, JSON.stringify(r), pageId);
      const d: Draft = JSON.parse(doc.draft);
      const empty = !d.lines.some(l => l.page !== pageId);
      d.kind ??= r.kind;
      d.number ||= r.number;
      d.date ??= r.date;
      if (empty) d.ttc = r.ttc;
      // The totals are on the last page.
      if (r.totals.ttc != null || r.totals.ht != null) d.totals = r.totals;
      if (d.own === null && !d.supplierId) Object.assign(d, this.author(r.text));
      const lines: DocLine[] = r.lines.map(l => ({ ...emptyLine(), ...l, page: pageId }));
      const at = d.lines.findIndex(l => l.page === pageId);
      d.lines = d.lines.filter(l => l.page !== pageId);
      d.lines.splice(at < 0 ? d.lines.length : at, 0, ...lines);
      if (r.charges?.length) d.charges ??= provenCharges(d, r.charges);
      this.match(d);
      this.write(doc.id, d);
    });
  }
  private write(id: number, d: Draft) {
    this.db.run('UPDATE documents SET draft = ?, supplier_id = ?, number = ?, version = version + 1 WHERE id = ?', JSON.stringify(d), d.supplierId, d.number, id);
  }

  /**
   * Who wrote the paper. A supplier prints the name, address and tax number of this shop as its client, so those prove nothing.
   * A supplier known here is recognised by its own tax number, telephone or name; this shop by its telephone, which suppliers rarely print.
   */
  private author(text: string): Pick<Draft, 'own' | 'supplierId'> {
    const digits = text.split('\n').map(l => l.replace(/\D/g, '')).join('\n'), plain = ` ${normalize(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
    const shop = settings(this.db);
    const has = (n: string, least: number) => { const d = n.replace(/\D/g, '').replace(/^00216|^216(?=\d{8}$)/, ''); return d.length >= least && digits.includes(d); };
    const hits = this.db.all('SELECT id, name, phone, tax_id FROM suppliers WHERE active = 1').filter(s =>
      (s.tax_id && s.tax_id !== shop.taxId && has(s.tax_id.slice(0, 9), 7)) || has(s.phone, 8) || (normalize(s.name).length > 4 && plain.includes(` ${normalize(s.name).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `)));
    const own = has(shop.phone, 8);
    if (hits.length === 1 && !own) return { own: false, supplierId: hits[0]!.id };
    return { own: own && !hits.length ? true : null, supplierId: null };
  }

  /** Finds the articles of lines that have none, from codes that leave no doubt. */
  private match(d: Draft) {
    for (const l of d.lines) {
      if (l.productId || l.skip) continue;
      const hit = d.own ? this.byCode(l.ref, true) : (d.supplierId && this.learned(d.supplierId, l)) || this.byCode(l.ref, false);
      if (hit) Object.assign(l, hit, { locationId: l.locationId ?? this.usualPlace(hit.productId) });
    }
  }
  private learned(supplierId: number, l: DocLine) {
    const hits = keysOf(l).flatMap(k => this.db.all<{ productId: number; unitId: number | null }>(`SELECT c.product_id AS productId, c.unit_id AS unitId FROM supplier_codes c JOIN products p ON p.id = c.product_id LEFT JOIN product_units u ON u.id = c.unit_id
      WHERE c.supplier_id = ? AND c.key = ? AND p.active = 1 AND (c.unit_id IS NULL OR u.active = 1)`, supplierId, k));
    // A reference now printed with the name of another known article: someone has to look.
    return hits.length && hits.every(h => h.productId === hits[0]!.productId && h.unitId === hits[0]!.unitId) ? hits[0]! : null;
  }
  /** A barcode is the same everywhere. A reference of this shop only means something on its own papers. */
  private byCode(text: string, own: boolean) {
    if (!text || (!own && !/^\d{8,14}$/.test(text))) return null;
    const [a, b] = sameCodes(text);
    const hits = this.db.all<{ productId: number; unitId: number | null }>(`SELECT b.product_id AS productId, b.unit_id AS unitId FROM barcodes b JOIN products p ON p.id = b.product_id WHERE p.active = 1 AND b.code COLLATE NOCASE IN (?,?)
      ${own ? 'UNION SELECT id, NULL FROM products WHERE active = 1 AND sku IN (?,?)' : ''}`, ...(own ? [a, b, a, b] : [a, b]));
    return hits.length === 1 ? hits[0]! : null;
  }
  private usualPlace(productId: number) {
    return (this.db.get('SELECT l.id FROM products p JOIN locations l ON l.id = p.default_location_id AND l.active = 1 WHERE p.id = ?', productId)
      ?? this.db.get('SELECT l.id FROM stock s JOIN locations l ON l.id = s.location_id AND l.active = 1 WHERE s.product_id = ? AND s.qty > 0 ORDER BY s.qty DESC', productId))?.id as number ?? null;
  }

  list(ctx: Ctx) {
    allowed(ctx);
    const rows = this.db.all(`SELECT d.id, d.at, d.status, d.number, d.draft, d.result, pr.status AS approval, rr.number AS receiptNumber, s.name AS supplier, u.name AS user,
      (SELECT COUNT(*) FROM document_pages p WHERE p.document_id = d.id AND p.status = 'reading') AS reading
      FROM documents d JOIN users u ON u.id = d.user_id LEFT JOIN suppliers s ON s.id = d.supplier_id
      LEFT JOIN pending_receipts pr ON pr.id = (d.result ->> '$.pendingId')
      LEFT JOIN receipts rr ON rr.id = pr.receipt_id WHERE d.status <> 'dismissed' ORDER BY d.status = 'open' DESC, d.id DESC LIMIT 200`);
    return rows.map(({ draft, result, ...r }) => { const d: Draft = JSON.parse(draft); return { ...r, kind: d.kind, own: d.own, date: d.date, lines: d.lines.length, ttc: d.totals.ttc, result: result ? JSON.parse(result) as Result : null }; });
  }

  detail(ctx: Ctx, id: number) {
    allowed(ctx);
    const r = this.db.get('SELECT d.*, u.name AS user FROM documents d JOIN users u ON u.id = d.user_id WHERE d.id = ?', id) ?? fail('Document introuvable.', 'not_found', 404);
    const draft: Draft = JSON.parse(r.draft), result: Result | null = r.result ? JSON.parse(r.result) : null;
    const pending = result?.pendingId ? this.db.get('SELECT p.status, r.number FROM pending_receipts p LEFT JOIN receipts r ON r.id = p.receipt_id WHERE p.id = ?', result.pendingId) : null;
    // What the last delivery cost, for one base unit: a price a hundred times higher means a box was taken for a piece.
    const ids = JSON.stringify([...new Set(draft.lines.map(l => l.productId).filter(Boolean))]);
    const last = this.db.all('SELECT product_id, unit_cost * 1000.0 / factor AS cost FROM receipt_lines WHERE id IN (SELECT MAX(id) FROM receipt_lines WHERE product_id IN (SELECT value FROM json_each(?)) AND unit_cost > 0 GROUP BY product_id)', ids);
    return {
      id: r.id as number, at: r.at as string, status: r.status as 'open' | 'done' | 'dismissed', version: r.version as number, user: r.user as string, draft, result, pending: (pending ?? null) as { status: string; number: string | null } | null,
      pages: this.db.all<{ id: number; file: string; status: 'reading' | 'read' | 'failed'; manual: number; across: string | null; rest: string | null }>(`SELECT id, file, status, COALESCE(reading ->> '$.manual',0) AS manual, reading ->> '$.across' AS across, reading ->> '$.rest' AS rest FROM document_pages WHERE document_id = ? ORDER BY id`, id)
        .map(p => ({ ...p, across: p.across ? JSON.parse(p.across) as string[] : [], rest: p.rest ? JSON.parse(p.rest) as NonNullable<Reading['rest']> : [] })),
      vision: !!visionModel(),
      lastCosts: Object.fromEntries(last.map(l => [l.product_id, l.cost])) as Record<number, number>,
      twin: this.twin(id, draft),
      already: this.already(id, draft),
      orders: draft.supplierId && draft.own === false ? this.db.all<{ id: number; number: string; at: string }>(`SELECT id, number, at FROM purchase_orders WHERE supplier_id = ? AND status IN ('approved','partial') ORDER BY id DESC`, draft.supplierId) : [],
      receipts: draft.supplierId && draft.own === false ? this.db.all<{ id: number; number: string; doc_number: string | null; at: string; total: number }>('SELECT id, number, doc_number, at, total FROM receipts WHERE supplier_id = ? ORDER BY id DESC LIMIT 30', draft.supplierId) : [],
    };
  }
  /** The same number from the same supplier, already seen. */
  private twin(id: number, d: Draft): { document?: number; receipt?: number; number: string } | null {
    if (!d.number || !d.supplierId) return null;
    const receipt = this.db.get('SELECT id, number FROM receipts WHERE supplier_id = ? AND doc_number = ?', d.supplierId, d.number);
    if (receipt) return { receipt: receipt.id, number: receipt.number };
    const other = this.db.get(`SELECT id, number FROM documents WHERE supplier_id = ? AND number = ? AND id <> ? AND status <> 'dismissed' AND draft ->> '$.kind' IS ?`, d.supplierId, d.number, id, d.kind);
    return other ? { document: other.id, number: other.number } : null;
  }

  /** A recent delivery with the same articles: an invoice often follows goods that already came in with their delivery note. */
  private already(id: number, d: Draft) {
    if (d.kind !== 'invoice' || !d.supplierId || d.receiptId) return null;
    return this.db.get<{ id: number; number: string; at: string }>(`SELECT r.id, r.number, r.at FROM receipts r JOIN receipt_lines l ON l.receipt_id = r.id WHERE r.supplier_id = ? AND r.at > ? AND l.product_id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM documents x WHERE x.id <> ? AND x.status = 'done' AND x.draft ->> '$.kind' = 'invoice' AND x.result ->> '$.receiptId' = r.id) ORDER BY r.id DESC LIMIT 1`,
      d.supplierId, new Date(Date.parse(now()) - 60 * 864e5).toISOString(), JSON.stringify(d.lines.map(l => l.productId).filter(Boolean)), id) ?? null;
  }

  private current(id: number, version: number) {
    const doc = this.open(id);
    if (doc.version !== version) fail("Quelqu'un d'autre vient de modifier ce document. Rechargez la page.", 'changed', 409);
    if (this.db.get(`SELECT 1 FROM document_pages WHERE document_id = ? AND status = 'reading'`, id)) fail('La lecture est en cours. Attendez quelques secondes.', 'busy', 409);
    return doc;
  }
  save(ctx: Ctx, id: number, version: number, draft: Draft) {
    allowed(ctx);
    this.db.tx(() => {
      const old: Draft = JSON.parse(this.current(id, version).draft);
      if (draft.own) draft = { ...draft, supplierId: null, orderId: null, receiptId: null };
      else draft = { ...draft, customerId: null, ...(draft.supplierId !== old.supplierId ? { orderId: null, receiptId: null } : {}) };
      // Once the author is known, its codes are too.
      if (draft.supplierId !== old.supplierId || draft.own !== old.own) {
        // A code, pack and count belong to the previous issuer. Require a new count.
        if (old.supplierId || old.own) for (const l of draft.lines)
          Object.assign(l, { productId: null, unitId: null, locationId: null, delivered: null, countedFactor: null });
        this.match(draft);
      }
      for (const l of draft.lines) {
        if (!l.productId || l.delivered == null || l.skip) { l.countedFactor = null; continue; }
        const { factor } = unitOf(ctx, l.productId, l.unitId);
        if (l.countedFactor != null && l.countedFactor !== factor)
          fail('Le conditionnement a changé. Vérifiez la quantité livrée.', 'pack', 409);
        l.countedFactor = factor;
      }
      this.write(id, draft);
    });
    return this.detail(ctx, id);
  }

  /** The only step that has an effect. Runs once: the document becomes one receipt, order or quote. */
  confirm(ctx: Ctx, id: number, input: { id: string; version: number; action: Action }): Result {
    allowed(ctx);
    return once(ctx, input.id, 'document', () => {
      const d: Draft = JSON.parse(this.current(id, input.version).draft);
      if (!actionsFor(d).includes(input.action)) fail('Ce type de document ne permet pas cette action.');
      const result = { ...this.apply(ctx, d, input), action: input.action };
      if (input.action === 'receive' && result.receiptId) learnReceipt(this.db, d, ctx.user.id);
      const bad = [...checkTotals(d).problems, ...(d.reason?.trim() ? [`Motif : ${d.reason.trim()}`] : []), ...(this.twin(id, d)?.document ? ['Un autre document porte le même numéro.'] : []), ...this.gaps(d, input.action)];
      this.db.run(`UPDATE documents SET status = 'done', result = ?, decided_by = ?, decided_at = ? WHERE id = ?`, JSON.stringify(result), ctx.user.id, now(), id);
      // Confirmed although the paper does not add up: allowed, and shown to the administrator.
      audit(ctx, 'confirm', 'document', id, { number: result.number ?? d.number, ...(bad.length ? { flags: bad } : {}) }, bad.length > 0 && input.action !== 'keep' && !can(ctx, 'purchases.approve'));
      return result;
    }, JSON.stringify([id, input.version, input.action]));
  }
  /** Where the goods or the debt recorded are not what the paper says. */
  private gaps(d: Draft, action: Action) {
    if (action === 'attach') {
      const total = this.db.get('SELECT total FROM receipts WHERE id = ?', d.receiptId)?.total as number;
      return d.totals.ttc != null && Math.abs(d.totals.ttc - total) > 10 ? [`Facturé ${formatMoney(d.totals.ttc)}, réception de ${formatMoney(total)}.`] : [];
    }
    return action === 'receive' ? d.lines.filter(l => !l.skip && l.qty != null && l.delivered !== l.qty).map(l => `${l.label || l.ref} : livré ${formatQty(l.delivered ?? 0)} sur ${formatQty(l.qty!)}.`) : [];
  }
  private apply(ctx: Ctx, d: Draft, input: { id: string; action: Action }): Omit<Result, 'action'> {
    if (input.action === 'keep') return { number: null };
    if (input.action === 'attach') {
      const supplierId = d.supplierId ?? fail('Choisissez le fournisseur.');
      if (d.kind === 'invoice' && !d.number.trim()) fail('Indiquez le numéro de la facture.');
      checkNumber(this.db, supplierId, d.number, 0, d.receiptId ?? 0);
      const r = this.db.get('SELECT id, number FROM receipts WHERE id = ? AND supplier_id = ?', d.receiptId, supplierId) ?? fail('Réception introuvable.', 'not_found', 404);
      return { number: r.number, receiptId: r.id };
    }
    const lines = d.lines.filter(l => !l.skip);
    if (!lines.length) fail('Ajoutez au moins un article.');
    if (input.action === 'quote') {
      const pro = !!d.customerId && this.db.get('SELECT kind FROM customers WHERE id = ?', d.customerId)?.kind === 'pro';
      const cart = lines.map((l, i) => {
        if (!l.label && !l.productId) fail(`Ligne ${i + 1} : choisissez l'article ou écrivez son nom.`);
        if (!l.qty || l.price == null) fail(`Ligne ${i + 1} : complétez la quantité et le prix.`);
        const u = l.productId ? unitOf(ctx, l.productId, l.unitId) : null, p = u?.product;
        const price = d.ttc ? l.price! : withVat(l.price!, l.vat ?? p?.vat_rate ?? settings(this.db).vatRate);
        return { key: `${input.id}-${i}`, productId: l.productId, unitId: l.unitId, label: p?.name ?? l.label, qty: l.qty, price, ...(u && { was: { price, unit: u.name, factor: u.factor, list: pro && u.proPrice != null ? u.proPrice : u.price } }) };
      });
      const r = saveDraft(ctx, { id: `${input.id}-devis`, kind: 'quote', customerId: d.customerId, total: cart.reduce((a, l) => a + lineTotal(l.qty!, l.price!), 0), cart });
      return { number: r.number, draftId: r.id };
    }
    const supplierId = d.supplierId ?? fail('Choisissez le fournisseur.');
    const priced = lines.map((l, i) => {
      if (!l.productId) fail(`Ligne ${i + 1} : choisissez l'article, ou ignorez la ligne.`);
      const p = this.db.get('SELECT vat_rate FROM products WHERE id = ?', l.productId) ?? fail('Article introuvable.', 'not_found', 404);
      return { ...l, productId: l.productId!, rate: p.vat_rate as number, cost: costOf(d, l, p.vat_rate) ?? fail(`Ligne ${i + 1} : complétez le prix.`) };
    });
    if (input.action === 'order') {
      const r = saveOrder(ctx, { id: `${input.id}-commande`, supplierId, note: d.number ? `Devis ${d.number}` : '', lines: priced.map((l, i) => ({ productId: l.productId, unitId: l.unitId, qty: l.qty || fail(`Ligne ${i + 1} : complétez la quantité.`), unitCost: l.cost })) });
      return { number: r.number, orderId: r.id };
    }
    const invoice = d.kind === 'invoice';
    const checks = checkTotals(d);
    if (invoice && checks.missing.length) fail(checks.missing.join(' '));
    const reason = d.reason?.trim() ?? '';
    if (invoice && checks.differences.length && reason.length < 3) fail(`${checks.differences.join(' ')} Corrigez, ou expliquez l'écart.`);
    const amounts = receiptAmounts(d, l => priced.find(p => p.productId === l.productId)?.rate ?? 0);
    if (!Number.isSafeInteger(amounts.total) || amounts.total > 1e12) fail('Montant de réception trop élevé.');
    const taken = new Set<number>();
    const goods = priced.flatMap((l, i) => {
      if (l.delivered == null) fail(`Ligne ${i + 1} : indiquez la quantité livrée, 0 si rien n'est arrivé.`);
      if (!l.delivered) return [];
      const { factor, name } = unitOf(ctx, l.productId, l.unitId);
      if (factor !== (l.countedFactor ?? 1000)) fail(`Ligne ${i + 1} : conditionnement modifié. Recomptez les articles.`, 'pack', 409);
      const candidates = d.orderId ? this.db.all('SELECT * FROM purchase_order_lines WHERE order_id = ? AND product_id = ? AND factor = ? AND unit_name = ? ORDER BY id',
        d.orderId, l.productId, factor, name).filter(o => !taken.has(o.id) && o.received < o.qty) : [];
      const exact = candidates.filter(o => o.unit_cost === l.cost);
      const ol = exact.length === 1 ? exact[0] : candidates[0];
      if (candidates.length > 1 && exact.length !== 1) fail(`Ligne ${i + 1} : plusieurs lignes de commande possibles. Vérifiez le prix.`);
      if (ol) taken.add(ol.id);
      const { net, gross, rate } = amounts.lines[i]!;
      return [{ productId: l.productId, unitId: l.unitId, orderLineId: ol?.id ?? null, qty: l.delivered, unitCost: l.cost,
        vatRate: rate, reviewed: { net, gross, factor }, locationId: l.locationId ?? fail(`Ligne ${i + 1} : choisissez où ranger l'article.`) }];
    });
    if (!goods.length) fail("Rien n'est arrivé : gardez le document sans réception.");
    const opId = `${input.id}-reception`;
    const review = invoice ? [
      ...(checks.differences.length ? [...checks.differences, `Motif : ${reason}`] : []),
      ...this.gaps(d, 'receive'),
      ...(d.lines.some(l => l.skip) ? ['Lignes ignorées sur la facture.'] : []),
      ...(amounts.total !== d.totals.ttc ? [`Reçu ${formatMoney(amounts.total)} sur ${formatMoney(d.totals.ttc!)} facturés.`] : []),
    ] : [];
    const r = receive(ctx, { id: opId, review, supplierId, orderId: d.orderId, docNumber: d.number, extraCost: amounts.charges, stamp: d.totals.stamp ?? 0, apart: amounts.apart, lines: goods });
    if (r.pending) return { number: null, pendingId: this.db.get(`SELECT id FROM pending_receipts WHERE input ->> '$.id' = ?`, opId)!.id };
    return { number: r.number, receiptId: r.id! };
  }
  /** Throws a draft away, with its photos. */
  dismiss(ctx: Ctx, id: number) {
    allowed(ctx);
    this.db.tx(() => {
      this.open(id);
      this.db.run(`UPDATE documents SET status = 'dismissed', decided_by = ?, decided_at = ? WHERE id = ?`, ctx.user.id, now(), id);
      audit(ctx, 'dismiss', 'document', id);
    });
    this.forget(this.db.all<{ file: string }>('SELECT file FROM document_pages WHERE document_id = ?', id).map(p => p.file));
    return { ok: true };
  }
  /** A delivery that was refused changed nothing, so its paper can be corrected and sent again. */
  reopen(ctx: Ctx, id: number) {
    allowed(ctx);
    return this.db.tx(() => {
      const d: Row = this.db.get(`SELECT * FROM documents WHERE id = ? AND status = 'done'`, id) ?? fail('Document introuvable.', 'not_found', 404);
      const pendingId = (JSON.parse(d.result) as Result).pendingId;
      if (!pendingId || !this.db.get(`SELECT 1 FROM pending_receipts WHERE id = ? AND status = 'rejected'`, pendingId)) fail('Ce document a déjà été traité.', 'done', 409);
      this.db.run(`UPDATE documents SET status = 'open', result = NULL, version = version + 1 WHERE id = ?`, id);
      audit(ctx, 'open', 'document', id);
      return { ok: true };
    });
  }
  private forget(files: string[]) {
    for (const f of files) if (!this.db.get(`SELECT 1 FROM document_pages p JOIN documents d ON d.id = p.document_id WHERE p.file = ? AND d.status <> 'dismissed'`, f)) rmSync(join(this.dir, f), { force: true });
  }
}
export type DocumentDetail = ReturnType<Documents['detail']>;
export type DocumentRow = ReturnType<Documents['list']>[number] & { id: number; at: string; status: string; number: string; supplier: string | null; user: string; reading: number; approval: string | null; receiptNumber: string | null };
