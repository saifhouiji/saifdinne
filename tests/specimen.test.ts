import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { SPECIMEN_MARK } from '../shared/specimen.ts';
import { clock } from '../server/db.ts';
import { report } from '../server/reports.ts';
import { createReturn, createSale, listSales, saleDetail } from '../server/sales.ts';
import { createSpecimens, dayTargets, deleteSpecimens, demo, listSpecimens, planMonth, type SpecimenInput } from '../server/specimen.ts';
import { DT, uid, world } from './helpers.ts';
import { folder, freePort, start } from './server.ts';

const code = (c: string) => (e: any) => e.code === c;
const NOVEMBER: SpecimenInput = { month: '2026-11', total: 30_000 * DT, dailyVariation: 20, totalVariation: 10, productIds: null };
const real = clock.now;
afterEach(() => { demo.file = ''; clock.now = real; });

/** The tests use a database in memory, which stands for the one of the demonstration. */
function shop() {
  const w = world();
  demo.file = w.db.raw.name;
  clock.now = () => Date.parse('2026-12-15T10:00:00Z');
  const items = [60, 900, 4_500, 18_500, 98_000].map(price => { const p = w.product({ price }); w.stockUp(p, 500 * DT, Math.round(price / 2)); return p; });
  return { ...w, items };
}
/** Everything the shop shows. The journal keeps the trace of the test month, and the counter of changes only tells the devices to load again. */
const everything = (w: ReturnType<typeof world>) => Object.fromEntries(w.db.all(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('audit_log', 'product_changes', 'identities') ORDER BY name`).map(({ name }) => [name, w.db.all(`SELECT * FROM ${name}`)]));

test('one invoice for each day, each within the daily limit and all together within the total', () => {
  for (const [dailyVariation, totalVariation] of [[20, 10], [5, 10], [50, 2], [1, 1], [90, 90]] as const) {
    const w = shop();
    const r = createSpecimens(w.admin, { ...NOVEMBER, dailyVariation, totalVariation });
    const sales = listSales(w.admin, '2026-11-01', '2026-11-30', 'SPECIMEN');
    assert.equal(sales.length, 30);
    assert.deepEqual(sales.map(s => s.number).sort(), Array.from({ length: 30 }, (_, i) => `SPECIMEN-2026-11-${String(i + 1).padStart(2, '0')}`));
    for (const s of sales) {
      assert.ok(Math.abs(s.total - 1000 * DT) <= dailyVariation * 10 * DT, `${s.number}: ${s.total}`);
      const d = saleDetail(w.admin, s.id);
      assert.equal(d.lines.reduce((a, l) => a + l.total, 0), s.total);
      assert.deepEqual([d.shop.shopName, d.shop.taxId, d.shop.receiptFooter, s.credit], ['Quincaillerie Exemple', '', SPECIMEN_MARK, 0]);
    }
    const total = sales.reduce((a, s) => a + s.total, 0);
    assert.equal(r.total, total);
    assert.ok(Math.abs(total - NOVEMBER.total) <= totalVariation * 300 * DT, String(total));
    assert.equal(report(w.admin, '2026-11-01', '2026-11-30').days.length, 30);
    assert.ok(w.consistent());
  }
});

test('the targets stay inside both limits, whatever they are', () => {
  for (let i = 0; i < 2000; i++) {
    const daily = 1 + (i % 90), monthly = 1 + ((i * 7) % 90), list = dayTargets(28 + (i % 4), 1e7, daily, monthly), average = 1e7 / list.length;
    assert.ok(list.every(v => Math.abs(v - average) <= average * daily / 100 + 1e-3));
    assert.ok(Math.abs(list.reduce((a, v) => a + v, 0) - 1e7) <= 1e5 * monthly + 1e-3);
  }
});

test('deleting the month puts every table back as it was', () => {
  const w = shop();
  createSale(w.admin, w.sale(w.items[2]!, 3 * DT, 4_500));
  const empty = w.product({ price: 2_000 }); // sold below zero, on a shelf that never had it
  const before = everything(w);
  createSpecimens(w.admin, NOVEMBER);
  createSpecimens(w.admin, { ...NOVEMBER, month: '2026-10', productIds: [empty] });
  assert.ok(w.qty(empty) < 0);
  assert.throws(() => createSpecimens(w.admin, NOVEMBER), code('done'));
  assert.deepEqual(listSpecimens(w.admin).map(m => [m.month, m.n]), [['2026-11', 30], ['2026-10', 31]]);
  deleteSpecimens(w.admin, '2026-10');
  assert.equal(listSpecimens(w.admin).length, 1);
  deleteSpecimens(w.admin, '2026-11');
  assert.deepEqual(everything(w), before);
  assert.throws(() => w.db.run('DELETE FROM stock_movements'), /append-only/);
  assert.throws(() => deleteSpecimens(w.admin, '2026-11'), code('not_found'));
});

test('only the chosen articles are used, and prices that cannot reach the amount are refused with nothing written', () => {
  const w = shop(), chosen = [w.items[1]!, w.items[3]!];
  createSpecimens(w.admin, { ...NOVEMBER, productIds: chosen });
  assert.deepEqual(w.db.all('SELECT DISTINCT product_id AS id FROM sale_lines ORDER BY id').map(l => l.id), chosen);
  deleteSpecimens(w.admin, '2026-11');
  const before = everything(w);
  assert.throws(() => createSpecimens(w.admin, { ...NOVEMBER, total: 900 * DT, productIds: [w.items[4]!] }), code('no_match'));
  assert.throws(() => createSpecimens(w.admin, { ...NOVEMBER, month: '2027-01' }), /mois passé/);
  assert.deepEqual(everything(w), before);
  assert.equal(planMonth([{ id: 1, price: 98_000 }], 30, { ...NOVEMBER, total: 900 * DT }), null);
});

test('a test invoice cannot be returned, and only an administrator makes or deletes them', () => {
  const w = shop();
  assert.throws(() => createSpecimens(w.employee, NOVEMBER), code('forbidden'));
  createSpecimens(w.admin, NOVEMBER);
  assert.throws(() => deleteSpecimens(w.employee, '2026-11'), code('forbidden'));
  const { id } = listSales(w.admin, '2026-11-01', '2026-11-01', '')[0]!, line = saleDetail(w.admin, id).lines[0]!;
  assert.throws(() => createReturn(w.admin, { id: uid(), saleId: id, refund: 'cash', lines: [{ saleLineId: line.id, qty: 1000, restock: true }] }), code('specimen'));
});

test('outside the demonstration the server refuses, also for an administrator', async t => {
  const w = shop();
  for (const file of ['', '/data/demo.db']) {
    demo.file = file;
    for (const act of [() => createSpecimens(w.admin, NOVEMBER), () => listSpecimens(w.admin), () => deleteSpecimens(w.admin, '2026-11')]) assert.throws(act, code('demo_only'));
  }
  // The installed program itself, with an administrator signed in.
  const server = await start(t, folder(t), await freePort());
  await server.post('/setup', { name: 'Patron', username: 'patron', password: 'motdepasse', shopName: 'Magasin' });
  assert.equal((await server.get('/me')).demo, false);
  await assert.rejects(server.post('/specimens', { month: '2026-11', total: 30_000_000 }), /demo_only/);
  await assert.rejects(server.post('/specimens/2026-11/delete', {}), /demo_only/);
  assert.deepEqual(await server.get('/sales?from=2026-11-01&to=2026-11-30'), []);
});
