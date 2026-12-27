import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { buildApp } from '../server/app.ts';
import { hashPassword } from '../server/auth.ts';
import { openRemote } from '../server/remote.ts';
import { createSale } from '../server/sales.ts';
import { DT, world } from './helpers.ts';
import { folder, freePort, start } from './server.ts';

const PASS = 'motdepasse1';
async function shop(t: TestContext) {
  const w = world(), app = buildApp(w.db, { dist: '/nonexistent' });
  w.db.run('UPDATE users SET password_hash = ?', hashPassword(PASS));
  await app.ready();
  const door = await openRemote(app, 0), base = `http://127.0.0.1:${(door.address() as AddressInfo).port}`;
  t.after(async () => { door.close(); door.closeAllConnections(); await app.close(); });
  const outside = async (method: string, path: string, { body, cookie = '', access = true }: { body?: object; cookie?: string; access?: boolean } = {}) => {
    const r = await fetch(base + path, { method, headers: { cookie, ...(access ? { 'cf-access-jwt-assertion': 'x' } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, code: text.startsWith('{') ? JSON.parse(text).code as string : '', cookie: r.headers.get('set-cookie') ?? '' };
  };
  const login = (username: string, password = PASS) => outside('POST', '/api/login', { body: { username, password } });
  const inside = (method: 'GET' | 'POST', url: string, body?: object, cookie = '') => app.inject({ method, url: `/api${url}`, payload: body, headers: { cookie } });
  /** Everything in the database but the sessions, so any change shows. */
  const print = () => createHash('sha256').update(JSON.stringify(w.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'sessions'").map(x => [x.name, w.db.raw.prepare(`SELECT * FROM "${x.name}"`).all()]))).digest('hex');
  return { ...w, app, outside, login, inside, print };
}
/** Every route of the program, from its own list, so a new one is tried too. */
const listed = (app: ReturnType<typeof buildApp>) => {
  const found: [string, string][] = [], path: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^([│ ]*)[├└]── (\S*)(?: \((.+)\))?$/.exec(line);
    if (!m) continue;
    path.length = m[1]!.length / 4;
    path.push(m[2]!);
    for (const method of m[3]?.split(', ') ?? []) found.push([method, path.join('')]);
  }
  return found;
};

test('an administrator away from the shop reads everything', async t => {
  const s = await shop(t), p = s.product({ name: 'Vis à bois' });
  s.stockUp(p, 50 * DT);
  const customerId = s.customer(1000 * DT), sale = createSale(s.employee, { ...s.sale(p, 2 * DT, 2 * DT, { customerId }), payments: [] });
  await s.inside('GET', '/showroom', undefined, String((await s.inside('POST', '/login', { username: 'admin', password: PASS })).headers['set-cookie']).split(';')[0]);
  const entered = await s.login('admin'), cookie = entered.cookie.split(';')[0]!;
  assert.match(entered.cookie, /Secure/);
  const me = JSON.parse((await s.outside('GET', '/api/me', { cookie })).text);
  assert.equal(me.remote, true);
  const from = '2020-01-01', to = '2099-01-01';
  const before = s.print();
  for (const path of ['products', 'products/changes', `products/${p}/history`, 'showroom', `showroom/articles/${p}`, 'layout', 'stock/tasks', 'suppliers', `suppliers/${s.supplierId}`, 'orders', 'receipts/pending', 'documents', 'replenishment',
    'customers', `customers/${customerId}`, 'sales', `sales/${sale.id}`, 'drafts', 'cash', `spending?from=${from}&to=${to}`, 'payments/pending', 'home', `reports?from=${from}&to=${to}`, 'admin', 'audit', 'export/products.csv']) {
    const r = await s.outside('GET', `/api/${path}`, { cookie });
    assert.equal(r.status, 200, `${path}: ${r.text}`);
  }
  assert.equal(s.print(), before);
  // The tills of everyone, with what is in them.
  assert.deepEqual(JSON.parse((await s.outside('GET', '/api/cash', { cookie })).text).open.map((o: { user: string }) => o.user), ['admin', 'employe']);
  assert.equal(JSON.parse((await s.outside('GET', '/api/customers', { cookie })).text)[0].balance, sale.total);
  assert.equal(JSON.parse((await s.outside('GET', '/api/showroom', { cookie })).text).manage.key, '');
});

test('nothing can be changed from outside, whatever the route', async t => {
  const s = await shop(t), cookie = (await s.login('admin')).cookie.split(';')[0]!, routes = listed(s.app).filter(([, url]) => url.startsWith('/api/'));
  const posts = routes.filter(([m, url]) => m !== 'GET' && m !== 'HEAD' && !['/api/login', '/api/logout'].includes(url));
  assert.ok(posts.length > 45, `${posts.length} routes`);
  const before = s.print();
  for (const [method, url] of posts) assert.equal((await s.outside(method, url.replace(/:\w+/g, '1'), { cookie, body: {} })).code, 'read_only', `${method} ${url}`);
  // Reading that acts: it saves, takes a print job, or hands over the whole database.
  for (const url of ['/api/backup', '/api/print/next?papers=ticket', '/api/showroom/projects/PRJ2345678', '/api/remote-stock']) assert.equal((await s.outside('GET', url, { cookie })).code, 'read_only', url);
  const open = routes.filter(([m]) => m === 'GET').map(([, url]) => url);
  const refused = [];
  for (const url of open) if ((await s.outside('GET', url.replace(/:\w+/g, '1'), { cookie })).code === 'read_only') refused.push(url);
  assert.deepEqual(refused.sort(), ['/api/backup', '/api/health', '/api/print/next', '/api/remote-stock', '/api/showroom/projects/:code', '/api/specimens']);
  // Other ways to write the same address.
  for (const url of ['/api//backup', '/api/%62ackup', '/api/backup/', '/API/backup', '/api/x/../backup']) assert.ok((await s.outside('GET', url, { cookie })).status >= 400, url);
  for (const method of ['PUT', 'PATCH', 'DELETE']) assert.ok((await s.outside(method, '/api/products', { cookie })).status >= 400);
  assert.equal(s.print(), before);
  // The shop itself is not touched by any of this.
  const here = String((await s.inside('POST', '/login', { username: 'admin', password: PASS })).headers['set-cookie']).split(';')[0]!;
  assert.equal((await s.inside('POST', '/missed-sales', { label: 'Clous' }, here)).statusCode, 200);
});

test('the database itself refuses a change while it is read from outside', async t => {
  const { db } = await shop(t);
  assert.throws(() => db.reading(() => db.run("UPDATE users SET name = 'x'")), /readonly/);
  db.run("UPDATE users SET name = 'x'");
});

test('only administrators enter from outside, and wrong attempts there lock nobody at the shop', async t => {
  const s = await shop(t);
  assert.equal((await s.outside('GET', '/api/customers')).status, 401);
  assert.equal((await s.login('employe')).code, 'bad_login');
  // A session opened at the shop by an employee is worth nothing outside.
  const employee = String((await s.inside('POST', '/login', { username: 'employe', password: PASS })).headers['set-cookie']).split(';')[0]!;
  assert.equal((await s.outside('GET', '/api/products', { cookie: employee })).status, 401);
  assert.equal(JSON.parse((await s.outside('GET', '/api/me', { cookie: employee })).text).user, null);
  // Changing the name does not give more attempts.
  for (let i = 0; i < 4; i++) assert.equal((await s.login(`essai${i}`, 'faux')).status, 401);
  assert.equal((await s.login('admin')).code, 'locked');
  assert.equal((await s.inside('POST', '/login', { username: 'admin', password: PASS })).statusCode, 200);
});

test('without the protection of Cloudflare in front, the entrance stays closed', async t => {
  const s = await shop(t);
  for (const path of ['/', '/api/me', '/api/products']) assert.equal((await s.outside('GET', path, { access: false })).code, 'no_access', path);
  assert.equal((await s.outside('POST', '/api/login', { access: false, body: { username: 'admin', password: PASS } })).code, 'no_access');
});

test('the real program opens the entrance for this computer only', async t => {
  const dir = folder(t), port = await freePort(), remotePort = await freePort();
  await start(t, dir, port, 0, remotePort);
  const r = await fetch(`http://127.0.0.1:${remotePort}/api/me`, { headers: { 'cf-access-jwt-assertion': 'x' } });
  const me = await r.json() as { remote: boolean; setup: boolean };
  // A new shop is set up at the shop, never from outside.
  assert.deepEqual([me.remote, me.setup], [true, false]);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/me`).then(x => x.json()) as { remote: boolean }).remote, false);
});
