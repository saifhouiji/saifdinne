import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Documents } from '../server/documents.ts';
import type { Ctx, Row } from '../server/db.ts';
import { decideReceipt, listOrders, listSuppliers, saveOrder, setOrderStatus } from '../server/purchases.ts';
import { findBoxes, spell } from '../server/ocr-shapes.ts';
import { readPage, type Reading, type Word } from '../server/reading.ts';
import { listDrafts } from '../server/sales.ts';
import { actionsFor, checkTotals, emptyDraft, emptyLine, lineProblem, resembling, type Draft } from '../shared/documents.ts';
import { DT, uid, world } from './helpers.ts';
import { folder } from './server.ts';

/* Every name, number and price here is invented. */

/** The smallest header a JPEG needs, plus something that makes each photo different. */
const photo = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 100, 0, 80, 1, 1, 0x11, 0, 0xff, 0xd9, n]);
const orders = (ctx: Ctx) => listOrders(ctx) as Row[];
const box = { x0: 0, y0: 0.1, x1: 1, y1: 0.2 };
const read = (over: Partial<Reading> = {}): Reading => ({
  kind: 'delivery', number: 'BL7001', date: '2026-03-14', ttc: false, text: 'FOURNISSEUR\nBL7001', totals: { ht: 73_150, vat: 13_899, stamp: null, ttc: 87_049 },
  lines: [{ ref: 'ZX01', label: 'EVIER MODELE A', qty: 5_000, price: 12_500, amount: 62_500, vat: 19, box }, { ref: 'ZX02', label: 'SIPHON 40 MM', qty: 3_000, price: 3_550, amount: 10_650, vat: 19, box }], ...over,
});
function desk(t: TestContext) {
  const w = world(), dir = folder(t), queue: (Reading | Error)[] = [];
  const docs = new Documents(w.db, dir, async () => { const r = queue.shift()!; if (r instanceof Error) throw r; return r; });
  let n = 0;
  /** Photographs a paper and waits until it is read. */
  const shoot = async (r: Reading | Error, documentId: number | null = null) => {
    queue.push(r);
    const { id } = docs.addPage(w.admin, { id: uid(), documentId, photo: photo(++n) });
    await new Promise(done => setImmediate(done));
    return id;
  };
  const edit = (id: number, change: (d: Draft) => void, ctx = w.admin) => { const x = docs.detail(ctx, id); change(x.draft); return docs.save(ctx, id, x.version, x.draft); };
  const confirm = (id: number, action: Parameters<Documents['confirm']>[2]['action'], ctx = w.admin, op = uid()) => docs.confirm(ctx, id, { id: op, version: docs.detail(ctx, id).version, action });
  const debt = () => listSuppliers(w.admin)[0]!.balance;
  return { ...w, dir, docs, shoot, edit, confirm, debt };
}

test('a delivery note becomes one receipt, with what was counted and the VAT of the paper', async t => {
  const { docs, shoot, edit, confirm, product, qty, admin, debt, supplierId } = desk(t);
  const a = product({ units: [{ name: 'boîte', factor: 10_000, price: null, proPrice: null }] }), b = product({ vatRate: 7 });
  const unit = admin.db.get('SELECT id FROM product_units')!.id;
  const id = await shoot(read());
  const { draft } = docs.detail(admin, id);
  assert.deepEqual([draft.kind, draft.number, draft.date, draft.supplierId, draft.lines.length], ['delivery', 'BL7001', '2026-03-14', supplierId, 2], 'the supplier is recognised by its name');
  assert.ok(checkTotals(draft).ok);
  assert.ok(draft.lines.every(l => l.delivered == null && l.productId == null), 'nothing is assumed about what arrived');
  assert.throws(() => confirm(id, 'receive'), /choisissez l'article/);
  edit(id, d => { Object.assign(d.lines[0]!, { productId: a, unitId: unit, delivered: 4_000, locationId: 1 }); Object.assign(d.lines[1]!, { productId: b, delivered: 3_000, locationId: 2 }); });
  assert.equal(qty(a), 0);
  const op = uid(), version = docs.detail(admin, id).version;
  const first = docs.confirm(admin, id, { id: op, version, action: 'receive' });
  assert.deepEqual(docs.confirm(admin, id, { id: op, version, action: 'receive' }), first, 'a second tap changes nothing');
  assert.throws(() => docs.confirm(admin, id, { id: uid(), version, action: 'receive' }), /déjà été traité/);
  assert.deepEqual([qty(a), qty(b)], [40_000, 3_000]);
  // 4 × 12,500 and 3 × 3,550, both with the 19 % printed on the paper, although the second article is at 7 %.
  assert.equal(debt(), Math.round(50_000 * 1.19) + Math.round(10_650 * 1.19));
  assert.match(admin.db.get(`SELECT detail FROM audit_log WHERE action = 'confirm'`)!.detail, /livré 4 sur 5/);
});

test('the next paper of the supplier finds its articles by itself, unless reference and name disagree', async t => {
  const { docs, shoot, edit, confirm, product, admin } = desk(t);
  const a = product({ defaultLocationId: 2 }), b = product();
  const id = await shoot(read());
  edit(id, d => d.lines.forEach((l, i) => Object.assign(l, { productId: [a, b][i], delivered: l.qty, locationId: 1 })));
  confirm(id, 'receive');
  const next = docs.detail(admin, await shoot(read({ number: 'BL7002' })));
  assert.deepEqual(next.draft.lines.map(l => [l.productId, l.locationId, l.delivered]), [[a, 2, null], [b, 1, null]]);
  assert.equal(next.lastCosts[a], 12_500);
  const swapped = read({ number: 'BL7003' });
  swapped.lines[0]!.ref = 'ZX02';
  assert.equal(docs.detail(admin, await shoot(swapped)).draft.lines[0]!.productId, null);
  // The codes of one supplier mean nothing on the paper of another.
  const other = await shoot(read({ number: 'X1', text: 'INCONNU' }));
  assert.ok(docs.detail(admin, other).draft.lines.every(l => l.productId == null));
});

test('a quote never brings goods in: from a supplier it prepares an order, from the shop a customer quote', async t => {
  const { docs, shoot, edit, confirm, product, qty, admin, debt } = desk(t);
  const a = product(), b = product();
  const id = await shoot(read({ kind: 'quote', number: '77' }));
  edit(id, d => d.lines.forEach((l, i) => Object.assign(l, { productId: [a, b][i], delivered: l.qty, locationId: 1 })));
  assert.throws(() => confirm(id, 'receive'), /ne permet pas/);
  confirm(id, 'order');
  assert.deepEqual([orders(admin)[0]!.status, orders(admin)[0]!.total, qty(a), debt()], ['draft', 73_150, 0, 0]);

  admin.db.run(`INSERT OR REPLACE INTO settings VALUES ('phone', '"70 000 333"')`);
  const mine = await shoot(read({ kind: 'quote', number: 'DE12', ttc: true, text: 'MON MAGASIN\nTél: 70 000 333' }));
  assert.equal(docs.detail(admin, mine).draft.own, true);
  assert.throws(() => confirm(mine, 'order'), /ne permet pas/);
  confirm(mine, 'quote');
  const [quote] = listDrafts(admin) as Row[];
  assert.deepEqual([quote!.kind, quote!.total, quote!.cart.map((l: { label: string }) => l.label)], ['quote', 73_150, ['EVIER MODELE A', 'SIPHON 40 MM']]);
  assert.deepEqual([qty(a), debt()], [0, 0]);
});

test('an invoice for goods already received is attached to them and adds nothing', async t => {
  const { docs, shoot, edit, confirm, stockUp, product, qty, admin, debt } = desk(t);
  const a = product(), { id: receiptId } = stockUp(a, 5 * DT, 12_500), before = debt();
  const id = await shoot(read({ kind: 'invoice', number: 'F1' }));
  const seen = edit(id, d => { d.lines[0]!.productId = a; });
  assert.equal(seen.already?.id, receiptId, 'the earlier delivery is pointed out');
  edit(id, d => { d.receiptId = receiptId; });
  assert.deepEqual(actionsFor(docs.detail(admin, id).draft), ['attach']);
  confirm(id, 'attach');
  assert.deepEqual([qty(a), debt()], [5_000, before]);
});

test('a delivery that differs from its order waits, and can be corrected after a refusal', async t => {
  const { docs, shoot, edit, confirm, product, qty, admin, employee, supplierId } = desk(t);
  const a = product(), b = product();
  const order = saveOrder(admin, { id: uid(), supplierId, note: '', lines: [{ productId: a, unitId: null, qty: 5_000, unitCost: 12_500 }] });
  setOrderStatus(admin, order.id, 'approved');
  const id = await shoot(read({ totals: { ht: 73_150, vat: 13_899, stamp: 1_000, ttc: 88_049 } }));
  edit(id, d => { d.orderId = order.id; d.lines.forEach((l, i) => Object.assign(l, { productId: [a, b][i], delivered: l.qty, locationId: 1 })); }, employee);
  const { pendingId } = confirm(id, 'receive', employee);
  assert.ok(pendingId);
  assert.equal(qty(a), 0);
  decideReceipt(admin, pendingId, false);
  docs.reopen(employee, id);
  edit(id, d => { d.lines[1]!.skip = true; }, employee);
  confirm(id, 'receive', employee);
  assert.deepEqual([qty(a), qty(b), orders(admin)[0]!.status], [5_000, 0, 'received']);
  assert.equal(listSuppliers(admin)[0]!.balance, Math.round(62_500 * 1.19) + 1_000, 'the stamp is owed, but is no cost of the goods');
  assert.equal(admin.db.get('SELECT avg_cost FROM products WHERE id = ?', a)!.avg_cost, 12_500_000);
});

test('the same paper, two people, a stopped program and a failed reading lose nothing', async t => {
  const { db, dir, docs, shoot, edit, admin, employee, product, confirm } = desk(t);
  const id = await shoot(read());
  const again = docs.addPage(employee, { id: uid(), documentId: null, photo: photo(1) });
  assert.deepEqual(again, { id, known: true });
  const { version, draft } = docs.detail(admin, id);
  docs.save(admin, id, version, draft);
  assert.throws(() => docs.save(employee, id, version, draft), /Quelqu'un d'autre/);

  // A second page adds its lines and does not touch the first.
  await shoot(read({ number: 'AUTRE', lines: [{ ...read().lines[0]!, ref: 'P2' }], totals: { ht: null, vat: null, stamp: null, ttc: null } }), id);
  const two = docs.detail(admin, id);
  assert.deepEqual([two.draft.number, two.draft.lines.map(l => l.ref), two.draft.totals.ttc], ['BL7001', ['ZX01', 'ZX02', 'P2'], 87_049]);

  const bad = await shoot(new Error('moteur arrêté'));
  assert.equal(docs.detail(admin, bad).pages[0]!.status, 'failed');
  const a = product();
  edit(bad, d => { Object.assign(d, { kind: 'delivery', own: false, supplierId: 1, number: 'MAIN' }); d.lines.push({ ...emptyLine(), qty: 1_000, price: 5_000, amount: 5_000, productId: a, delivered: 1_000, locationId: 1 }); });
  confirm(bad, 'receive');

  const files = readdirSync(dir).length;
  docs.dismiss(admin, id);
  assert.equal(readdirSync(dir).length, files - 2, 'a thrown away draft takes its photos with it');
  db.run(`UPDATE document_pages SET status = 'reading' WHERE document_id = ?`, bad);
  new Documents(db, dir, async () => read());
  assert.equal(docs.detail(admin, bad).pages[0]!.status, 'failed', 'a reading cut short is offered again');
});

test('photos show purchase prices, so a role without them sees no document', async t => {
  const { docs, shoot, employee, admin, dir } = desk(t);
  const id = await shoot(read());
  const porter = { ...employee, user: { ...employee.user, permissions: new Set(['stock.receive']) } };
  const { file } = docs.detail(admin, id).pages[0]!;
  assert.ok(existsSync(join(dir, file)));
  for (const go of [() => docs.list(porter), () => docs.detail(porter, id), () => docs.photo(porter, file), () => docs.photo(admin, '../rackwell.db')]) assert.throws(go);
  assert.equal(docs.photo(employee, file), join(dir, file));
  assert.throws(() => docs.addPage(admin, { id: uid(), documentId: null, photo: Buffer.from('<svg/>') }), /pas lisible/);
});

test('the arithmetic points at a wrong figure and never replaces it', () => {
  const line = { ...emptyLine(), qty: 43_000, price: 90_000, amount: 1_170_000 };
  assert.equal(lineProblem(line)?.qty, 13_000);
  assert.equal(lineProblem({ ...line, qty: null })?.qty, 13_000);
  assert.equal(lineProblem({ ...line, qty: 13_000 }), null);
  // 5 × 120,168 is 600,840: the paper rounds from a price with VAT.
  assert.equal(lineProblem({ ...line, qty: 5_000, price: 120_168, amount: 600_841 }), null);
  const d: Draft = { ...emptyDraft(), lines: [{ ...line, qty: 13_000, vat: 19 }], totals: { ht: 1_270_000, vat: 222_300, stamp: null, ttc: 1_439_300 } };
  assert.equal(checkTotals(d).problems.length, 2);
  const p = (name: string) => ({ name, search: name.toLowerCase(), active: true });
  assert.deepEqual(resembling([p('Vis à bois 4x70'), p('Vis à bois 4x40'), p('Marteau')], 'VIS BOIS 4×40 ZN').map(x => x.name), ['Vis à bois 4x40']);
});

/** Lays words out as on a tilted page: rows go down by 5 % towards the right. */
const tilted = (rows: [number, [string, number][]][]) => ({
  width: 2000, height: 2800, baselines: rows.map(([y]) => ({ x0: 100, y0: y + 25, x1: 1900, y1: y + 115 })),
  words: rows.flatMap(([y, ws]) => ws.map(([text, right]): Word => { const x0 = right - text.length * 16; return { text, confidence: 95, x0, x1: right, y0: y + (right - 100) * 0.05, y1: y + 28 + (right - 100) * 0.05 }; })),
});
test('columns are found by what they multiply to, on a tilted page and without titles', () => {
  const rows: [number, [string, number][]][] = [
    [600, [['AB100', 200], ['TUBE', 420], ['16X18', 520], ['15', 1100], ['58,824', 1300], ['70,000', 1500], ['1050,000', 1800]]],
    [660, [['AB200', 200], ['CARRELAGE', 480], ['88', 1100], ['25,210', 1300], ['30,000', 1500], ['2', 1680], ['640,000', 1800]]],
    // The quantity is hidden: it stays empty.
    [720, [['AB300', 200], ['LAVABO', 440], ['100,840', 1300], ['120,000', 1500], ['1440,000', 1800]]],
    [1500, [['Total', 1300], ['TTC', 1380], ['5', 1680], ['130,000', 1800]]],
  ];
  const r = readPage(tilted(rows));
  assert.deepEqual(r.lines.map(l => [l.ref, l.label, l.qty, l.price, l.amount]), [['AB100', 'TUBE 16X18', 15_000, 70_000, 1_050_000], ['AB200', 'CARRELAGE', 88_000, 30_000, 2_640_000], ['AB300', 'LAVABO', null, 120_000, 1_440_000]]);
  assert.deepEqual([r.ttc, r.totals.ttc, r.kind], [true, 5_130_000, null]);
  assert.deepEqual(readPage({ width: 2000, height: 2800, words: [], baselines: [] }).lines, []);
});
test('on curled paper, whose short lines look level, each article still gets its own figures', () => {
  const page = tilted([
    [600, [['EV10', 200], ['EVIER', 440], ['5,00', 1100], ['180,500', 1400], ['902,500', 1800]]],
    [645, [['EV20', 200], ['SIPHON', 440], ['4,00', 1100], ['17,250', 1400], ['69,000', 1800]]],
    [690, [['EV30', 200], ['COLONNE', 440], ['2,00', 1100], ['105,040', 1400], ['210,080', 1800]]],
  ]);
  const r = readPage({ ...page, baselines: page.baselines.map(b => ({ ...b, y1: b.y0 })) });
  assert.deepEqual(r.lines.map(l => [l.ref, l.label, l.qty, l.price, l.amount]), [['EV10', 'EVIER', 5_000, 180_500, 902_500], ['EV20', 'SIPHON', 4_000, 17_250, 69_000], ['EV30', 'COLONNE', 2_000, 105_040, 210_080]]);
});
test('a comma that was not seen does not make a price a thousand times higher', () => {
  const rows = (price: string, amount: string): Parameters<typeof tilted>[0] => [
    [600, [['EV10', 200], ['EVIER', 440], ['5', 1100], ['180,500', 1400], ['902,500', 1800]]],
    [660, [['EV20', 200], ['SIPHON', 440], ['1', 1100], [price, 1400], [amount, 1800]]],
  ];
  for (const [p, a] of [['17250', '17250'], ['17,250', '17250'], ['17250', '17,250']] as const) assert.deepEqual(readPage(tilted(rows(p, a))).lines.map(l => [l.price, l.amount])[1], [17_250, 17_250]);
});
test('rows are followed on paper that bends one way on the left and the other on the right', () => {
  const at = (x: number, y: number) => y - 45 * (1 - (x / 1000 - 1) ** 2), rows = [600, 640, 680, 720, 760].map((y, i) => [y, `EV${i}0`, `ARTICLE ${'ABCDE'[i]}`, String(i + 2), '10,500', `${((i + 2) * 10.5).toFixed(3).replace('.', ',')}`] as const);
  const page = { width: 2000, height: 2800, words: [] as Word[], baselines: [] as { x0: number; y0: number; x1: number; y1: number }[] };
  for (const [y, ...cells] of rows) cells.forEach((text, i) => {
    const x0 = [100, 350, 1000, 1300, 1700][i]!, x1 = x0 + text.length * 16, m = at((x0 + x1) / 2, y);
    page.words.push({ text, confidence: 95, x0, x1, y0: m - 13, y1: m + 13 });
    page.baselines.push({ x0, x1, y0: at(x0, y), y1: at(x1, y) });
  });
  assert.deepEqual(readPage(page).lines.map(l => [l.ref, l.label, l.qty]), rows.map((r, i) => [r[1], r[2], (i + 2) * 1000]));
});
test('a handwritten list of names and amounts becomes lines to complete, with its date and its total', () => {
  const r = readPage(tilted([
    [300, [['N°', 1200], ['0815', 1300]]],
    [380, [['Date:', 1200], ['4/7/26', 1350]]],
    [430, [['Tel:', 200], ['70.000.111', 400]]],
    [900, [['Joint torique', 200], ['£12.50', 1700]]],
    [960, [['Collier', 200], ['8,250DT', 1700]]],
    [1020, [['3.00', 1700]]],
    [1080, [['Robinet', 200], ['€', 1500], ['41.00', 1700]]],
    [1300, [['Total:', 1300], ['£64.75', 1700]]],
  ]));
  assert.deepEqual(r.lines.map(l => [l.label, l.qty, l.price, l.amount]), [['Joint torique', null, null, 12_500], ['Collier', null, null, 8_250], ['', null, null, 3_000], ['Robinet', null, null, 41_000]]);
  assert.deepEqual([r.number, r.date, r.totals, r.ttc], ['0815', '2026-07-04', { ht: null, vat: null, stamp: null, ttc: 64_750 }, true]);
});
test('amounts below the lines, such as the VAT, do not become articles', () => {
  const r = readPage(tilted([[900, [['Collier', 200], ['8,250', 1700]]], [960, [['Robinet', 200], ['41,000', 1700]]], [1100, [['Total', 1300], ['HT', 1380], ['49,250', 1700]]], [1160, [['TVA', 1300], ['9,358', 1700]]], [1220, [['Total', 1300], ['TTC', 1380], ['58,608', 1700]]]]));
  assert.deepEqual([r.lines.map(l => l.label), r.totals.ht, r.totals.vat, r.totals.ttc, r.ttc], [['Collier', 'Robinet'], 49_250, 9_358, 58_608, false]);
});
test('the columns may stand in another order, with names after the quantity, a discount, or totals above', () => {
  const read = (rows: Parameters<typeof tilted>[0]) => { const r = readPage(tilted(rows)); return { ...r, lines: r.lines.map(l => [l.label, l.qty, l.price, l.amount]) }; };
  // Price before the quantity.
  assert.deepEqual(read([[800, [['Article', 220], ['Prix', 1000], ['Qté', 1300], ['Montant', 1700]]], [860, [['Collier', 220], ['8,250', 1000], ['4', 1300], ['33,000', 1700]]], [920, [['Robinet', 220], ['41,000', 1000], ['12', 1300], ['492,000', 1700]]]]).lines,
    [['Collier', 4_000, 8_250, 33_000], ['Robinet', 12_000, 41_000, 492_000]]);
  // The quantity first, with its unit, then the name.
  assert.deepEqual(read([[800, [['Qté', 180], ['Unité', 330], ['Désignation', 620], ['Prix', 1300], ['Montant', 1700]]], [860, [['4', 180], ['pce', 330], ['Collier', 560], ['8,250', 1300], ['33,000', 1700]]], [920, [['12m', 180], ['pce', 330], ['Robinet', 560], ['41,000', 1300], ['492,000', 1700]]]]).lines,
    [['Collier', 4_000, 8_250, 33_000], ['Robinet', 12_000, 41_000, 492_000]]);
  // A discount for each line: the price kept is the net one.
  assert.deepEqual(read([[800, [['Article', 220], ['Qté', 900], ['Prix', 1150], ['Remise', 1400], ['Montant', 1700]]], [860, [['Collier', 220], ['4', 900], ['10,000', 1150], ['10%', 1400], ['36,000', 1700]]], [920, [['Robinet', 220], ['3', 900], ['40,000', 1150], ['10%', 1400], ['108,000', 1700]]]]).lines,
    [['Collier', 4_000, 9_000, 36_000], ['Robinet', 3_000, 36_000, 108_000]]);
  const above = read([[500, [['Total', 1300], ['HT', 1380], ['525,000', 1700]]], [560, [['TVA', 1300], ['99,750', 1700]]], [620, [['Total', 1300], ['TTC', 1380], ['624,750', 1700]]], [800, [['Article', 220], ['Qté', 900], ['Prix', 1300], ['Montant', 1700]]], [860, [['Collier', 220], ['4', 900], ['8,250', 1300], ['33,000', 1700]]], [920, [['Robinet', 220], ['12', 900], ['41,000', 1300], ['492,000', 1700]]]]);
  assert.deepEqual([above.lines.length, above.totals.ht, above.totals.vat, above.totals.ttc], [2, 525_000, 99_750, 624_750]);
});
test('lists without prices and till receipts give lines too', () => {
  const lines = (rows: Parameters<typeof tilted>[0]) => readPage(tilted(rows)).lines.map(l => [l.label, l.qty, l.price, l.amount]);
  assert.deepEqual(lines([[800, [['Désignation', 300], ['Quantité', 1500]]], [860, [['Collier', 230], ['4', 1500]]], [920, [['Robinet', 230], ['12', 1500]]]]), [['Collier', 4_000, null, null], ['Robinet', 12_000, null, null]]);
  assert.deepEqual(lines([[800, [['7', 150], ['Collier', 300]]], [860, [['2', 150], ['Robinet', 300]]], [920, [['12', 150], ['Siphon', 300]]]]), [['Collier', 7_000, null, null], ['Robinet', 2_000, null, null], ['Siphon', 12_000, null, null]]);
  // Counting the lines is not a quantity.
  assert.deepEqual(lines([[800, [['1', 150], ['Collier', 300]]], [860, [['2', 150], ['Robinet', 300]]], [920, [['3', 150], ['Siphon', 300]]]]), []);
  assert.deepEqual(lines([[800, [['Collier', 300]]], [840, [['4', 300], ['x', 340], ['8,250', 600], ['33,000', 1700]]], [900, [['Robinet', 300]]], [940, [['12', 300], ['x', 340], ['41,000', 600], ['492,000', 1700]]]]), [['Collier', 4_000, 8_250, 33_000], ['Robinet', 12_000, 41_000, 492_000]]);
});
test('a date whose slashes were read as ones is kept only when a single day fits', () => {
  const date = (text: string) => readPage(tilted([[300, [['Date', 1200], [text, 1400]]], [900, [['Collier', 200], ['8,250', 1700]]], [960, [['Robinet', 200], ['41,000', 1700]]]])).date;
  assert.deepEqual([date('51312026'), date('14/0712026'), date('99999999')], ['2026-03-05', '2026-07-14', null]);
});
test('rows that did not become lines are kept as text, ready to be added', () => {
  const r = readPage(tilted([[300, [['Livré', 200], ['joint', 320], ['12,500', 700]]], [900, [['Merci', 200], ['beaucoup', 400]]]]));
  assert.deepEqual([r.lines, r.rest?.map(x => [x.text, x.label, x.amount])], [[], [['Livré joint 12,500', 'Livré joint', 12_500], ['Merci beaucoup', 'Merci beaucoup', null]]]);
});
test('a letter with figures here and there gives no lines', () => {
  assert.deepEqual(readPage(tilted([[300, [['Remise de', 200], ['5,00', 500]]], [900, [['Livraison le', 200], ['12.30', 1400]]]])).lines, []);
});
test('ink becomes slanted boxes, and scores become words with their place', () => {
  const map = new Float32Array(200 * 100);
  for (let x = 20; x < 180; x++) for (let d = -4; d <= 4; d++) map[Math.round(30 + x * 0.1 + d) * 200 + x] = 0.9;
  map[90 * 200 + 5] = 0.9; // a speck
  const [box, ...others] = findBoxes(map, 200, 100, 2, 2);
  assert.equal(others.length, 0);
  assert.ok(Math.abs(box!.x - 200) < 4 && Math.abs(box!.y - 80) < 4 && Math.abs(box!.sin - 0.1) < 0.02 && box!.w > 320 && box!.h > 18, JSON.stringify(box));

  const alphabet = ['', '1', '2', ' '], steps = [1, 1, 0, 1, 3, 2, 0, 0], scores = new Float32Array(steps.length * 4);
  steps.forEach((c, t) => { scores[t * 4 + c] = 1; });
  const { words, confidence } = spell(scores, steps.length, 4, alphabet, 1);
  assert.deepEqual(words.map(w => [w.text, w.from, w.to]), [['11', 0, 0.5], ['2', 0.625, 0.75]]);
  assert.equal(confidence, 100);
});

test('a handwritten page opens immediately, keeps edits and never runs the full reader', async t => {
  const { docs, admin, employee, edit, db } = desk(t);
  const input = { id: uid(), documentId: null, photo: photo(42), manual: true };
  const { id } = docs.addPage(admin, input);
  assert.deepEqual(docs.addPage(admin, { ...input, id: uid() }), { id, known: true });
  const a = docs.detail(admin, id);
  assert.equal(a.draft.kind, 'invoice');
  assert.equal(a.draft.own, false);
  assert.equal(a.pages[0]!.manual, 1);
  assert.equal(a.pages[0]!.status, 'read');
  const b = edit(id, d => { d.number = 'M-42'; d.lines = [{ ...emptyLine(), label: 'Vis', page: a.pages[0]!.id, box }]; });
  docs.addPage(admin, { ...input, documentId: id, id: uid(), photo: photo(43) });
  const current = docs.detail(admin, id);
  assert.deepEqual(current.draft, b.draft);
  assert.equal(current.pages.length, 2);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM stock_movements')!.n, 0);
  const req = { version: current.version, pageId: a.pages[0]!.id, top: 0.1, bottom: 0.15, vision: false };
  await assert.rejects(docs.strip(admin, id, { ...req, version: b.version }), /modifier/);
  const other = docs.addPage(admin, { ...input, id: uid(), photo: photo(44) });
  await assert.rejects(docs.strip(admin, id, { ...req, pageId: docs.detail(admin, other.id).pages[0]!.id }), /introuvable/);
  const limited = { ...employee, user: { ...employee.user, permissions: new Set(['stock.receive']) } };
  await assert.rejects(docs.strip(limited, id, req), /prix/);
});

test('match hardware with the right dimensions, metric units and spelling variants', () => {
  const products = ['Vis 4 x 40 mm', 'Vis 4 x 70 mm', 'Vis 4 × 40 cm', 'Vis 4x40 mm galvanisée'].map(name => ({ name, search: name, active: true }));
  assert.deepEqual(resembling(products, 'VIS 4×40mm').map(p => p.name), ['Vis 4 x 40 mm', 'Vis 4x40 mm galvanisée']);
  const wire = ['Câble 2 mm 100 m', 'Câble 3 mm 100 m', 'Câble 100 mm 3 m'].map(name => ({ name, search: name, active: true }));
  assert.deepEqual(resembling(wire, 'cable 3mm 100m'), [wire[1]]);
});

test('a weak numeric word flags only its own row and leaves the figures untouched', async () => {
  const { markUncertain } = await import('../server/ocr.ts');
  const paper = read();
  paper.lines[1]!.box = { ...box, y0: 0.3, y1: 0.4 };
  const result = markUncertain(paper, { width: 100, height: 100, baselines: [], words: [
    { text: '12,500', x0: 50, x1: 60, y0: 12, y1: 18, confidence: 55 },
    { text: 'Siphon', x0: 20, x1: 40, y0: 30, y1: 40, confidence: 40 },
  ] });
  assert.deepEqual(result.lines.map(l => [!!l.uncertain, l.price]), [[true, 12500], [false, 3550]]);
});
