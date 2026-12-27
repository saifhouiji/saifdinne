import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../server/app.ts';
import { Db } from '../server/db.ts';

async function start() {
  const db = new Db(':memory:');
  const app = buildApp(db, { dist: '/nonexistent' });
  const call = async (method: 'GET' | 'POST', url: string, body?: object, cookie = '') => {
    const r = await app.inject({ method, url: `/api${url}`, payload: body, headers: cookie ? { cookie } : {} });
    return { status: r.statusCode, body: r.headers['content-type']?.toString().includes('json') ? r.json() : r.body, cookie: String(r.headers['set-cookie'] ?? '').split(';')[0]! };
  };
  const setup = await call('POST', '/setup', { name: 'Patron', username: 'patron', password: 'motdepasse', shopName: 'Test' });
  return { call, admin: setup.cookie, db };
}

test('first setup works once, and everything else needs a login', async () => {
  const { call, admin } = await start();
  assert.equal((await call('POST', '/setup', { name: 'X', username: 'xxxx', password: 'motdepasse', shopName: 'Y' })).status, 409);
  for (const url of ['/products', '/customers', '/home', '/admin', '/backup', '/export/products.csv', '/sales']) assert.equal((await call('GET', url)).status, 401, url);
  assert.equal((await call('GET', '/products', undefined, admin)).status, 200);
});

test('an employee cannot reach costs, finance or administration', async () => {
  const { call, admin } = await start();
  await call('POST', '/users', { name: 'Employé', username: 'employe', password: 'motdepasse', roleId: 2, active: true }, admin);
  const employee = (await call('POST', '/login', { username: 'employe', password: 'motdepasse' })).cookie;
  await call('POST', '/products', { name: 'Vis', baseUnit: 'pièce', price: 100, vatRate: 19, minStock: 0, maxStock: 0, units: [], barcodes: [] }, admin);
  const [product] = (await call('GET', '/products', undefined, employee)).body;
  assert.equal(product.name, 'Vis');
  assert.ok(!('avgCost' in product));
  for (const url of ['/admin', '/audit', '/backup', '/export/products.csv', '/payments/pending', '/reports?from=2026-01-01&to=2026-01-02', '/spending?from=2026-01-01&to=2026-01-02']) assert.equal((await call('GET', url, undefined, employee)).status, 403, url);
  assert.equal((await call('POST', '/settings', { shopName: 'x', stampDuty: 0, maxDiscount: 100, adjustmentLimit: 0, vatRate: 0 }, employee)).status, 403);
  assert.equal((await call('POST', '/corrections', { id: 'correction-1', kind: 'cost', target: 1, amount: 1, reason: 'essai' }, employee)).status, 403);
  assert.ok(!('receivables' in (await call('GET', '/home', undefined, employee)).body));
});

test('only an administrator changes the invoice template, and a colour too pale to print is refused', async () => {
  const { call, admin } = await start();
  await call('POST', '/users', { name: 'Employé', username: 'employe', password: 'motdepasse', roleId: 2, active: true }, admin);
  const employee = (await call('POST', '/login', { username: 'employe', password: 'motdepasse' })).cookie;
  const template = { logo: 'center', color: '#0a5c7a', details: 'RC exemple', prices: 'ht', sku: false, invoiceNote: '', quoteNote: 'Merci' };
  assert.equal((await call('POST', '/settings/invoice', template, employee)).status, 403);
  assert.equal((await call('POST', '/settings/invoice', { ...template, color: '#ffff00' }, admin)).status, 400);
  assert.deepEqual((await call('POST', '/settings/invoice', template, admin)).body.invoiceTemplate, template);
  // The other settings are saved on their own page and leave the template alone.
  assert.deepEqual((await call('POST', '/settings', { shopName: 'x', stampDuty: 0, maxDiscount: 0, adjustmentLimit: 0, vatRate: 19 }, admin)).body.invoiceTemplate, template);
});

test('a deactivated account is signed out at once, and one administrator must remain', async () => {
  const { call, admin } = await start();
  const u = { name: 'Employé', username: 'employe', password: 'motdepasse', roleId: 2, active: true };
  const { body } = await call('POST', '/users', u, admin);
  const employee = (await call('POST', '/login', u)).cookie;
  await call('POST', '/users', { ...u, password: undefined, id: body.id, active: false }, admin);
  assert.equal((await call('GET', '/products', undefined, employee)).status, 401);
  assert.equal((await call('POST', '/users', { id: 1, name: 'Patron', username: 'patron', roleId: 2, active: true }, admin)).status, 400);
  assert.equal((await call('GET', '/admin', undefined, admin)).status, 200);
});

test('five wrong passwords lock the account for a while', async () => {
  const { call } = await start();
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/login', { username: 'patron', password: 'faux' })).status, 401);
  assert.equal((await call('POST', '/login', { username: 'patron', password: 'motdepasse' })).status, 429);
});

test('invalid input is refused in French', async () => {
  const { call, admin } = await start();
  const r = await call('POST', '/products', { name: '', baseUnit: 'pièce', price: -1 }, admin);
  assert.equal(r.status, 400);
  assert.equal(r.body.message, 'Le nom est obligatoire.');
});

test('creating a box from an invoice returns its unit, and a second counter must reuse the product', async () => {
  const { call, admin } = await start();
  const part = { fromInvoice: true, name: 'Écrou 8 mm', baseUnit: 'pièce', price: 250, vatRate: 19, minStock: 0, maxStock: 0,
    units: [{ name: 'boîte', factor: 50000 }], barcodes: [{ code: 'PACK-008', unitName: 'boîte' }] };
  const created = await call('POST', '/products', part, admin);
  assert.equal(created.status, 200);
  const retry = await call('POST', '/products', { ...part, name: 'ECROU  8 mm', barcodes: [] }, admin);
  assert.equal(retry.status, 409);
  const all = (await call('GET', '/products', undefined, admin)).body;
  assert.equal(all.length, 1);
  assert.equal(created.body.units[0].id, all[0].barcodes[0].unitId);
  assert.equal(all[0].qty, 0);
});

test('a document crop requires a session and a bounded vertical region', async () => {
  const { call, admin } = await start();
  const area = { version: 1, pageId: 1, vision: false, top: 0.1, bottom: 0.2 };
  assert.equal((await call('POST', '/documents/1/strip', area)).status, 401);
  for (const bottom of [-1, 0.05, 0.1, 0.8, 2]) {
    assert.equal((await call('POST', '/documents/1/strip', { ...area, bottom }, admin)).status, 400);
  }
});
