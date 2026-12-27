/** An administrator away from the shop, on a phone: everything can be read, nothing on the screens offers a change. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import jpeg from 'jpeg-js';
import { chromium } from 'playwright';
import { folder, freePort, start } from '../server.ts';

/** What may be touched from outside: moving around, searching, printing here. */
const LOOKING = /^(Menu|Se déconnecter|Fermer|Scanner.*|Afficher plus.*|Aujourd'hui|7 jours|Ce mois|2D|3D|Imprimer.*|Ticket|Plus (récent|ancien)|Rayon .*|(lun|mar|mer|jeu|ven|sam|dim)\. .*)$/;

test('every page opens from outside, and no button changes anything', async t => {
  const dir = folder(t), port = await freePort(), remotePort = await freePort();
  const server = await start(t, dir, port, 0, remotePort), account = { username: 'patron', password: 'motdepasse' };
  await server.post('/setup', { ...account, name: 'Patron', shopName: 'Quincaillerie Test' });
  await server.post('/racks', { siteId: 1, code: 'A01', name: 'Visserie', x: 50, y: 50, width: 300, depth: 50, height: 200, rotation: 0, bays: 3, levels: 4 });
  await server.post('/products', { name: 'Marteau', baseUnit: 'pièce', price: 18_500, vatRate: 19, minStock: 90_000, maxStock: 100_000, units: [{ name: 'boîte', factor: 6000 }], barcodes: [{ code: '6191234567890' }] });
  await server.post('/suppliers', { name: 'Fournisseur Test' });
  await server.post('/receipts', { id: 'livraison-1', supplierId: 1, lines: [{ productId: 1, unitId: null, qty: 11_000, unitCost: 10_000, locationId: 1 }] });
  await server.post('/orders', { id: 'commande-1', supplierId: 1, lines: [{ productId: 1, unitId: null, qty: 5000, unitCost: 10_000 }] });
  await server.post('/customers', { name: 'Client Test', kind: 'pro', creditLimit: 900_000 });
  await server.post('/cash/open', { opening: 50_000 });
  const line = { productId: 1, unitId: null, qty: 1000, unitPrice: 18_500 };
  await server.post('/sales', { id: 'vente-0001', docType: 'invoice', customerId: 1, lines: [line], payments: [] });
  await server.post('/customers/pay', { id: 'paiement-1', customerId: 1, method: 'cheque', amount: 5000, reference: 'C1' });
  await server.post('/drafts', { id: 'devis-0001', kind: 'quote', customerId: null, total: 18_500, cart: [{ productId: 1, unitId: null, label: 'Marteau', qty: 1000 }] });
  await server.post('/counts', { locationId: 1 });
  await server.post('/expenses', { id: 'depense-01', category: 'Transport', amount: 1000, fromTill: false });
  await server.post('/documents/pages', { id: 'document-1', manual: true, photo: Buffer.from(jpeg.encode({ width: 900, height: 1200, data: Buffer.alloc(900 * 1200 * 4, 255) }, 80).data).toString('base64') });
  await server.post('/showroom/signs', { name: 'Entrée', active: true });

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'fr-FR', extraHTTPHeaders: { 'cf-access-jwt-assertion': 'x' } });
  const page = await context.newPage(), base = `http://localhost:${remotePort}`, wrong: string[] = [];
  page.on('pageerror', e => wrong.push(e.message));
  page.on('response', r => { if (r.status() >= 400) wrong.push(`${r.status()} ${r.url()}`); });
  page.on('request', r => { if (r.method() !== 'GET' && !r.url().endsWith('/api/login')) wrong.push(`${r.method()} ${r.url()}`); });
  await page.goto(base);
  await page.getByLabel('Identifiant').fill(account.username);
  await page.getByLabel('Mot de passe').fill(account.password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.getByText('Hors du magasin : consultation seulement.').waitFor();

  const look = async (path: string, text: string) => {
    await page.goto(base + path);
    await page.locator('main, dialog').getByText(text).first().waitFor();
    await page.waitForLoadState('networkidle');
    const buttons = await page.locator('main :is(button, a.button, input[type=file]):enabled:visible').evaluateAll(list => list.filter(b => !b.closest('[role=tablist], fieldset:disabled')).map(b => b.getAttribute('aria-label') || (b as HTMLElement).innerText.trim() || b.outerHTML));
    assert.deepEqual(buttons.filter(b => !LOOKING.test(b) && !['Voir sur le plan', 'Exporter', 'Tous les documents', 'BC-' + new Date().getFullYear() + '-00001', 'Fournisseur Test'].includes(b) && !b.startsWith('A01-')), [], path);
  };
  for (const [path, text] of [['/', 'Commandes à approuver'], ['/caisse', 'Patron, ouverte le'], ['/ventes', 'Client Test'], ['/ventes?onglet=devis', 'Client de passage'], ['/ventes/vente-0001', 'Montants'], ['/articles', 'Marteau'], ['/articles/1', 'Coût moyen HT'],
    ['/achats', 'À approuver'], ['/achats?onglet=documents', 'documents récents'], ['/achats/documents/1', 'Totaux du papier'], ['/achats?onglet=reappro', 'Marteau'], ['/achats?onglet=fournisseurs', 'Nous lui devons'], ['/stock', 'Comptage en cours'], ['/stock?onglet=valider', 'Aucun écart signalé'],
    ['/plan', 'Occupé'], ['/clients', 'Client Test'], ['/clients/1', 'Reste à payer'], ['/showroom', 'dans le showroom'], ['/showroom?onglet=affiches', 'Entrée'], ['/rapports', 'Marge brute HT'], ['/rapports?onglet=cheques', 'À régler'],
    ['/reglages', 'Règles'], ['/reglages?onglet=equipe', 'Utilisateurs'], ['/reglages?onglet=journal', 'Connexion, hors du magasin'],
    // Addresses of what stays at the shop lead to something that can be read.
    ['/vente', 'Bonjour Patron'], ['/impression', 'Bonjour Patron'], ['/stock?onglet=transfert', 'Comptage en cours'], ['/reglages?onglet=stock', 'Règles'], ['/showroom?onglet=reglages', 'dans le showroom']] as const) await look(path, text);

  await page.goto(`${base}/achats?onglet=fournisseurs`);
  await page.getByRole('button', { name: 'Fournisseur Test' }).click();
  await page.getByRole('dialog').getByText('Réception').waitFor();
  assert.equal(await page.getByRole('dialog').getByRole('button').count(), 1);
  await page.goto(`${base}/achats`);
  await page.getByRole('button', { name: /^BC-/ }).click();
  await page.getByRole('dialog').getByText('Marteau').waitFor();
  assert.equal(await page.getByRole('dialog').getByRole('button').count(), 1);

  // A lost phone holds no copy of the prices and customers.
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(async () => {
    const kept = Object.keys(localStorage);
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((done, failed) => { const r = indexedDB.open(name!); r.onsuccess = () => done(r.result); r.onerror = failed; });
      for (const store of db.objectStoreNames) kept.push(...await new Promise<string[]>(done => { const r = db.transaction(store).objectStore(store).getAllKeys(); r.onsuccess = () => done(r.result.map(String)); }));
      db.close();
    }
    return kept;
  }), []);
  assert.deepEqual(wrong, []);
});
