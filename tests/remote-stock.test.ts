import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { RemoteStock, stockCopy } from '../server/remote-stock.ts';
import { Showroom } from '../server/showroom.ts';
import { DT, world } from './helpers.ts';

interface Known { id: string; invite: string; joined: number | null; seen: number | null; open: boolean }
/** Plays the site, on the calls of docs/rackwell.md in its repository. */
async function site(t: TestContext) {
  const s = { url: '', phones: [] as Known[], stock: null as ReturnType<typeof stockCopy> | null, calls: [] as string[], old: false, stop: async () => {} };
  const server = createServer(async (q, r) => {
    const parts: Buffer[] = [];
    for await (const c of q) parts.push(c as Buffer);
    const body = Buffer.concat(parts), path = q.url!.replace('/api/rackwell/', ''), answer = (status: number, b: object) => { r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b)); };
    s.calls.push(path);
    if (path === 'state') return answer(200, { showroom: 1 });
    if (s.old) return answer(404, { error: 'Adresse inconnue.' });
    if (path === 'stock/phones') {
      s.phones = (JSON.parse(body.toString()).phones as Known[]).map(p => s.phones.find(x => x.id === p.id) ?? { id: p.id, invite: p.invite, joined: null, seen: null, open: true });
      if (!s.phones.length) s.stock = null;
      return answer(200, { phones: s.phones });
    }
    if (path === 'stock') { s.stock = JSON.parse(gunzipSync(body).toString()); return answer(200, { ok: true }); }
    return answer(404, { error: 'Adresse inconnue.' });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  s.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  s.stop = async () => { if (server.listening) { server.close(); server.closeAllConnections(); await once(server, 'close'); } };
  t.after(s.stop);
  return s;
}
async function joined(t: TestContext) {
  const w = world(), s = await site(t), room = new Showroom(w.db), stock = new RemoteStock(w.db, room);
  room.overview(w.admin);
  w.db.run('UPDATE showroom SET url = ?', s.url);
  const scan = (id: string) => { Object.assign(s.phones.find(p => p.id === id)!, { joined: Date.now(), seen: Date.now(), open: false }); };
  return { ...w, s, room, stock, scan };
}

test('the copy holds names and quantities by place, and nothing else', () => {
  const { db, product, stockUp } = world(), id = product({ name: 'Écrou Ø8', synonyms: 'boulon', minStock: 5000 });
  product({ name: 'Ancien', active: false });
  stockUp(id, 3000, 11_111);
  stockUp(id, 4000, 11_111, db.get('SELECT id FROM locations WHERE site_id = 2')!.id);
  const copy = stockCopy(db), [item] = copy.items;
  assert.deepEqual(copy.places, ['Magasin', 'Dépôt']);
  assert.equal(copy.items.length, 1);
  assert.deepEqual(Object.keys(item!).sort(), ['at', 'category', 'min', 'name', 'qty', 'ref', 'search', 'unit']);
  assert.deepEqual([item!.qty, item!.at, item!.min], [7000, [3000, 4000], 5000]);
  assert.match(item!.search, /ecrou d8.*boulon/);
  assert.doesNotMatch(JSON.stringify(copy), /11111|Fournisseur|Ancien/);
});

test('nothing goes online before a phone is joined, and removing the last one erases the copy', async t => {
  const { s, stock, admin, employee, product, stockUp, scan } = await joined(t), id = product();
  await stock.sync();
  assert.deepEqual(s.calls, []);
  await assert.rejects(stock.invite(employee, employee.user.id), /autorisation/);
  await assert.rejects(stock.overview(employee), /autorisation/);
  await assert.rejects(stock.invite(admin, employee.user.id), /administrateur actif/);

  const made = await stock.invite(admin, admin.user.id), [phone, secret] = made.link.split('#lien=')[1]!.split('.');
  assert.ok(made.link.startsWith(`${s.url}stock/#lien=`), 'after #, so no server or journal sees the secret');
  assert.deepEqual([s.phones[0]!.id, s.phones[0]!.invite], [phone, createHash('sha256').update(secret!).digest('hex')]);
  assert.doesNotMatch(JSON.stringify(admin.db.all('SELECT * FROM stock_phones')) + JSON.stringify(admin.db.all('SELECT * FROM audit_log')), new RegExp(secret!));
  assert.equal(s.stock!.items[0]!.qty, 0);
  assert.equal((await stock.overview(admin)).phones[0]!.joinedAt, null);
  scan(phone!);
  assert.ok((await stock.overview(admin)).phones[0]!.joinedAt);

  // Changes go together, at most once a minute.
  stockUp(id, 9 * DT);
  await stock.sync();
  assert.equal(s.stock!.items[0]!.qty, 0);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 });
  await stock.sync();
  assert.equal(s.stock!.items[0]!.qty, 9 * DT);
  const calls = s.calls.length;
  t.mock.timers.tick(61_000);
  await stock.sync();
  assert.equal(s.calls.length, calls, 'nothing changed, nothing is sent');
  t.mock.timers.tick(10 * 60_000);
  await stock.sync();
  assert.ok(s.calls.length > calls, 'the site still hears from the shop');

  assert.deepEqual(await stock.remove(admin, phone!), { done: true });
  assert.deepEqual([s.phones, s.stock], [[], null]);
});

test('a phone goes with its person, and an unused link goes when the site says so', async t => {
  const { s, stock, admin, db, scan } = await joined(t), other = db.insert('INSERT INTO users (name, username, password_hash, role_id, created_at) VALUES (?,?,?,1,?)', 'associé', 'associe', 'x:x', '2026-01-01');
  const a = await stock.invite(admin, admin.user.id), b = await stock.invite(admin, other);
  scan(b.id);
  s.phones.find(p => p.id === a.id)!.open = false;
  assert.deepEqual((await stock.overview(admin)).phones.map(p => p.user), ['associé']);
  db.run('UPDATE users SET active = 0 WHERE id = ?', other);
  await stock.sync();
  assert.deepEqual([s.phones, s.stock], [[], null]);
});

test('a removal waits for a site that is away, and another address starts without phones', async t => {
  const { s, stock, room, admin, scan } = await joined(t), { id } = await stock.invite(admin, admin.user.id);
  scan(id);
  s.old = true;
  assert.deepEqual(await stock.remove(admin, id), { done: false });
  await assert.rejects(stock.invite(admin, admin.user.id), /version plus ancienne/);
  assert.deepEqual((await stock.overview(admin)).phones, [], 'a link that was never shown leaves nothing behind');
  s.old = false;
  await stock.sync();
  assert.deepEqual(s.phones, []);

  await stock.invite(admin, admin.user.id);
  await room.saveSite(admin, { url: '', open: true, hours: 24, showPrices: false, showStock: false, projects: false, whatsapp: '', logo: '' });
  assert.deepEqual([s.phones, s.stock], [[], null]);
  assert.deepEqual((await stock.overview(admin)).phones, []);
  await assert.rejects(stock.invite(admin, admin.user.id), /Reliez d'abord/);
});
