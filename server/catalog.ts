import { randomUUID } from 'node:crypto';
import { codeKey, sameCodes } from '../shared/codes.ts';
import { formatQty, normalize, parseMilli } from '../shared/units.ts';
import { audit, can, fail, need, now, settings, type Ctx, type Row } from './db.ts';
import { move, place } from './stock.ts';

export interface UnitInput { id?: number; name: string; factor: number; price: number | null; proPrice: number | null }
export interface ProductInput {
  fromInvoice?: boolean; id?: number; sku?: string; name: string; category: string; brand: string; specs: string; synonyms: string; baseUnit: string;
  price: number; proPrice: number | null; vatRate: number; minStock: number; maxStock: number; defaultLocationId: number | null;
  active: boolean; units: UnitInput[]; barcodes: { code: string; unitId?: number | null; unitName?: string | null }[];
}

export function listProducts(ctx: Ctx, ids?: number[]) {
  const { db } = ctx;
  // One query per table whatever the number of articles; json_each turns the list of ids into rows.
  const only = (col: string) => (ids ? `AND ${col} IN (SELECT value FROM json_each(?))` : '');
  const args = ids ? [JSON.stringify(ids)] : [];
  const units = Map.groupBy(db.all(`SELECT * FROM product_units WHERE active = 1 ${only('product_id')} ORDER BY factor`, ...args), u => u.product_id);
  const codes = Map.groupBy(db.all(`SELECT * FROM barcodes WHERE 1 ${only('product_id')}`, ...args), b => b.product_id);
  const stock = Map.groupBy(db.all(`SELECT s.product_id, s.qty, s.location_id, l.code, l.site_id FROM stock s JOIN locations l ON l.id = s.location_id
    WHERE s.qty <> 0 ${only('s.product_id')} ORDER BY s.qty DESC`, ...args), s => s.product_id);
  return db.all(`SELECT p.*, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE 1 ${only('p.id')} ORDER BY p.name COLLATE NOCASE`, ...args).map(p => ({
    id: p.id, sku: p.sku, name: p.name, category: p.category ?? '', brand: p.brand, specs: p.specs, synonyms: p.synonyms, search: p.search,
    baseUnit: p.base_unit, price: p.price, proPrice: p.pro_price, vatRate: p.vat_rate, minStock: p.min_stock, maxStock: p.max_stock,
    defaultLocationId: p.default_location_id, active: !!p.active, ...(can(ctx, 'costs.view') ? { avgCost: p.avg_cost } : {}),
    units: (units.get(p.id) ?? []).map(u => ({ id: u.id, name: u.name, factor: u.factor, price: u.price, proPrice: u.pro_price })),
    barcodes: (codes.get(p.id) ?? []).map(b => ({ code: b.code, unitId: b.unit_id })),
    stock: (stock.get(p.id) ?? []).map(s => ({ locationId: s.location_id, code: s.code, siteId: s.site_id, qty: s.qty })),
    qty: (stock.get(p.id) ?? []).reduce((a, s) => a + s.qty, 0),
  }));
}
export type Product = ReturnType<typeof listProducts>[number];

/** Changes at each start, so a device never mixes its copy with a database that was restored. */
const EPOCH = randomUUID().slice(0, 8);
/**
 * The articles changed since the `tag` of the previous answer, or all of them when the tag is not usable.
 * A shop with 10,000 articles would otherwise resend several megabytes to each device after each sale.
 */
export function productChanges(ctx: Ctx, tag: string) {
  const prefix = `${EPOCH}.${can(ctx, 'costs.view') ? 1 : 0}.`;
  const rev = ctx.db.get<{ v: number }>('SELECT COALESCE(MAX(rev), 0) AS v FROM product_changes')!.v;
  const since = tag.startsWith(prefix) ? Number(tag.slice(prefix.length)) : NaN;
  const full = !(since <= rev);
  const ids = full ? undefined : ctx.db.all('SELECT product_id FROM product_changes WHERE rev > ?', since).map(r => r.product_id as number);
  return { tag: prefix + rev, full, products: ids?.length === 0 ? [] : listProducts(ctx, ids) };
}

function categoryId(ctx: Ctx, name: string) {
  if (!name.trim()) return null;
  return ctx.db.get('SELECT id FROM categories WHERE name = ?', name.trim())?.id ?? ctx.db.insert('INSERT INTO categories (name) VALUES (?)', name.trim());
}

/** The other article that already answers to this code, as a reference or as a barcode. */
function codeOwner(ctx: Ctx, code: string, productId: number) {
  const [a, b] = sameCodes(code);
  return ctx.db.get<{ name: string; active: number }>(`SELECT name, active FROM products WHERE sku IN (?,?) AND id <> ?
    UNION ALL SELECT p.name, p.active FROM barcodes b JOIN products p ON p.id = b.product_id WHERE b.code COLLATE NOCASE IN (?,?) AND p.id <> ? LIMIT 1`, a, b, productId, a, b, productId);
}
/** Codes shared by two articles, or by two units of one article, saved before this was refused. */
export const countSharedCodes = (ctx: Ctx) => ctx.db.get<{ v: number }>(`SELECT
  (SELECT COUNT(*) FROM barcodes b JOIN products p ON p.sku = b.code JOIN products q ON q.id = b.product_id WHERE p.active = 1 AND q.active = 1 AND (p.id <> q.id OR b.unit_id IS NOT NULL))
  + (SELECT COUNT(*) FROM barcodes a JOIN barcodes b ON b.code = '0' || a.code JOIN products p ON p.id = a.product_id JOIN products q ON q.id = b.product_id
      WHERE length(a.code) = 12 AND a.code NOT GLOB '*[^0-9]*' AND p.active = 1 AND q.active = 1 AND (p.id <> q.id OR a.unit_id IS NOT b.unit_id))
  + (SELECT COUNT(*) FROM barcodes a JOIN barcodes b ON b.code COLLATE NOCASE = a.code AND b.code > a.code JOIN products p ON p.id = a.product_id JOIN products q ON q.id = b.product_id
      WHERE p.active = 1 AND q.active = 1 AND (p.id <> q.id OR a.unit_id IS NOT b.unit_id)) AS v`)!.v;

export function saveProduct(ctx: Ctx, input: ProductInput) {
  need(ctx, 'products.write');
  const { db } = ctx;
  return db.tx(() => {
    const old = input.id ? db.get('SELECT * FROM products WHERE id = ?', input.id) ?? fail('Article introuvable.', 'not_found', 404) : null;
    if (input.fromInvoice && !old) {
      // The other counter may have created the same article since this document was opened.
      const name = normalize(input.name), unit = normalize(input.baseUnit);
      const same = db.all<{ name: string; base_unit: string; sku: string }>('SELECT name, base_unit, sku FROM products WHERE active = 1')
        .find(p => normalize(p.name) === name && normalize(p.base_unit) === unit);
      if (same) fail(`Cet article existe déjà (${same.sku}). Rechargez les articles ou précisez la variante.`, 'duplicate', 409);
    }
    const mayPrice = can(ctx, 'prices.write');
    // Without the price permission, prices keep their stored value (0 = "à définir" for a new article).
    const price = mayPrice ? input.price : old?.price ?? 0;
    const proPrice = mayPrice ? input.proPrice : old?.pro_price ?? null;
    const sku = input.sku?.trim() || old?.sku || nextSku(ctx);
    if (db.get('SELECT 1 FROM products WHERE sku = ? AND id <> ?', sku, input.id ?? 0)) fail(`La référence ${sku} existe déjà.`, 'duplicate', 409);
    let id = input.id as number;
    // Codes that were already there are not checked again, so an old conflict does not block a price change. The counter refuses to scan them.
    const before = new Set(old ? [old.sku, ...db.all('SELECT code FROM barcodes WHERE product_id = ?', old.id).map(b => b.code)] : []);
    const free = (code: string, what: string) => {
      const other = before.has(code) ? undefined : codeOwner(ctx, code, id ?? 0);
      if (other) fail(`${what} ${code} appartient déjà à « ${other.name} »${other.active ? '' : ', un article inactif'}.`, 'duplicate', 409);
    };
    free(sku, 'Le code');
    if (input.defaultLocationId && input.defaultLocationId !== old?.default_location_id) place(ctx, input.defaultLocationId);
    if (old && old.base_unit !== input.baseUnit && db.get('SELECT 1 FROM stock_movements WHERE product_id = ?', old.id))
      fail("L'unité de base ne change plus une fois que l'article a des mouvements. Créez un nouvel article.");
    const search = normalize([sku, input.name, input.brand, input.category, input.specs, input.synonyms].join(' '));
    const values = [sku, input.name.trim(), categoryId(ctx, input.category), input.brand.trim(), input.specs.trim(), input.synonyms.trim(), search,
      input.baseUnit, price, proPrice, input.vatRate, input.minStock, input.maxStock, input.defaultLocationId, input.active ? 1 : 0];
    if (old) db.run(`UPDATE products SET sku=?, name=?, category_id=?, brand=?, specs=?, synonyms=?, search=?, base_unit=?, price=?, pro_price=?, vat_rate=?,
      min_stock=?, max_stock=?, default_location_id=?, active=? WHERE id=?`, ...values, id);
    else id = db.insert(`INSERT INTO products (sku, name, category_id, brand, specs, synonyms, search, base_unit, price, pro_price, vat_rate, min_stock, max_stock,
      default_location_id, active, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ...values, now());
    logPrice(ctx, id, 'price', old?.price ?? null, price);
    logPrice(ctx, id, 'pro_price', old?.pro_price ?? null, proPrice);

    // VAT and the content of a box change what is charged and counted without touching a price, so the journal keeps both values.
    const flags: string[] = [];
    let sensitive = false;
    const changed = (what: string, before: string, after: string) => { flags.push(`${what} : ${before} → ${after}.`); sensitive = true; };
    if (old && old.vat_rate !== input.vatRate) changed('TVA', `${old.vat_rate} %`, `${input.vatRate} %`);
    if (old && old.base_unit !== input.baseUnit) changed('Unité de base', old.base_unit, input.baseUnit);

    const existing = db.all('SELECT * FROM product_units WHERE product_id = ?', id);
    const keep = new Set<number>();
    for (const u of input.units) {
      if (u.name.trim().toLowerCase() === input.baseUnit.toLowerCase()) fail(`L'unité « ${u.name} » est déjà l'unité de base.`);
      const prev = existing.find(e => e.id === u.id) ?? existing.find(e => e.name === u.name.trim());
      const up = mayPrice ? u.price : prev?.price ?? null;
      const upp = mayPrice ? u.proPrice : prev?.pro_price ?? null;
      let uid: number;
      if (prev) {
        uid = prev.id;
        if (prev.factor !== u.factor) changed(`Contenu de « ${u.name.trim()} »`, formatQty(prev.factor), `${formatQty(u.factor)} ${input.baseUnit}`);
        db.run('UPDATE product_units SET name=?, factor=?, price=?, pro_price=?, active=1 WHERE id=?', u.name.trim(), u.factor, up, upp, uid);
        logPrice(ctx, id, `price:${u.name}`, prev.price, up);
      } else uid = db.insert('INSERT INTO product_units (product_id, name, factor, price, pro_price) VALUES (?,?,?,?,?)', id, u.name.trim(), u.factor, up, upp);
      if (old && !prev?.active) flags.push(`Unité ajoutée : « ${u.name.trim()} », ${formatQty(u.factor)} ${input.baseUnit}.`);
      keep.add(uid);
    }
    for (const e of existing) if (!keep.has(e.id)) {
      db.run('UPDATE product_units SET active = 0 WHERE id = ?', e.id);
      if (e.active) flags.push(`Unité retirée : « ${e.name} », ${formatQty(e.factor)} ${input.baseUnit}.`);
    }

    db.run('DELETE FROM barcodes WHERE product_id = ?', id);
    // The reference always means one base unit.
    const units = new Map<string, number | null>([[codeKey(sku), null]]), codes = new Set<string>();
    for (const b of input.barcodes) {
      const code = b.code.trim(), key = codeKey(code);
      if (!code) continue;
      free(code, 'Le code-barres');
      const unitId: number | null = (b.unitName ? db.get('SELECT id FROM product_units WHERE product_id = ? AND name = ? AND active = 1', id, b.unitName)?.id ?? -1 : b.unitId) ?? null;
      // Without this, the code of a removed box would sell one piece.
      if (unitId && !keep.has(unitId)) fail(`Le code-barres ${code} désigne une unité qui n'existe plus. Choisissez son unité ou retirez-le.`);
      if (units.has(key) && units.get(key) !== unitId) fail(`Le code ${code} désigne déjà une autre unité de cet article.`, 'duplicate', 409);
      units.set(key, unitId);
      if (codes.has(key)) continue;
      codes.add(key);
      db.run('INSERT INTO barcodes VALUES (?,?,?)', code, id, unitId);
    }
    // Saved at once, because the counter may be waiting. The administrator sees it on the home page.
    audit(ctx, old ? 'update' : 'create', 'product', id, { sku, name: input.name, ...(flags.length ? { flags } : {}) }, sensitive && !can(ctx, 'admin'));
    return { id, sku };
  });
}

function nextSku(ctx: Ctx) {
  for (;;) {
    const { value } = ctx.db.get(`INSERT INTO counters VALUES ('sku', 1) ON CONFLICT (key) DO UPDATE SET value = value + 1 RETURNING value`)!;
    const sku = `A${String(value).padStart(5, '0')}`;
    if (!codeOwner(ctx, sku, 0)) return sku;
  }
}
function logPrice(ctx: Ctx, productId: number, field: string, before: number | null, after: number | null) {
  if (before !== after) ctx.db.run('INSERT INTO price_history (product_id, field, old_value, new_value, user_id, at) VALUES (?,?,?,?,?,?)', productId, field, before, after, ctx.user.id, now());
}

export function productHistory(ctx: Ctx, id: number) {
  const costs = can(ctx, 'costs.view');
  return {
    movements: ctx.db.all(`SELECT m.id, m.at, m.qty, m.type, m.ref, m.note, l.code AS location, u.name AS user FROM stock_movements m JOIN locations l ON l.id = m.location_id
      LEFT JOIN users u ON u.id = m.user_id WHERE m.product_id = ? ORDER BY m.id DESC LIMIT 200`, id),
    prices: ctx.db.all(`SELECT h.*, u.name AS user FROM price_history h LEFT JOIN users u ON u.id = h.user_id WHERE product_id = ? ORDER BY h.id DESC LIMIT 50`, id),
    purchases: costs ? ctx.db.all(`SELECT r.at, r.number, s.name AS supplier, l.unit_name, l.qty, l.unit_cost FROM receipt_lines l JOIN receipts r ON r.id = l.receipt_id
      JOIN suppliers s ON s.id = r.supplier_id WHERE l.product_id = ? ORDER BY r.id DESC LIMIT 50`, id) : [],
  };
}

/** Accepts ; , or tab separated text with quoted fields. */
export function parseCsv(text: string): string[][] {
  const first = text.split('\n', 1)[0]!;
  const sep = [';', '\t', ','].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a));
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim()));
}

const COLUMNS: Record<string, string[]> = {
  sku: ['reference', 'ref', 'sku', 'code'], name: ['designation', 'nom', 'article', 'libelle'], category: ['categorie', 'famille'], brand: ['marque'],
  specs: ['caracteristiques', 'specifications'], synonyms: ['synonymes', 'autres noms'], unit: ['unite'], price: ['prix', 'prix de vente', 'prix ttc'],
  proPrice: ['prix pro', 'prix professionnel', 'prix gros'], cost: ['cout', "prix d'achat", 'prix achat', 'cout ht'], vat: ['tva', 'tva %', 'tva (%)', 'taux tva', 'taux de tva'], barcode: ['code-barres', 'code barres', 'ean'],
  min: ['stock min', 'minimum'], max: ['stock max', 'maximum'], qty: ['stock', 'quantite'], location: ['emplacement'],
};

/** Two rows that a person would take for the same article. */
const sameAs = (p: { name: string; brand: string; specs: string }) => [p.name, p.brand, p.specs].map(normalize).join('|');

/** Creates or updates articles by reference. `dryRun` reports problems without saving anything. `warnings` say what the file holds that is not used. */
export function importProducts(ctx: Ctx, csv: string, dryRun: boolean) {
  need(ctx, 'admin');
  const { db } = ctx;
  const [head, ...rows] = parseCsv(csv);
  if (!head) fail('Le fichier est vide.');
  const cols = head!.map(h => Object.keys(COLUMNS).find(k => COLUMNS[k]!.includes(normalize(h))));
  if (!cols.includes('name')) fail('La colonne « Désignation » est obligatoire.');
  const twice = cols.findIndex((k, i) => k && cols.indexOf(k) < i);
  if (twice > 0) fail(`Les colonnes « ${head![cols.indexOf(cols[twice])]} » et « ${head![twice]} » donnent la même information. Gardez-en une.`);
  const errors: { row: number; message: string }[] = [], warnings: string[] = [];
  const unused = head!.filter((h, i) => !cols[i] && h.trim());
  if (unused.length) warnings.push(`Colonnes non reconnues, ignorées : ${unused.join(', ')}.`);
  let created = 0, updated = 0, defaultVat = 0, keptCost = 0;
  const run = () => {
    const known = new Map(db.all<{ sku: string; name: string; brand: string; specs: string }>('SELECT sku, name, brand, specs FROM products').map(p => [sameAs(p), p.sku]));
    const refs = new Set<string>();
    rows.forEach((cells, i) => {
      const r: Row = {};
      cols.forEach((k, c) => { if (k) r[k] = (cells[c] ?? '').trim(); });
      try {
        const num = (key: string, label: string) => {
          if (!r[key]) return null;
          const v = parseMilli(r[key]);
          if (v == null || v < 0) fail(`${label} « ${r[key]} » n'est pas un nombre valide.`);
          return v;
        };
        if (!r.name) fail('Désignation manquante.');
        const old = r.sku ? db.get('SELECT p.*, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE sku = ?', r.sku) : null;
        if (r.sku && refs.has(r.sku.toLowerCase())) fail(`La référence « ${r.sku} » est deux fois dans le fichier.`);
        if (r.sku) refs.add(r.sku.toLowerCase());
        // Without a reference, importing the same file again would create every article, and its stock, a second time.
        const twin = r.sku ? undefined : known.get(sameAs({ name: r.name, brand: r.brand ?? '', specs: r.specs ?? '' }));
        if (twin) fail(`« ${r.name} » existe déjà sous la référence ${twin}. Indiquez cette référence pour le mettre à jour, ou précisez la désignation.`);
        const units = old ? db.all('SELECT * FROM product_units WHERE product_id = ? AND active = 1', old.id) : [];
        const codes = old ? db.all('SELECT code, unit_id FROM barcodes WHERE product_id = ?', old.id) : [];
        const location = r.location ? db.get('SELECT id FROM locations WHERE code = ? AND active = 1', r.location) ?? fail(`Emplacement « ${r.location} » inconnu.`) : null;
        const cost = num('cost', "Prix d'achat");
        const qty = num('qty', 'Stock');
        const vat = r.vat ? parseMilli(r.vat.replace(/\s*%$/, '')) : null;
        if (r.vat && (vat == null || vat % 1000 || vat < 0 || vat > 100_000)) fail(`TVA « ${r.vat} » : indiquez un taux entier, par exemple 19.`);
        if (old && qty) fail("L'article existe déjà : corrigez son stock par un inventaire, pas par l'import.");
        db.tx(() => {
          const { id } = saveProduct(ctx, {
            id: old?.id, sku: r.sku, name: r.name, category: r.category || old?.category || '', brand: r.brand || old?.brand || '', specs: r.specs || old?.specs || '',
            synonyms: r.synonyms || old?.synonyms || '', baseUnit: r.unit || old?.base_unit || 'pièce', price: num('price', 'Prix') ?? old?.price ?? 0,
            proPrice: num('proPrice', 'Prix pro') ?? old?.pro_price ?? null, vatRate: vat != null ? vat / 1000 : old?.vat_rate ?? settings(db).vatRate, minStock: num('min', 'Stock min') ?? old?.min_stock ?? 0,
            maxStock: num('max', 'Stock max') ?? old?.max_stock ?? 0, defaultLocationId: location?.id ?? old?.default_location_id ?? null, active: true,
            units: units.map(u => ({ id: u.id, name: u.name, factor: u.factor, price: u.price, proPrice: u.pro_price })),
            // A code that is already known keeps its unit: the file does not say whether it is on the box or on the piece.
            barcodes: [...codes.map(c => ({ code: c.code, unitId: c.unit_id })), ...(r.barcode && !codes.some(c => codeKey(c.code) === codeKey(r.barcode)) ? [{ code: r.barcode as string }] : [])],
          });
          known.set(sameAs({ name: r.name, brand: r.brand || old?.brand || '', specs: r.specs || old?.specs || '' }), r.sku || db.get('SELECT sku FROM products WHERE id = ?', id)!.sku);
          if (cost && !old?.avg_cost) db.run('UPDATE products SET avg_cost = ? WHERE id = ?', cost * 1000, id);
          if (qty) move(ctx, { productId: id, locationId: location?.id ?? 1, qty, type: 'opening', ref: 'import' });
        });
        if (!old && vat == null) defaultVat++;
        if (cost && old?.avg_cost && Math.round(old.avg_cost / 1000) !== cost) keptCost++;
        if (old) updated++; else created++;
      } catch (e) {
        errors.push({ row: i + 2, message: (e as Error).message });
      }
    });
    if (dryRun || errors.length) throw ROLLBACK;
  };
  const ROLLBACK = new Error('rollback');
  try { db.tx(run); } catch (e) { if (e !== ROLLBACK) throw e; }
  if (defaultVat) warnings.push(`TVA absente pour ${defaultVat} nouvel(s) article(s) : ${settings(db).vatRate} % appliqués.`);
  if (keptCost) warnings.push(`Prix d'achat ignoré pour ${keptCost} article(s) qui ont déjà un coût. Corrigez-le sur la fiche de l'article.`);
  if (!dryRun && !errors.length) audit(ctx, 'import', 'product', null, { created, updated });
  return { created, updated, errors, warnings, saved: !dryRun && !errors.length };
}
