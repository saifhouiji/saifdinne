import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { buildApp } from '../server/app.ts';
import { Db } from '../server/db.ts';
import { unitOf } from '../server/purchases.ts';
import { catalogue, saveArticle, Showroom, siteAddress, type ShowroomInput } from '../server/showroom.ts';
import { countedIn, piecesFor, piecesIn, projectCode, saleOf } from '../shared/showroom.ts';
import { lineTotal } from '../shared/units.ts';
import { DT, uid, world } from './helpers.ts';

const jpeg = (n = 0) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n]);
const tile = (over: Partial<ShowroomInput> = {}): ShowroomInput => ({ shown: true, width: 300, height: 600, use: 'mur', finish: 'brillant', motif: 'identique', parentId: null, role: null, photo: jpeg(), ...over });
const conf = { open: true, hours: 24, showPrices: false, showStock: false, projects: true, whatsapp: '', logo: '' };
const CODE = 'PRJABCD2345';

/** Plays the showroom site, on the calls of docs/rackwell.md in its repository. */
async function site(t: TestContext) {
  const s = { key: '', images: new Set<string>(), catalogue: null as any, puts: 0, projects: {} as Record<string, unknown>, refused: [] as object[], url: '', calls: [] as string[], stop: async () => {} };
  const server = createServer(async (q, r) => {
    const parts: Buffer[] = [];
    for await (const c of q) parts.push(c as Buffer);
    const body = Buffer.concat(parts), path = q.url!.replace('/api/rackwell/', ''), answer = (status: number, b: object) => { r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b)); };
    s.calls.push(`${q.method} ${path.split('/')[0]}`);
    if (q.headers.authorization !== `Bearer ${s.key}`) return answer(401, { error: 'Clé refusée' });
    if (path === 'state') return answer(200, { showroom: 1 });
    if (path === 'images/missing') return answer(200, { missing: (JSON.parse(body.toString()).hashes as string[]).filter(h => !s.images.has(h)) });
    if (path.startsWith('images/')) { assert.equal(createHash('sha256').update(body).digest('hex'), path.slice(7)); s.images.add(path.slice(7)); return answer(200, {}); }
    if (path === 'catalogue') { s.catalogue = JSON.parse(body.toString()); s.puts++; return answer(200, { refused: s.refused }); }
    const p = s.projects[path.slice(9)];
    return p ? answer(200, p) : answer(404, { error: 'Introuvable' });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  s.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  s.stop = async () => { if (server.listening) { server.close(); server.closeAllConnections(); await once(server, 'close'); } };
  t.after(s.stop);
  return s;
}
/** A shop joined to its site, with one published tile sold by the box of 8. */
async function joined(t: TestContext) {
  const w = world(), s = await site(t), room = new Showroom(w.db);
  s.key = room.overview(w.admin).manage!.key;
  const id = w.product({ name: 'Faïence Lina', baseUnit: 'm²', price: 30 * DT, proPrice: 25 * DT, units: [{ name: 'boîte', factor: 1440, price: null, proPrice: null }] });
  saveArticle(w.admin, id, tile());
  await room.saveSite(w.admin, { url: s.url, ...conf });
  await room.sync();
  const project = (articles: number[], m2: number | null = 10) => ({ at: '2026-12-25T10:00:00.000Z', rooms: [{ name: 'Cuisine', design: 'p=cuisine-en-l', fittings: [], picture: '', surfaces: [{ name: 'Crédence', m2, lines: articles.map(a => ({ article: String(a), share: 1, waste: 0.1 })) }] }] });
  return { ...w, s, room, id, project };
}

test('a surface becomes whole tiles, then whole boxes', () => {
  const size = { width: 300, height: 600 };
  assert.equal(piecesFor(10, 1, 0.1, size), 62);
  assert.equal(piecesFor(1.8, 1, 0, size), 10, 'an exact fit does not add a tile');
  assert.equal(piecesIn(1440, 'm2', size), 8);
  assert.equal(piecesIn(1500, 'm2', { width: 250, height: 400 }), 15);
  assert.equal(piecesIn(1430, 'm2', size), 8, 'a rounded box still holds a whole number of tiles');
  assert.deepEqual([countedIn('m²'), countedIn('Pièce'), countedIn('boîte')], ['m2', 'piece', null]);
  const units = [{ id: 5, name: 'palette', factor: 72_000 }, { id: 4, name: 'boîte', factor: 1440 }];
  assert.deepEqual(saleOf(62, { ...size, baseUnit: 'm²', units }), { unitId: 4, unit: 'boîte', qty: 8000, perUnit: 8 });
  assert.deepEqual(saleOf(62, { ...size, baseUnit: 'm²', units: [] }), { unitId: null, unit: 'm²', qty: 11_160, perUnit: null });
  assert.deepEqual(saleOf(62, { ...size, baseUnit: 'pièce', units: [] }), { unitId: null, unit: 'pièce', qty: 62_000, perUnit: null });
  assert.equal(projectCode(' prjabcd2345 '), CODE);
  assert.equal(projectCode('6191234567890'), null);
});

test('the address of the site is https on the internet, and the key goes nowhere else', () => {
  assert.equal(siteAddress(' studio.exemple.tn/page#x '), 'https://studio.exemple.tn/');
  assert.equal(siteAddress('localhost:8787'), 'http://localhost:8787/');
  assert.equal(siteAddress(''), '');
  for (const bad of ['http://studio.exemple.tn', 'ftp://exemple.tn', 'https://a:b@exemple.tn', 'http://10.exemple.tn', 'http://192.168.evil.com']) assert.throws(() => siteAddress(bad), bad);
});

test('only what the owner chose to show leaves the shop', async t => {
  const { s, room, admin, stockUp, id, product } = await joined(t);
  product({ name: 'Article privé' });
  assert.equal(s.catalogue.tiles.length, 1);
  assert.deepEqual(Object.keys(s.catalogue.tiles[0]).sort(), ['finish', 'h', 'id', 'image', 'motif', 'name', 'pack', 'price', 'ref', 'use', 'w']);
  assert.equal(s.catalogue.tiles[0].price, null, 'no price until the owner asks for it');
  assert.deepEqual(s.catalogue.tiles[0].pack, { unit: 'boîte', pieces: 8, price: null }, 'the box, without its price');
  assert.equal(s.images.size, 1);
  stockUp(id, 5 * DT, 11_111);
  await room.saveSite(admin, { url: s.url, ...conf, showPrices: true, showStock: true });
  await room.sync();
  assert.deepEqual([s.catalogue.tiles[0].price, s.catalogue.tiles[0].available], [30, true]);
  assert.doesNotMatch(JSON.stringify(s.catalogue), /11111|11\.111|Fournisseur|privé/);
});

test('the site follows the articles, and nothing is sent twice', async t => {
  const { s, room, db, id, admin } = await joined(t);
  const { puts } = s;
  await room.sync();
  assert.equal(s.puts, puts);
  db.run('UPDATE products SET name = ? WHERE id = ?', 'Faïence Lina blanche', id);
  await room.sync();
  assert.equal(s.catalogue.tiles[0].name, 'Faïence Lina blanche');
  db.run('UPDATE products SET active = 0 WHERE id = ?', id);
  await room.sync();
  assert.deepEqual(s.catalogue.tiles, []);
  db.run('UPDATE products SET active = 1 WHERE id = ?', id);
  s.refused = [{ id: String(id), error: 'Taille refusée' }];
  await room.sync();
  assert.deepEqual(room.overview(admin).manage!.problems, [{ id, name: 'Faïence Lina blanche', error: 'Taille refusée' }]);
  const { code } = room.saveSign(admin, { name: 'Entrée', active: true });
  await room.sync();
  assert.deepEqual(s.catalogue.access.signs, [code]);
  room.saveSign(admin, { code, name: 'Entrée', active: false });
  await room.sync();
  assert.deepEqual(s.catalogue.access.signs, []);
  await s.stop();
  await assert.rejects(room.sendNow(admin), /ne répond pas/);
});

test('a wrong address or a wrong key is noticed before it is kept', async t => {
  const { admin, db } = world(), s = await site(t), room = new Showroom(db);
  await assert.rejects(room.saveSite(admin, { url: s.url, ...conf }), /refuse la clé/);
  await assert.rejects(room.saveSite(admin, { url: 'http://127.0.0.1:1', ...conf }), /ne répond pas/);
  assert.equal(room.overview(admin).url, '');
});

test('a tile needs a photo, a unit that can be counted, and pieces that fit their model', () => {
  const { admin, employee, product, db } = world(), save = (over: Partial<ShowroomInput>, id = product()) => { saveArticle(admin, id, tile(over)); return id; };
  assert.throws(() => save({ photo: undefined }), /photo/);
  assert.throws(() => save({ photo: Buffer.from('<script>') }), /photo/);
  assert.throws(() => save({}, product({ baseUnit: 'boîte' })), /m² ou en pièce/);
  assert.throws(() => save({ motif: 'rosace' }), /carré/);
  assert.throws(() => saveArticle(employee, product(), tile()));
  const clair = save({ photo: jpeg(1) }), dark = save({ parentId: clair, role: 'f', width: 100, height: 100, photo: jpeg(2) });
  assert.throws(() => save({ parentId: clair, role: 'f' }), /déjà cette pièce/);
  assert.throws(() => save({ parentId: dark, role: 'd' }), /modèle clair/);
  assert.throws(() => save({ parentId: dark, role: 'd' }, clair));
  save({ width: 250, height: 400, photo: undefined }, clair);
  const sent = catalogue(db).sent.tiles;
  assert.deepEqual(sent.map(x => [x.w, x.h]), [[25, 40], [25, 40]], 'the pieces follow the size of their clair');
  assert.equal(sent.find(x => x.id === String(dark))!.of, String(clair));
  save({ photo: jpeg(3) }, clair);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM showroom_photos')!.n, 2, 'a replaced picture is not kept');
});

test('a project becomes a quote with today\'s prices, and changes neither stock nor sales', async t => {
  const { s, room, employee, customer, stockUp, id, project, db, qty } = await joined(t);
  stockUp(id, 20 * DT);
  s.projects[CODE] = project([id, 999]);
  const p = await room.openProject(employee, CODE.toLowerCase());
  assert.deepEqual([p.missing, p.articles.length, p.articles[0]!.stock], [1, 1, 20_000]);
  const l = p.rooms[0]!.surfaces[0]!, need = saleOf(piecesFor(l.m2!, l.lines[0]!.share, l.lines[0]!.waste, p.articles[0]!), p.articles[0]!)!;
  assert.deepEqual([need.unit, need.qty, p.articles[0]!.price], ['boîte', 8000, 43_200]);
  const input = { id: uid(), at: p.at, customerId: null, areas: [[10 * DT]], left: '', lines: [{ productId: id, unitId: need.unitId, qty: need.qty, was: { price: 43_200, unit: 'boîte', factor: p.articles[0]!.units[0]!.factor } }] };
  const q = room.quote(employee, CODE, input);
  assert.equal(q.total, 8 * 43_200);
  assert.equal(room.quote(employee, CODE, input).number, q.number, 'a second click finds the same quote');
  const pro = room.quote(employee, CODE, { ...input, id: uid(), customerId: customer(0, 'pro'), lines: input.lines.map(l => ({ ...l, was: { ...l.was, price: 36_000 } })) });
  assert.equal(pro.total, 8 * 36_000, 'the price for professionals');
  assert.equal(db.get(`SELECT COUNT(*) AS n FROM drafts WHERE kind = 'quote' AND closed = 0`)!.n, 1, 'the new quote replaces the open one');
  assert.equal(qty(id), 20_000);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM sales')!.n, 0);
  assert.equal((await room.openProject(employee, CODE)).quote, pro.number);
  assert.equal(room.overview(employee).projects[0]!.quote, pro.number);
});

test('the site learns how each tile is sold, with the price that the counter charges', () => {
  const { admin, product, db } = world(), size = { width: 200, height: 300 };
  const packs = (over: object) => {
    const id = product({ price: 32 * DT, baseUnit: 'm²', ...over });
    saveArticle(admin, id, tile(size));
    const t = catalogue(db).sent.tiles.find(x => x.id === String(id))!;
    return [t.price, t.pack];
  };
  new Showroom(db).overview(admin);
  db.run('UPDATE showroom SET conf = ?', JSON.stringify({ ...conf, showPrices: true }));
  // The phone's half of these cases is in tests/design.test.ts of tile-showroom. Change both.
  assert.deepEqual(packs({ units: [{ name: 'boîte', factor: 1500, price: null, proPrice: null }] }), [32, { unit: 'boîte', pieces: 25, price: 48 }]);
  assert.deepEqual(packs({ units: [{ name: 'boîte', factor: 1500, price: 45_500, proPrice: null }] }), [30.333, { unit: 'boîte', pieces: 25, price: 45.5 }], 'a special price of the box');
  assert.deepEqual(packs({}), [32, { unit: 'm²', pieces: null, price: 32 }]);
  assert.deepEqual(packs({ baseUnit: 'pièce', price: 1925 }), [32.083, { unit: 'pièce', pieces: 1, price: 1.925 }]);
  assert.deepEqual(packs({ price: 0 }), [null, { unit: 'm²', pieces: null, price: null }]);
  const box = { ...size, baseUnit: 'm²', units: [{ id: 1, name: 'boîte', factor: 1500 }] };
  assert.deepEqual([piecesFor(10, 1, 0.1, size), saleOf(184, box)!.qty * 48], [184, 384 * DT]);
  assert.equal(lineTotal(saleOf(184, { ...box, units: [] })!.qty, 32 * DT), 353_280);
});

test('a quote keeps the design it was made for, whatever the customer does next', async t => {
  const { s, room, employee, id, project, db } = await joined(t), other = { ...project([id], 3), at: '2026-12-25T11:00:00.000Z' };
  other.rooms[0]!.name = 'Salle de bain';
  const quote = (at: string, qty: number) => room.quote(employee, CODE, { id: uid(), at, customerId: null, areas: [[4 * DT]], left: 'Sol', lines: [{ productId: id, unitId: null, qty, was: { price: unitOf(employee, id, null).price, unit: 'pièce', factor: 1000 } }] }).number;
  s.projects[CODE] = project([id]);
  const first = await room.openProject(employee, CODE), one = quote(first.at, 1000);
  // Showing the code again changes the date and the picture, not the design.
  s.projects[CODE] = { ...project([id]), at: '2026-12-25T10:30:00.000Z' };
  assert.deepEqual((({ quote, quoteOpen, others }) => [quote, quoteOpen, others])(await room.openProject(employee, CODE)), [one, true, []]);
  s.projects[CODE] = other;
  const second = await room.openProject(employee, CODE);
  assert.deepEqual([second.quote, second.others.map(q => [q.number, q.rooms])], [null, [[one, ['Cuisine']]]]);
  assert.equal(room.overview(employee).projects[0]!.changed, true);
  assert.throws(() => quote(first.at, 1000), /a changé son projet/, 'the seller still had the first design on the screen');
  const two = quote(second.at, 2000);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM drafts WHERE closed = 0')!.n, 2, 'the first quote is not replaced');
  const old = await room.openProject(employee, CODE, one);
  assert.deepEqual([old.version, old.quote, old.rooms[0]!.name, old.rooms[0]!.surfaces[0]!.m2], [one, one, 'Cuisine', 10]);
  assert.deepEqual(old.saved, { at: old.saved!.at, customer: null, areas: [[4000]], left: 'Sol', lines: [{ label: old.articles[0]!.name, qty: 1000, unit: 'm²', price: unitOf(employee, id, null).price }] }, 'what the seller changed is kept');
  const three = quote(second.at, 3000), now = await room.openProject(employee, CODE);
  assert.deepEqual([now.quote, now.others.map(q => q.number)], [three, [one]], 'a quote of the same design is replaced');
  assert.notEqual(two, three);
  await assert.rejects(room.openProject(employee, CODE, 'D-inconnu'), /Devis introuvable/);
});

test('a quote is saved at the price on the screen, or not at all, and never changes afterwards', async t => {
  const { s, room, employee, id, project, db } = await joined(t);
  s.projects[CODE] = project([id]);
  const p = await room.openProject(employee, CODE), box = p.articles[0]!.units[0]!, count = () => db.get('SELECT COUNT(*) AS n FROM drafts')!.n;
  const quote = (price: number, factor = box.factor) => room.quote(employee, CODE, { id: uid(), at: p.at, customerId: null, areas: [[12 * DT]], left: '', lines: [{ productId: id, unitId: box.id, qty: 9 * DT, was: { price, unit: box.name, factor } }] });
  assert.throws(() => quote(43_200 - 1), /a changé.*43,200/);
  assert.throws(() => quote(43_200, box.factor + 1), /Le contenu de l'unité/);
  assert.equal(count(), 0, 'nothing is written');
  const { number, total } = quote(43_200);
  assert.equal(total, 9 * 43_200);
  db.run('UPDATE products SET price = price * 2, name = ? WHERE id = ?', 'Autre nom', id);
  db.run('UPDATE product_units SET price = NULL, factor = factor * 2 WHERE id = ?', box.id);
  const { saved, quoteTotal } = await room.openProject(employee, CODE, number);
  assert.deepEqual([saved!.lines.map(l => [l.qty, l.unit, l.price]), saved!.areas, quoteTotal], [[[9 * DT, box.name, 43_200]], [[12 * DT]], 9 * 43_200]);
  assert.throws(() => quote(43_200), /a changé/);
  assert.equal(count(), 1);
});

test('projects are off until the owner turns them on', async t => {
  const { s, room, admin, employee, id, project } = await joined(t);
  s.projects[CODE] = project([id]);
  assert.equal(s.catalogue.access.projects, true);
  await room.openProject(employee, CODE);
  await room.saveSite(admin, { url: s.url, ...conf, projects: false });
  await room.sync();
  assert.equal(s.catalogue.access.projects, false);
  await assert.rejects(room.openProject(employee, CODE), /ne sont pas activés/);
  assert.throws(() => room.quote(employee, CODE, { id: uid(), at: '', customerId: null, areas: [], left: '', lines: [{ productId: id, unitId: null, qty: DT, was: { price: 1, unit: 'pièce', factor: 1000 } }] }), /ne sont pas activés/);
  assert.deepEqual(room.overview(employee).projects, []);
  const fresh = world();
  assert.equal(new Showroom(fresh.db).overview(fresh.admin).manage!.conf.projects, false);
});

test('without internet the last copy opens, and an unreadable project does not', async t => {
  const { s, room, employee, id, project } = await joined(t);
  await assert.rejects(room.openProject(employee, CODE), /Projet introuvable/);
  s.projects[CODE] = { ...project([id]), rooms: [{ name: 'x' }] };
  await assert.rejects(room.openProject(employee, CODE), /pas lisible/);
  s.projects[CODE] = project([id]);
  assert.equal((await room.openProject(employee, CODE)).away, '');
  await s.stop();
  assert.match((await room.openProject(employee, CODE)).away, /ne répond pas/);
  await assert.rejects(room.openProject(employee, 'PRJZZZZ2222'), /ne répond pas/);
});

test('a made-up project cannot be used to look at articles outside the showroom', async t => {
  const { s, room, employee, product, project } = await joined(t);
  const secret = product({ name: 'Article privé' });
  s.projects[CODE] = project([secret]);
  const p = await room.openProject(employee, CODE);
  assert.deepEqual([p.articles, p.missing], [[], 1]);
});

test('employees open projects but never see the key, and the key is not in the settings', async t => {
  const db = new Db(':memory:'), app = buildApp(db, { dist: '/nonexistent' });
  t.after(() => app.close());
  const call = async (method: 'GET' | 'POST', url: string, body?: object, cookie = '') => { const r = await app.inject({ method, url: `/api${url}`, payload: body, headers: { cookie } }); return { status: r.statusCode, text: r.body, cookie: String(r.headers['set-cookie'] ?? '').split(';')[0]! }; };
  const admin = (await call('POST', '/setup', { name: 'Patron', username: 'patron', password: 'motdepasse', shopName: 'Test' })).cookie;
  assert.equal((await call('POST', '/users', { name: 'Ali', username: 'ali', password: 'motdepasse', roleId: 2, active: true }, admin)).status, 200);
  const ali = (await call('POST', '/login', { username: 'ali', password: 'motdepasse' })).cookie;
  const { key } = JSON.parse((await call('GET', '/showroom', undefined, admin)).text).manage;
  assert.ok(key.length >= 32);
  for (const who of [admin, ali]) assert.ok(!(await call('GET', '/me', undefined, who)).text.includes(key));
  assert.ok(!(await call('GET', '/showroom', undefined, ali)).text.includes(key));
  assert.ok(!(await call('GET', '/audit', undefined, admin)).text.includes(key));
  for (const [path, body] of [['/showroom', { url: '', ...conf }], ['/showroom/signs', { name: 'x', active: true }], ['/showroom/send', {}]] as const) assert.equal((await call('POST', path, body, ali)).status, 403, path);
  assert.equal((await call('GET', '/showroom')).status, 401);
  assert.equal((await call('GET', `/showroom/photos/${'a'.repeat(64)}`)).status, 401);
  // The article and its place in the showroom are saved together, or not at all.
  const article = { name: 'Carreau', baseUnit: 'pièce', price: 1000, vatRate: 19, minStock: 0, maxStock: 0, units: [], barcodes: [], showroom: { shown: true, width: 200, height: 200, use: 'mur', finish: 'mat', motif: 'rosace', parentId: null, role: null } };
  assert.notEqual((await call('POST', '/products', article, admin)).status, 200);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM products')!.n, 0);
  assert.equal((await call('POST', '/products', { ...article, showroom: { ...article.showroom, photo: jpeg().toString('base64') } }, admin)).status, 200);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM showroom_articles')!.n, 1);
});

test('« Envoyer maintenant » is not lost when a sending is already under way', async t => {
  const { s, room, admin } = await joined(t), { puts } = s;
  const quiet = room.sync();
  await Promise.all([quiet, room.sendNow(admin)]);
  assert.equal(s.puts, puts + 1);
  await room.sync();
  assert.equal(s.puts, puts + 1, 'and it is sent once');
});

test('a new key replaces the old one, and only the owner can ask for it', async t => {
  const { s, room, admin, employee } = await joined(t), old = s.key;
  assert.throws(() => room.newKey(employee));
  room.newKey(admin);
  const { key } = room.overview(admin).manage!;
  assert.notEqual(key, old);
  assert.ok(key.length >= 32);
  await assert.rejects(room.sendNow(admin), /refuse la clé/);
  s.key = key;
  await room.sendNow(admin);
});
