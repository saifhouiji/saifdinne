import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { Backups } from '../server/backup.ts';
import { Db, today } from '../server/db.ts';
import { migrations } from '../server/schema.ts';
import { folder, freePort, start } from './server.ts';

const account = { username: 'patron', password: 'motdepasse' };
const sale = (id: string) => ({ id, docType: 'ticket', lines: [{ productId: 1, qty: 1000, unitPrice: 2000 }], payments: [{ method: 'cash', amount: 2000 }] });

test('every confirmed sale survives when the program is killed in the middle of sales', async t => {
  const dir = folder(t), port = await freePort();
  let server = await start(t, dir, port);
  await server.post('/setup', { ...account, name: 'Patron', shopName: 'Test' });
  await server.post('/products', { name: 'Vis', baseUnit: 'pièce', price: 2000, vatRate: 19, minStock: 0, maxStock: 0, units: [], barcodes: [] });
  await server.post('/cash/open', { opening: 0 });
  const confirmed: string[] = [], sent: string[] = [];
  for (let round = 0; round < 3; round++) {
    let running = true;
    // Killed after a number of sales, not after a time: a slow disk must not change what is tested.
    const enough = Promise.withResolvers<void>(), target = confirmed.length + 12;
    const till = async (name: string) => {
      for (let i = 0; running; i++) {
        const id = `vente-${round}-${name}-${i}`;
        sent.push(id);
        try { await server.post('/sales', sale(id)); confirmed.push(id); } catch (e) { if (running) enough.reject(e); return; }
        if (confirmed.length >= target) enough.resolve();
      }
    };
    const tills = ['a', 'b', 'c', 'd'].map(till);
    await enough.promise;
    running = false;
    await server.kill();
    await Promise.all(tills);
    server = await start(t, dir, port);
    await server.post('/login', account);
  }
  // The tills send again what they are not sure about. Nothing may be counted twice.
  for (const id of new Set([...sent.filter(id => !confirmed.includes(id)), ...confirmed.slice(-5)])) await server.post('/sales', sale(id));
  await server.kill();
  const db = new Database(join(dir, 'rackwell.db'));
  try {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.prepare('SELECT id FROM sales ORDER BY id').pluck().all(), sent.toSorted());
    assert.equal(db.prepare('SELECT SUM(qty) FROM stock').pluck().get(), -1000 * sent.length);
    assert.equal(db.prepare('SELECT SUM(amount) FROM cash_movements').pluck().get(), 2000 * sent.length);
  } finally { db.close(); }
});

test('an administrator who forgot the password gets a new one on the main PC, while HouijiStore runs', async t => {
  const dir = folder(t), server = await start(t, dir, await freePort());
  await server.post('/setup', { ...account, name: 'Patron', shopName: 'Test' });
  await server.post('/users', { name: 'Vendeur', username: 'vendeur', password: 'motdepasse', roleId: 2, active: true });
  const reset = (...args: string[]) => spawnSync(process.execPath, ['server/password.ts', ...args], { env: { ...process.env, RACKWELL_DB: join(dir, 'rackwell.db') }, encoding: 'utf8' });
  for (const args of [[], ['vendeur'], ['inconnu']]) {
    const r = reset(...args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /patron {2}\(Patron\)/);
  }
  await server.get('/customers'); // nothing changed yet
  const r = reset('Patron');
  assert.equal(r.status, 0, r.stderr);
  await assert.rejects(server.get('/customers'), 'signed out everywhere');
  await assert.rejects(server.post('/login', account));
  await server.post('/login', { username: 'patron', password: /mot de passe : (\S+)/.exec(r.stdout)![1] });
  const [seen] = await server.get('/audit');
  assert.deepEqual([seen.entity, seen.review, seen.detail.includes('poste principal'), seen.detail.includes('mot de passe : ')], ['user', 1, true, false]);
});

test('a backup can be restored, and the replaced database is kept', async t => {
  const dir = folder(t), file = join(dir, 'rackwell.db');
  const restore = (name?: string) => spawnSync(process.execPath, ['server/restore.ts', ...(name ? [name] : [])], { env: { ...process.env, RACKWELL_DB: file, RACKWELL_BACKUPS: '' }, encoding: 'utf8' });
  const db = new Db(file);
  db.run(`INSERT INTO settings VALUES ('test', '"avant"')`);
  await new Backups({ file, dir: join(dir, 'backups'), second: null }).run();
  db.run(`UPDATE settings SET value = '"apres"' WHERE key = 'test'`);
  const name = `rackwell-${today()}.db`;

  assert.match(restore().stdout, new RegExp(name));
  assert.match(restore(name).stderr, /Arrêtez-le/);
  db.raw.close();
  writeFileSync(join(dir, 'backups', 'abime.db'), 'pas une base de données'.repeat(500));
  assert.match(restore('abime.db').stderr, /ne peut pas être utilisée/);
  const value = (f: string) => { const d = new Db(f); try { return d.get('SELECT value FROM settings WHERE key = ?', 'test')!.value; } finally { d.raw.close(); } };
  assert.equal(value(file), '"apres"');

  const r = restore(name);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(value(file), '"avant"');
  const old = readdirSync(dir).find(f => f.includes('remplacee') && !/-(wal|shm)$/.test(f))!;
  assert.equal(value(join(dir, old)), '"apres"');
});

test('a failed backup is reported and leaves the previous one untouched', async t => {
  const dir = folder(t), file = join(dir, 'rackwell.db'), second = join(dir, 'usb');
  const db = new Db(file);
  const backups = new Backups({ file, dir: join(dir, 'backups'), second });
  await backups.run();
  assert.match(backups.status.problems.join(), /autre disque/);
  mkdirSync(second);
  const target = await backups.run();
  assert.deepEqual(backups.status.problems.filter(p => /autre disque/.test(p)), []);
  assert.ok(existsSync(join(second, `rackwell-${today()}.db`)));
  db.raw.close();

  for (const end of ['-wal', '-shm']) rmSync(file + end, { force: true });
  writeFileSync(file, 'abîmé'.repeat(2000));
  await assert.rejects(backups.run());
  assert.match(backups.status.problems.join(), /sauvegarde a échoué/);
  const kept = new Database(target, { readonly: true });
  assert.equal(kept.pragma('quick_check', { simple: true }), 'ok');
  kept.close();
});

test('an update keeps the database from before it', t => {
  const dir = folder(t), file = join(dir, 'rackwell.db');
  const old = new Database(file);
  old.exec(migrations[0]!);
  old.pragma('user_version = 1');
  old.exec(`INSERT INTO products (sku, name, search, base_unit, created_at) VALUES ('A1', 'Ancien', 'ancien', 'pièce', '2026-01-01')`);
  old.close();
  let saved = 0;
  const db = new Db(file, (raw, version) => { saved = version; assert.equal(raw.pragma('user_version', { simple: true }), 1); });
  assert.equal(saved, 1);
  assert.equal(db.get('SELECT rev FROM product_changes')!.rev, 1);
  assert.equal(db.raw.pragma('user_version', { simple: true }), migrations.length);
  db.raw.close();
  saved = 0;
  new Db(file, () => { saved = 1; }).raw.close();
  assert.equal(saved, 0);
});

test('invoice photos restore on a fresh machine and a lost photo never blocks the data', async t => {
  const dir = folder(t), file = join(dir, 'shop.db'), dest = folder(t), second = folder(t);
  const db = new Db(file);
  const image = Buffer.from('synthetic photo content');
  const name = createHash('sha256').update(image).digest('hex') + '.jpg';
  mkdirSync(join(dir, 'shop-documents'));
  writeFileSync(join(dir, 'shop-documents', name), image);
  const user = db.insert("INSERT INTO users (username, name, password_hash, role_id, created_at) VALUES ('admin','Admin','none',1,'2026-01-01')");
  const doc = db.insert("INSERT INTO documents (at, user_id, draft, number, supplier_id) VALUES ('2026-01-01',?,'{}','F-7',?)", user, db.insert("INSERT INTO suppliers (name) VALUES ('Société Exemple')"));
  db.run("INSERT INTO document_pages(document_id,file,status) VALUES (?,?,'read')", doc, name);
  const backup = await new Backups({ file, dir: join(dir, 'backups'), second }).run();
  db.raw.close();
  assert.ok(existsSync(join(second, 'shop-documents', name)));
  const target = join(dest, 'shop.db');
  const restore = () => spawnSync(process.execPath, ['server/restore.ts', backup], {
    env: { ...process.env, RACKWELL_DB: target }, encoding: 'utf8',
  });
  const result = restore();
  assert.equal(result.status, 0, result.stderr);
  const photo = join(dest, 'shop-documents', name);
  assert.deepEqual(readFileSync(photo), image);
  // Lost everywhere: the shop's data still comes back, with the paper to look for.
  rmSync(photo);
  writeFileSync(join(dir, 'backups', 'shop-documents', name), 'damaged');
  const again = restore();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /1 photo\(s\).*introuvables[^]*2026-01-01 {2}F-7, Société Exemple/);
  assert.ok(!existsSync(photo));
  const restored = new Db(target);
  assert.equal(restored.get('SELECT COUNT(*) AS n FROM documents')!.n, 1);
  restored.raw.close();
});
test('a photo lost before its first copy is reported, and the data and other photos are still saved', async t => {
  const dir = folder(t), file = join(dir, 'shop.db'), db = new Db(file);
  const image = Buffer.from('another synthetic photo'), name = createHash('sha256').update(image).digest('hex') + '.jpg';
  mkdirSync(join(dir, 'shop-documents'));
  writeFileSync(join(dir, 'shop-documents', name), image);
  const user = db.insert("INSERT INTO users (username, name, password_hash, role_id, created_at) VALUES ('admin','Admin','none',1,'2026-01-01')");
  for (const f of ['0'.repeat(64) + '.jpg', '../../shop.db', name]) db.run("INSERT INTO document_pages(document_id,file,status) VALUES (?,?,'read')", db.insert("INSERT INTO documents (at, user_id, draft) VALUES ('2026-01-01',?,'{}')", user), f);
  const backups = new Backups({ file, dir: join(dir, 'backups'), second: null });
  const target = await backups.run();
  db.raw.close();
  assert.ok(existsSync(target));
  assert.deepEqual(readdirSync(join(dir, 'backups', 'shop-documents')), [name]);
  assert.deepEqual([backups.status.missing.map(m => m.id), backups.status.problems.filter(p => /sauvegarde a échoué/.test(p))], [[1, 2], []]);
});
