/** The built application in a real browser: run `npm run build` first. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { after, before, describe, test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import { chromium, type Browser, type Page } from 'playwright';
import { folder, freePort, start } from '../server.ts';
import { barcodeVideo } from './camera.ts';

let browser: Browser;
before(async () => {
  assert.ok(existsSync('dist/index.html'), 'Run npm run build first.');
  browser = await chromium.launch();
});
after(() => browser?.close());

const account = { username: 'patron', password: 'motdepasse' };
/** A shop with one article, an open till, and the counter on screen. */
async function shop(t: TestContext, viewport = { width: 1280, height: 800 }) {
  const dir = folder(t), port = await freePort();
  const server = await start(t, dir, port);
  const context = await browser.newContext({ viewport, locale: 'fr-FR' });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {
    if (!t.passed) { mkdirSync('test-results', { recursive: true }); await page.screenshot({ path: `test-results/${t.name.replace(/\W+/g, '-')}.png` }).catch(() => {}); }
    await context.close();
  });
  await page.goto(`http://localhost:${port}/`);
  await page.getByLabel('Nom du magasin').fill('Quincaillerie Test');
  await page.getByLabel('Votre nom').fill('Patron');
  await page.getByLabel('Identifiant').fill(account.username);
  await page.getByLabel('Mot de passe').fill(account.password);
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await page.getByRole('heading', { name: 'Bonjour Patron' }).waitFor();
  await server.post('/login', account);
  await server.post('/products', { name: 'Marteau', baseUnit: 'pièce', price: 18_500, vatRate: 19, minStock: 0, maxStock: 0, units: [], barcodes: [{ code: '6191234567890' }] });
  await server.post('/cash/open', { opening: 0 });
  await page.goto(`http://localhost:${port}/vente`);
  return { dir, port, server, page, errors };
}
async function sell(page: Page) {
  // What a barcode scanner does: types the code, then Enter.
  await page.keyboard.type('6191234567890');
  await page.keyboard.press('Enter');
  await page.keyboard.press('F9');
  await page.getByRole('button', { name: 'Valider le paiement' }).click();
}
const sales = async (server: Awaited<ReturnType<typeof start>>) => (await server.get('/sales')) as { offline: number; total: number }[];

describe('shop', { concurrency: 3 }, () => {
test('scan, pay, and the stock on screen follows without loading the page again', async t => {
  const { page, server, errors } = await shop(t);
  await page.getByText('Stock épuisé').waitFor();
  await sell(page);
  await page.getByRole('heading', { name: 'Vente enregistrée' }).waitFor();
  await page.getByRole('button', { name: 'Client suivant' }).click();
  assert.deepEqual((await sales(server)).map(s => [s.total, s.offline]), [[18_500, 0]]);
  // A delivery made on another device shows here after the next change.
  await server.post('/suppliers', { name: 'Fournisseur' });
  await server.post('/receipts', { id: 'livraison-1', supplierId: 1, lines: [{ productId: 1, unitId: null, qty: 11_000, unitCost: 10_000, locationId: 1 }] });
  await sell(page);
  await page.getByRole('button', { name: 'Client suivant' }).click();
  await page.locator('.results').getByText('9 pièces').waitFor();
  assert.deepEqual(errors, []);
});

test('the counter keeps selling while the main PC is off, even after the page is loaded again', async t => {
  const { page, server, port, dir, errors } = await shop(t);
  await page.locator('.results').getByText('Marteau').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.locator('.results').getByText('Marteau').waitFor();
  await server.kill();
  await sell(page);
  await page.getByRole('heading', { name: 'Vente gardée sur cet appareil' }).waitFor();
  await page.reload();
  await page.locator('.results').getByText('Marteau').waitFor();
  await sell(page);
  await page.getByRole('heading', { name: 'Vente gardée sur cet appareil' }).waitFor();
  await page.getByRole('button', { name: 'Client suivant' }).click();
  await page.getByText("2 ventes en attente d'envoi").waitFor();

  const again = await start(t, dir, port);
  await page.getByText("en attente d'envoi").waitFor({ state: 'detached', timeout: 30_000 });
  await again.post('/login', account);
  assert.deepEqual((await sales(again)).map(s => [s.total, s.offline]), [[18_500, 1], [18_500, 1]]);
  assert.deepEqual(errors, []);
});

test('every screen opens on a phone without an error or sideways scrolling', async t => {
  const { page, port, errors } = await shop(t, { width: 390, height: 844 });
  for (const path of ['/', '/vente', '/caisse', '/ventes', '/articles', '/articles/1', '/articles/import', '/achats', '/stock', '/plan', '/clients', '/impression', '/impression?papier=tout', '/showroom', '/showroom?onglet=carreaux', '/showroom?onglet=affiches', '/showroom?onglet=reglages', '/rapports', '/reglages']) {
    await page.goto(`http://localhost:${port}${path}`, { waitUntil: 'load' });
    await page.locator('main h1, .pos').first().waitFor();
    assert.ok(await page.locator('main').innerText(), path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, `${path} is ${overflow}px too wide`);
  }
  assert.deepEqual(errors, []);
});

test('on a phone, the amounts of a table stay on screen, each with its name', async t => {
  const { page, port } = await shop(t, { width: 360, height: 640 });
  await page.goto(`http://localhost:${port}/articles`);
  const price = page.locator('td', { hasText: '18,500 DT' }), box = (await price.boundingBox())!;
  assert.ok(box.x >= 0 && box.x + box.width <= 360, 'the price is not off the side');
  assert.equal(await page.locator('tbody tr').first().locator('td[data-label=Stock]').count(), 1);
  await page.goto(`http://localhost:${port}/plan`);
  const [ink, ground] = await page.getByRole('button', { name: '2D', exact: true }).evaluate(b => [getComputedStyle(b).color, getComputedStyle(b).backgroundColor]);
  assert.notEqual(ink, ground, 'the pressed button can be read');
});

test('a phone scans with its camera, and the PC prints the ticket and the invoice', async t => {
  const dir = folder(t), port = await freePort(), securePort = await freePort();
  const server = await start(t, dir, port, securePort);
  await server.post('/setup', { ...account, name: 'Patron', shopName: 'Quincaillerie Test' });
  await server.post('/products', { name: 'Marteau', baseUnit: 'pièce', price: 18_500, vatRate: 19, minStock: 0, maxStock: 0, units: [], barcodes: [{ code: '6191234567897' }] });
  await server.post('/customers', { name: 'Client Test', kind: 'individual' });
  await server.post('/cash/open', { opening: 0 });
  const signIn = async (page: Page, url: string) => {
    page.setDefaultTimeout(15_000);
    await page.goto(url);
    await page.getByLabel('Identifiant').fill(account.username);
    await page.getByLabel('Mot de passe').fill(account.password);
    await page.getByRole('button', { name: 'Se connecter' }).click();
  };

  // The PC. Its print window is replaced by a list of what would be on the paper.
  const pc = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
  t.after(() => pc.context().close());
  await pc.addInitScript(() => {
    const papers: string[] = [];
    Object.assign(window, { papers, print: () => { const paper = document.querySelector('.paper')!; papers.push((paper.querySelector('svg.logo') ? '[SHF] ' : '') + paper.textContent!); window.dispatchEvent(new Event('afterprint')); } });
  });
  const papers = () => pc.evaluate(() => (window as unknown as { papers: string[] }).papers);
  await signIn(pc, `http://localhost:${port}/impression?papier=tickets`);
  await pc.getByText('Prêt.').waitFor();

  const camera = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${barcodeVideo(dir, '6191234567897')}`] });
  t.after(() => camera.close());
  const phone = await (await camera.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'fr-FR', ignoreHTTPSErrors: true })).newPage();
  const errors: string[] = [];
  phone.on('pageerror', e => errors.push(e.message));
  t.after(async () => { if (!t.passed) { mkdirSync('test-results', { recursive: true }); await phone.screenshot({ path: 'test-results/phone.png' }).catch(() => {}); } });
  await signIn(phone, `https://localhost:${securePort}/vente`);
  await phone.getByRole('button', { name: 'Scanner', exact: true }).tap();
  await phone.getByText('Marteau : 1 pièce dans le panier').waitFor();
  await phone.waitForTimeout(2500); // the code stays in front of the camera
  assert.equal(await phone.getByText('Marteau : 1 pièce dans le panier').count(), 1, 'counted once');
  if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/scan.png` });
  await phone.getByRole('button', { name: 'Terminer' }).tap();

  await phone.getByRole('button', { name: /^Panier/ }).tap();
  await phone.getByRole('button', { name: /^Encaisser/ }).tap();
  await phone.getByRole('button', { name: 'Valider le paiement' }).tap();
  await phone.getByRole('button', { name: 'Imprimer le ticket' }).tap();
  await phone.getByText("Ticket envoyé à l'imprimante").waitFor();
  await pc.getByText(/^Ticket T-/).waitFor();
  assert.match((await papers())[0]!, /^\[SHF\] Quincaillerie Test.*Marteau.*18,500/s);
  assert.equal((await papers()).length, 1);

  // An invoice waits for a page that prints invoices.
  await server.post('/sales', { id: 'facture-1', docType: 'invoice', customerId: 1, lines: [{ productId: 1, qty: 2000, unitPrice: 18_500 }], payments: [{ method: 'cash', amount: 37_000 }] });
  await phone.goto(`https://localhost:${securePort}/ventes/facture-1`);
  await phone.getByRole('button', { name: 'Imprimer la facture' }).tap();
  await phone.getByText('En attente.').waitFor();
  await pc.goto(`http://localhost:${port}/impression?papier=factures`);
  await pc.getByText(/^Facture F-/).waitFor();
  assert.match((await papers())[0]!, /^\[SHF\] .*Facture.*Client Test.*TVA 19 %.*37,000/s);
  assert.deepEqual(errors, []);
});

/** Offline, with the counter open: the sales kept in the storage of the browser. */
const kept = (page: Page) => page.evaluate(() => new Promise<number>((yes, no) => {
  const r = indexedDB.open('rackwell-ventes', 1);
  r.onsuccess = () => { const n = r.result.transaction('ventes').objectStore('ventes').count(); n.onsuccess = () => { r.result.close(); yes(n.result); }; };
  r.onerror = () => no(r.error);
}));
const total = async (server: Awaited<ReturnType<typeof start>>) => (await sales(server)).reduce((a, s) => a + s.total, 0);

test('two tabs sell while the main PC is off: both sales arrive, once, with their own hour', async t => {
  const { page, server, port, dir, errors } = await shop(t);
  const second = await page.context().newPage();
  second.on('pageerror', e => errors.push(e.message));
  await second.goto(`http://localhost:${port}/vente`);
  await page.locator('.results').getByText('Marteau').waitFor();
  await second.locator('.results').getByText('Marteau').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await server.kill();
  for (const tab of [page, second]) { await tab.bringToFront(); await sell(tab); await tab.getByRole('heading', { name: 'Vente gardée sur cet appareil' }).waitFor(); }
  assert.equal(await kept(page), 2);
  await page.getByText("2 ventes en attente d'envoi").waitFor(); // the first tab learns about the sale of the second
  await second.close();
  await page.reload();
  await page.getByText("2 ventes en attente d'envoi").waitFor();
  const soldBefore = Date.now();
  await new Promise(r => setTimeout(r, 1500));

  const again = await start(t, dir, port);
  const third = await page.context().newPage(); // two tabs send at the same time
  await third.goto(`http://localhost:${port}/vente`);
  for (const tab of [page, third]) await tab.getByText("en attente d'envoi").waitFor({ state: 'detached', timeout: 30_000 });
  await again.post('/login', account);
  assert.equal((await sales(again)).length, 2);
  assert.equal(await total(again), 37_000);
  assert.equal((await again.get('/products'))[0].qty, -2000);
  assert.equal((await again.get('/cash')).session.movements.length, 2);
  for (const s of await again.get('/sales')) assert.ok(Date.parse(s.at) < soldBefore + 1000, `${s.at} is the hour of the sale, not of its sending`);
  assert.equal(await kept(page), 0);
  assert.deepEqual(errors, []);
});

test('an answer that is lost does not make a second sale', async t => {
  const { page, server, errors } = await shop(t);
  await page.locator('.results').getByText('Marteau').waitFor();
  await page.route('**/api/sales', async route => { if (route.request().method() === 'POST') await route.fetch(); await route.abort(); });
  await sell(page);
  await page.getByRole('heading', { name: 'Vente gardée sur cet appareil' }).waitFor();
  await page.unroute('**/api/sales');
  await page.getByText("en attente d'envoi").waitFor({ state: 'detached', timeout: 30_000 });
  assert.deepEqual((await sales(server)).map(s => s.total), [18_500]);
  assert.deepEqual(errors, []);
});

test('a browser stopped in the middle of a sale neither loses it nor offers it again', async t => {
  const { page, server } = await shop(t);
  await page.locator('.results').getByText('Marteau').waitFor();
  await page.route('**/api/sales', () => {}); // never answers, and never reaches the server
  await sell(page);
  await page.waitForFunction(() => sessionStorage.getItem('sending'));
  await page.reload(); // before unroute, which would let the held request reach the server
  await page.unroute('**/api/sales');
  await page.getByText('Panier vide').waitFor();
  assert.equal(await kept(page), 1);
  await page.waitForFunction(() => document.querySelector('.banner') === null, null, { timeout: 5000 });
  for (let i = 0; i < 40 && !(await sales(server)).length; i++) await new Promise(r => setTimeout(r, 1000));
  assert.equal(await total(server), 18_500);
});

test('without storage, a sale is refused while the server is off, and the basket stays', async t => {
  const { page, server, port, dir } = await shop(t);
  await page.addInitScript(() => { const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (name, version) { if (name === 'rackwell-ventes') throw new DOMException('Quota', 'QuotaExceededError'); return open.call(this, name, version); }; });
  await page.goto(`http://localhost:${port}/vente`);
  await page.locator('.results').getByText('Marteau').waitFor();
  await sell(page); // the server answers: no storage needed
  await page.getByRole('heading', { name: 'Vente enregistrée' }).waitFor();
  await page.getByRole('button', { name: 'Client suivant' }).click();
  await server.kill();
  await sell(page);
  await page.getByText('Vente non enregistrée').waitFor();
  await page.getByRole('button', { name: 'Valider le paiement' }).waitFor();
  const again = await start(t, dir, port);
  await page.getByRole('button', { name: 'Valider le paiement' }).click();
  await page.getByRole('heading', { name: 'Vente enregistrée' }).waitFor();
  await again.post('/login', account);
  assert.equal(await total(again), 37_000);
});

test('a basket on hold taken on two devices is paid once, also after the page is loaded again', async t => {
  const { page, server, port, errors } = await shop(t);
  await page.locator('.results').getByText('Marteau').waitFor();
  await page.keyboard.type('6191234567890');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Mettre en attente' }).click();
  await page.getByText('Panier vide').waitFor();
  const second = await page.context().newPage();
  await second.goto(`http://localhost:${port}/vente`);
  for (const tab of [page, second]) {
    await tab.getByRole('button', { name: /En attente/ }).click();
    await tab.getByRole('button', { name: 'Reprendre' }).click();
    await tab.locator('.cart-lines').getByText('Marteau').waitFor();
  }
  await second.reload(); // the basket still knows where it came from
  await second.locator('.cart-lines').getByText('Marteau').waitFor();
  const pay = async (tab: Page) => { await tab.bringToFront(); await tab.getByRole('button', { name: 'Encaisser (F9)' }).click(); await tab.getByRole('button', { name: 'Valider le paiement' }).click(); };
  await pay(page);
  await page.getByRole('heading', { name: 'Vente enregistrée' }).waitFor();
  await pay(second);
  await second.getByText(/Ce panier a déjà été encaissé : T-/).waitFor();
  assert.equal((await sales(server)).length, 1);
  assert.deepEqual(errors, []);
});

test('a quote never becomes a sale at another price without a choice', async t => {
  const { page, server, port, errors } = await shop(t);
  const shot = async (name: string) => { if (process.env.SHOTS) { mkdirSync(process.env.SHOTS, { recursive: true }); await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); } };
  const price = async (p: number) => { const { id, name, baseUnit, vatRate, barcodes } = (await server.get('/products'))[0]; await server.post('/products', { id, name, baseUnit, price: p, vatRate, minStock: 0, maxStock: 0, units: [], barcodes }); };
  page.on('dialog', d => void d.accept());
  const total = (text: string) => page.locator('.cart-total').getByText(text).waitFor();
  const drafts = async () => (await server.get('/drafts') as { number: string; total: number }[]).map(d => d.total);
  await page.evaluate(() => { window.print = () => window.dispatchEvent(new Event('afterprint')); });
  await page.locator('.results').getByText('Marteau').click();
  await total('18,500');
  // The price changes on another device while the basket is on the screen: the quote is refused, then made at the new price.
  await price(20_000);
  await page.getByRole('button', { name: 'Faire un devis' }).click();
  await page.getByText("Aucun devis n'est enregistré").waitFor();
  assert.deepEqual(await drafts(), []);
  await total('20,000');
  await page.getByRole('button', { name: 'Faire un devis' }).click();
  await page.getByText('Panier vide').waitFor();
  assert.deepEqual(await drafts(), [20_000]);

  // And again after the quote, on another device, so this screen still has the old price.
  const convert = async () => { await page.goto(`http://localhost:${port}/ventes?onglet=devis`); await page.getByRole('button', { name: 'Transformer en vente' }).click(); };
  await convert();
  await total('20,000');
  assert.equal(await page.getByRole('dialog').count(), 0, 'the same price asks nothing');
  await page.locator('.origin').getByText('20,000').waitFor();
  await page.getByRole('button', { name: 'Vider le panier' }).click();
  await page.getByRole('link', { name: 'Ventes', exact: true }).first().click();
  await page.getByRole('tab', { name: 'Devis' }).click();
  await price(25_000);
  await page.getByRole('button', { name: 'Transformer en vente' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('+5,000').waitFor();
  await dialog.getByText('Prix : 20,000 DT avant, 25,000 DT maintenant').waitFor();
  await shot('devis-prix-change');
  assert.equal(await page.locator('.cart-lines li').count(), 0, 'nothing is in the basket before the choice');
  await dialog.getByRole('button', { name: 'Annuler' }).click();
  await page.waitForURL(/\/ventes\?onglet=devis$/);
  assert.deepEqual(await drafts(), [20_000], 'the quote is untouched');
  await page.getByRole('button', { name: 'Transformer en vente' }).click();
  await dialog.getByRole('button', { name: 'Continuer à 25,000 DT' }).click();
  await total('25,000');
  await page.locator('.origin').getByText('écart +5,000').waitFor();
  await shot('devis-panier');

  await page.getByRole('button', { name: 'Vider le panier' }).click();

  // A discount belongs to the price it was given on.
  const { id: discounted } = await server.post('/drafts', { id: 'remise-1', kind: 'quote', customerId: null, total: 24_000, cart: [{ key: 'r', productId: 1, unitId: null, label: 'Marteau', qty: 1000, price: 24_000, was: { price: 24_000, unit: 'pièce', factor: 1000, list: 25_000 } }] });
  const row = () => page.locator('tr', { hasText: '24,000 DT' }).getByRole('button', { name: 'Transformer en vente' });
  assert.ok(discounted);
  await page.goto(`http://localhost:${port}/ventes?onglet=devis`);
  await row().click();
  await total('24,000');
  await price(30_000);
  await page.goto(`http://localhost:${port}/ventes?onglet=devis`);
  await row().click(); // the page asks before it replaces a basket
  await dialog.getByText('Une remise avait été accordée').waitFor();
  await dialog.getByRole('button', { name: 'Continuer à 30,000 DT' }).click();
  await total('30,000');
  assert.deepEqual(errors, []);
});

test('the invoice template is set in the settings, then printed on invoices and quotes without losing what is required', async t => {
  const { page, server, port, errors } = await shop(t);
  await server.post('/settings', { shopName: 'Quincaillerie Test', address: 'Adresse exemple', taxId: '1234567/A', stampDuty: 1000, maxDiscount: 0, adjustmentLimit: 0, vatRate: 19 });
  const { id: customerId } = await server.post('/customers', { name: 'Client exemple', kind: 'individual' });
  const [hammer] = await server.get('/products');
  const invoice = (id: string) => server.post('/sales', { id, docType: 'invoice', customerId, project: '', offline: false, lines: [{ productId: hammer.id, unitId: null, qty: 1000, unitPrice: 18_500 }], payments: [{ method: 'cash', amount: 19_500, reference: '', dueDate: null }] });
  await invoice('avant-le-modele');
  await page.goto(`http://localhost:${port}/reglages?onglet=facture`);
  const preview = page.locator('.preview');
  await preview.getByText('Prix TTC').waitFor();
  await page.getByLabel('Logo').selectOption('center');
  const [sheet, mark] = [(await preview.boundingBox())!, (await preview.locator('.logo').boundingBox())!];
  assert.ok(Math.abs(sheet.x + sheet.width / 2 - mark.x - mark.width / 2) < 2);
  await page.getByLabel('Logo').selectOption('none');
  await page.getByLabel('Prix des lignes').selectOption('ht');
  await page.getByLabel("Sous l'adresse du magasin").fill('RC : B000000');
  await page.getByLabel('En bas des factures').fill('Payable à 30 jours');
  await page.getByLabel('En bas des devis').fill('Devis gratuit');
  await preview.getByText('Payable à 30 jours').waitFor();
  assert.equal(await preview.locator('.logo').count(), 0);
  await page.getByLabel("Papier de l'aperçu").selectOption('Devis');
  await preview.getByText('Devis gratuit').waitFor();
  assert.equal(await preview.getByText('Payable à 30 jours').count(), 0);
  await page.getByLabel('Couleur des titres').fill('#ffee00');
  assert.ok(await page.getByRole('button', { name: 'Enregistrer le modèle' }).isDisabled());
  await page.getByLabel('Couleur des titres').fill('#0a5c7a');
  await page.getByRole('button', { name: 'Enregistrer le modèle' }).click();
  await page.getByText('Modèle enregistré').waitFor();
  await invoice('apres-le-modele');
  const paper = async (id: string) => {
    await page.goto(`http://localhost:${port}/ventes/${id}`);
    await page.evaluate(() => { window.print = () => {}; });
    await page.getByRole('button', { name: 'Imprimer la facture' }).click();
    return (await page.locator('.paper').textContent())!.replace(/\s/g, ' ');
  };
  const after = await paper('apres-le-modele');
  for (const x of ['Quincaillerie Test', 'Adresse exemple', 'MF : 1234567/A', 'RC : B000000', 'Client exemple', 'Prix HT', '15,546', 'TVA 19 %', '2,954 DT', 'Timbre fiscal', '19,500 DT', 'Payable à 30 jours']) assert.ok(after.includes(x), `${x} in ${after}`);
  const before = await paper('avant-le-modele');
  assert.ok(before.includes('Prix TTC') && !before.includes('Payable'), before);
  // The tax number does not go without a question.
  await page.goto(`http://localhost:${port}/reglages`);
  await page.getByLabel('Matricule fiscal').fill('');
  const asked = page.waitForEvent('dialog').then(async d => { const m = d.message(); await d.dismiss(); return m; });
  await page.getByRole('button', { name: 'Enregistrer les réglages' }).click();
  assert.match(await asked, /le matricule fiscal/);
  assert.equal((await server.get('/me')).settings.taxId, '1234567/A');
  assert.deepEqual(errors, []);
});

test('a label shows the price of the unit that its code sells, and a shared code is refused', async t => {
  const { page, server, port, dir, errors } = await shop(t);
  const vis = { name: 'Vis', baseUnit: 'pièce', price: 100, vatRate: 19, minStock: 0, maxStock: 0, units: [{ name: 'boîte', factor: 200_000, price: 15_000 }, { name: 'sachet', factor: 50_000 }], barcodes: [{ code: '6190000000017', unitName: 'boîte' }] };
  const { id, sku } = await server.post('/products', vis);
  await page.goto(`http://localhost:${port}/articles/${id}`);
  await page.evaluate(() => { window.print = () => {}; });
  const label = async (unit: string) => { await page.getByRole('button', { name: 'Imprimer des étiquettes' }).click(); await page.getByLabel('Vendu par').selectOption({ label: unit }); };
  await label('sachet');
  await page.getByText("Cette unité n'a pas de code-barres").waitFor();
  assert.ok(await page.getByRole('button', { name: 'Imprimer', exact: true }).isDisabled());
  await page.getByRole('button', { name: 'Annuler' }).click();
  for (const [unit, code, price] of [['pièce', sku, '0,100'], ['boîte', '6190000000017', '15,000']] as const) {
    await label(unit);
    await page.getByRole('button', { name: 'Imprimer', exact: true }).click();
    const tag = await page.locator('.paper .tag').textContent();
    assert.ok(tag!.includes(code) && tag!.includes(unit) && tag!.includes(price), tag!);
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    // The counter asks the same price for that code.
    await page.goto(`http://localhost:${port}/vente`);
    await page.locator('.results').getByText('Vis').waitFor();
    await page.keyboard.type(code);
    await page.keyboard.press('Enter');
    await page.locator('.cart-total').getByText(price).waitFor();
    await page.getByRole('button', { name: 'Vider le panier' }).click();
    await page.goto(`http://localhost:${port}/articles/${id}`);
    await page.evaluate(() => { window.print = () => {}; });
  }
  // A conflict from before the rule existed.
  const db = new Database(`${dir}/rackwell.db`);
  db.prepare('INSERT INTO barcodes VALUES (?, 1, NULL)').run(sku);
  db.prepare('UPDATE products SET brand = ? WHERE id = 1').run('x');
  db.close();
  await page.goto(`http://localhost:${port}/vente`);
  await page.locator('.results').getByText('Vis').waitFor();
  await page.keyboard.type(sku);
  await page.keyboard.press('Enter');
  await page.getByText('Ce code désigne plusieurs articles').waitFor();
  await page.getByText('Panier vide').waitFor();
  await page.goto(`http://localhost:${port}/`);
  await page.getByText('Codes utilisés par plusieurs articles').click();
  await page.locator('tbody').getByText('Marteau').waitFor();
  assert.equal(await page.locator('tbody tr').count(), 2);
  assert.deepEqual(errors, []);
});

test('a price changed on another device reaches the open counter, even between the last look and the payment', async t => {
  const { page, server, errors } = await shop(t);
  const [hammer] = await server.get('/products');
  await page.getByText('Stock épuisé').waitFor();
  const price = (v: number) => server.post('/products', { ...hammer, price: v });
  await page.keyboard.type('6191234567890');
  await page.keyboard.press('Enter');
  await page.locator('.cart-total').getByText('18,500').waitFor();
  await price(10_000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus'))); // coming back to the window
  await page.getByText('a changé').waitFor();
  await page.locator('.cart-total').getByText('10,000').waitFor();

  await price(12_000); // and again just before the customer pays
  await page.keyboard.press('F9');
  await page.getByRole('button', { name: 'Valider le paiement' }).click();
  await page.getByText('Vérifiez le panier').waitFor();
  assert.equal((await sales(server)).length, 0);
  await page.getByRole('dialog').locator('.due').getByText('12,000').waitFor();
  await page.getByRole('button', { name: 'Valider le paiement' }).click();
  await page.getByRole('heading', { name: 'Vente enregistrée' }).waitFor();
  assert.deepEqual((await sales(server)).map(s => s.total), [12_000]);
  assert.deepEqual(errors, []);
});

test('the administrator corrects a payment typed ten times too high', async t => {
  const { page, server, port, errors } = await shop(t);
  await server.post('/customers', { name: 'Client Test', kind: 'individual', opening: 900_000 });
  await server.post('/customers/pay', { id: 'paiement-1', customerId: 1, method: 'cash', amount: 500_000 });
  await page.goto(`http://localhost:${port}/clients/1`);
  await page.getByRole('row', { name: /Paiement/ }).getByRole('button', { name: 'Corriger' }).click();
  await page.getByLabel('Montant juste').fill('50');
  await page.getByLabel('Motif').fill('Zéro en trop');
  await page.getByRole('button', { name: 'Enregistrer la correction' }).click();
  await page.getByRole('row', { name: /Correction.*Zéro en trop/ }).waitFor();
  await page.locator('.stats').getByText('850,000').waitFor();
  await page.goto(`http://localhost:${port}/caisse`);
  await page.getByRole('row', { name: /Correction.*-450,000/ }).waitFor();
  await page.goto(`http://localhost:${port}/reglages?onglet=journal`);
  await page.getByText(/500,000.*50,000.*Motif : Zéro en trop/).waitFor();
  assert.deepEqual(errors, []);
});

test('an employee receives too much, the administrator approves; then a return shows where to put the goods', async t => {
  const { page, server, port, errors } = await shop(t);
  await server.post('/users', { name: 'Vendeur', username: 'vendeur', password: 'motdepasse', roleId: 2, active: true });
  await server.post('/suppliers', { name: 'Fournisseur' });
  await server.post('/orders', { id: 'commande-1', supplierId: 1, lines: [{ productId: 1, unitId: null, qty: 10_000, unitCost: 9_000 }] });
  await server.post('/orders/1/status', { status: 'approved' });
  const context = await browser.newContext({ locale: 'fr-FR' });
  t.after(() => context.close());
  const clerk = await context.newPage();
  clerk.setDefaultTimeout(15_000);
  clerk.on('pageerror', e => errors.push(e.message));
  await clerk.goto(`http://localhost:${port}/achats`);
  await clerk.getByLabel('Identifiant').fill('vendeur');
  await clerk.getByLabel('Mot de passe').fill('motdepasse');
  await clerk.getByRole('button', { name: 'Se connecter' }).click();
  await clerk.getByRole('button', { name: /^BC-/ }).click();
  await clerk.getByRole('button', { name: 'Réceptionner', exact: true }).click();
  await clerk.getByLabel('Quantité').fill('12');
  await clerk.getByText("attendra l'accord de l'administrateur").waitFor();
  await clerk.getByRole('combobox', { name: 'Emplacement' }).fill('MAG');
  await clerk.getByRole('option', { name: 'MAGASIN' }).click();
  await clerk.getByRole('button', { name: 'Enregistrer la réception' }).click();
  await clerk.getByRole('heading', { name: 'Réception à valider' }).waitFor();
  assert.equal((await server.get('/products'))[0].qty, 0);

  await page.goto(`http://localhost:${port}/`);
  await page.getByText('Réceptions à valider').click();
  await page.getByText(/12\spièces pour 10\spièces/).waitFor();
  await page.getByRole('button', { name: 'Valider la réception' }).click();
  await page.getByText('Reçue', { exact: true }).waitFor();
  assert.equal((await server.get('/products'))[0].qty, 12_000);

  await server.post('/sales', { id: 'vente-retour', docType: 'ticket', lines: [{ productId: 1, qty: 2000, unitPrice: 18_500 }], payments: [{ method: 'cash', amount: 37_000 }] });
  await page.goto(`http://localhost:${port}/ventes/vente-retour`);
  await page.getByRole('button', { name: 'Faire un retour' }).click();
  await page.getByLabel('Quantité reprise de Marteau').fill('1');
  await page.getByRole('dialog').getByText('MAGASIN').waitFor();
  await page.getByRole('button', { name: /^Rembourser/ }).click();
  await page.getByText('Repris : 1').waitFor();
  assert.equal((await server.get('/products'))[0].qty, 11_000);
  assert.deepEqual(errors, []);
});
});
