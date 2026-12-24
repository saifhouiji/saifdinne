/** From an invented paper, photographed at an angle, to stock: the real reader and the built application. Run `npm run build` first. */
import assert from 'node:assert/strict';
import { readBarcodes, prepareZXingModule } from 'zxing-wasm/reader';
import { mkdirSync, readFileSync } from 'node:fs';
import { after, before, test, type TestContext } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { folder, freePort, start } from '../server.ts';
import { delivery, letter, ownQuote, photograph, supplierQuote, type Paper } from './papers.ts';

let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser?.close());
const account = { username: 'patron', password: 'motdepasse' };

async function shop(t: TestContext, viewport: { width: number; height: number }) {
  const port = await freePort(), server = await start(t, folder(t), port);
  await server.post('/setup', { ...account, name: 'Patron', shopName: 'Quincaillerie Test' });
  await server.post('/settings', { shopName: 'Quincaillerie Test', phone: '70 000 333', stampDuty: 0, maxDiscount: 0, adjustmentLimit: 0, vatRate: 19 });
  await server.post('/suppliers', { name: 'Fournisseur Imaginaire Nord', phone: '70000111' });
  const context = await browser.newContext({ viewport, locale: 'fr-FR' }), page = await context.newPage(), errors: string[] = [];
  page.setDefaultTimeout(15_000);
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {
    if (!t.passed) { mkdirSync('test-results', { recursive: true }); await page.screenshot({ path: `test-results/${t.name.replace(/\W+/g, '-')}.png`, fullPage: true }).catch(() => {}); }
    await context.close();
  });
  await page.goto(`http://localhost:${port}/achats`);
  await page.getByLabel('Identifiant').fill(account.username);
  await page.getByLabel('Mot de passe').fill(account.password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  const shoot = async (paper: Paper) => {
    await page.goto(`http://localhost:${port}/achats?onglet=documents`);
    await page.getByRole('button', { name: 'Photographier un document' }).waitFor();
    await page.locator('input[type=file]').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: await photograph(browser, paper) });
    await page.getByRole('heading', { name: `Lignes (${paper.rows.length})` }).waitFor({ timeout: 90_000 });
  };
  /** What the page says about the totals, so that a failure tells what was read. */
  const verdict = async () => (await page.locator('.sheet', { hasText: 'Totaux du papier' }).locator('p').allInnerTexts()).join(' ');
  return { page, server, errors, shoot, verdict };
}

test('a photographed delivery note is read, checked, counted and enters stock once', async t => {
  const { page, server, errors, shoot, verdict } = await shop(t, { width: 390, height: 844 });
  await server.post('/products', { name: 'Évier inox A 100/50', baseUnit: 'pièce', price: 200_000, vatRate: 19, minStock: 0, maxStock: 0, defaultLocationId: 1, units: [], barcodes: [] });
  await shoot(delivery);
  assert.equal(await verdict(), 'Les lignes, la TVA et les totaux concordent.');
  assert.equal(await page.getByLabel('Type de document').inputValue(), 'delivery');
  assert.equal(await page.getByLabel('Numéro du document').inputValue(), 'BL7001');
  assert.equal(await page.getByLabel(/^Fournisseur/).inputValue(), '1');
  const submit = page.getByRole('button', { name: "Valider l'entrée en stock" });
  assert.ok(await submit.isDisabled());

  const line = (n: number) => page.getByRole('group', { name: `Ligne ${n}` });
  await line(1).getByRole('button', { name: 'Évier inox A 100/50' }).click();
  for (const n of [2, 3, 4]) {
    await line(n).getByRole('button', { name: "Créer l'article" }).click();
    await page.getByRole('dialog').getByRole('button', { name: "Créer l'article" }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await line(n).getByRole('combobox', { name: 'Emplacement' }).fill('MAG');
    await line(n).getByRole('option', { name: 'MAGASIN' }).click();
  }
  await page.getByRole('button', { name: 'Tout est arrivé' }).click();
  await line(1).getByLabel('Quantité livrée').fill('4');
  await page.getByText('Livré 4 sur 5.').waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/tel.png`, fullPage: true });
  await submit.click();
  await page.locator('.notice.good').getByText(/Entré en stock : BR-/).waitFor();
  const products = await server.post('/login', account).then(() => server.get('/products')) as { name: string; qty: number }[];
  assert.deepEqual(products.map(p => p.qty).sort((a, b) => a - b), [2_000, 4_000, 4_000, 12_000]);

  // The next one from this supplier only has to be counted.
  await shoot({ ...delivery, head: [['B.L. N°', 'BL7002'], ['Date', '21/03/2026'], ['Client', '77']] });
  await page.getByRole('button', { name: 'Tout est arrivé' }).click();
  await submit.click();
  await page.locator('.notice.good').getByText(/Entré en stock : BR-/).waitFor();
  assert.deepEqual(errors, []);
});

test('quotes of a supplier and of the shop are told apart, and neither touches stock', async t => {
  const { page, server, errors, shoot, verdict } = await shop(t, { width: 1280, height: 900 });
  await shoot(supplierQuote);
  assert.equal(await verdict(), 'Les lignes, la TVA et les totaux concordent.');
  assert.equal(await page.getByLabel('Type de document').inputValue(), 'quote');
  await page.getByLabel('Qui a écrit ce document ?').selectOption('supplier');
  await page.getByText("Un devis n'ajoute rien au stock.").waitFor();
  assert.equal(await page.getByRole('button', { name: "Valider l'entrée en stock" }).count(), 0);

  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pc.png`, fullPage: true });
  await shoot(ownQuote);
  assert.equal(await page.getByLabel('Qui a écrit ce document ?').inputValue(), 'own');
  // Some OCR builds read 16 instead of 15. Exercise the explicit correction.
  const correction = page.getByRole('group', { name: 'Ligne 1' }).getByRole('button', { name: /donnent 15.*Corriger/ });
  if (await correction.isVisible()) await correction.click();
  await page.getByRole('button', { name: 'Créer le devis client' }).click();
  await page.locator('.notice.good').getByText(/Devis client créé/).waitFor();
  await server.post('/login', account);
  assert.deepEqual(((await server.get('/drafts')) as { total: number }[]).map(d => d.total), [10_730_000]);
  assert.deepEqual(await server.get('/products'), []);
  assert.deepEqual(errors, []);
});

test('leaving a mobile invoice immediately saves its corrected number', async t => {
  const { page, shoot, server } = await shop(t, { width: 390, height: 844 });
  await shoot({ ...delivery, title: 'FACTURE', head: [['N°', 'FA7035'], ['Date', '14/03/2026'], ['Client', '77']], end: 'Facture' });
  assert.equal(await page.getByLabel('Type de document').inputValue(), 'invoice');
  await page.getByLabel('Numéro du document').fill('FA-7035-REV');
  await page.getByRole('link', { name: 'Tous les documents' }).click();
  await page.getByRole('link', { name: 'Facture FA-7035-REV' }).click();
  assert.equal(await page.getByLabel('Numéro du document').inputValue(), 'FA-7035-REV');
  // An operator can stop at the summary. Only a separate confirmation posts.
  for (const n of [1, 2, 3, 4]) {
    const row = page.getByRole('group', { name: `Ligne ${n}` });
    await row.getByRole('button', { name: "Créer l'article" }).click();
    await page.getByRole('dialog').getByRole('button', { name: "Créer l'article" }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await row.getByRole('combobox', { name: 'Emplacement' }).fill('MAG');
    await row.getByRole('option', { name: 'MAGASIN' }).click();
    await row.getByLabel('TVA (%)').fill('19');
  }
  await page.getByRole('button', { name: 'Tout est arrivé' }).click();
  const confirm = page.getByRole('button', { name: "Valider l'entrée en stock" });
  // Reproduce a missing header value independently of the local OCR build.
  const ttc = page.getByLabel(/^Total TTC/);
  await ttc.fill('');
  await ttc.blur();
  assert.ok(await confirm.isDisabled());
  await page.getByRole('button', { name: 'Vérifier les totaux' }).click();
  await ttc.fill('1424,787');
  await ttc.blur();
  page.once('dialog', dialog => dialog.dismiss());
  await confirm.click();
  await server.post('/login', account);
  const balance = async () => (await server.get('/suppliers') as { balance: number }[])[0]!.balance;
  assert.equal(await balance(), 0);
  page.once('dialog', dialog => dialog.accept());
  await confirm.click();
  await page.locator('.notice.good').getByText(/Entré en stock : BR-/).waitFor();
  assert.equal(await balance(), 1424787);
});

test('two PDF pages stay together in one draft without posting stock', async t => {
  const { page, server, errors } = await shop(t, { width: 390, height: 844 });
  const print = await browser.newPage();
  const doc = await photograph(browser, { ...delivery, title: 'FACTURE', head: [['N°', 'FA7035']], end: 'Facture' });
  await print.setContent(`<style>@page{size:A4;margin:0}body{margin:0}img{width:100%;height:98vh;display:block}div{break-before:page}</style><img src="data:image/jpeg;base64,${doc.toString('base64')}"><div>ANNEXE 2 - Références de livraison</div>`);
  const buffer = await print.pdf({ preferCSSPageSize: true });
  await print.close();
  const choose = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Importer un PDF' }).click();
  await (await choose).setFiles({ name: 'facture.pdf', mimeType: 'application/pdf', buffer });
  await page.getByText('2 page(s) ·').waitFor({ timeout: 35000 });
  await page.getByRole('heading', { name: 'Lignes (4)' }).waitFor({ timeout: 90000 });
  assert.equal(await page.locator('.doc-page').count(), 2);
  assert.equal(await page.getByLabel('Type de document').inputValue(), 'invoice');
  await server.post('/login', account);
  const papers = await server.get('/documents') as { status: string }[];
  assert.deepEqual(papers.map(p => p.status), ['open']);
  assert.deepEqual(await server.get('/products'), []);
  assert.deepEqual(errors, []);
});

test('an invoice whose total differs is accepted only with a reason, and the debt follows the paper', async t => {
  const { page, server, shoot, errors } = await shop(t, { width: 1280, height: 900 });
  await shoot({ ...delivery, title: 'FACTURE', head: [['N°', 'FA7036'], ['Date', '14/03/2026'], ['Client', '77']], rows: delivery.rows.slice(0, 1), totals: [['Total HT', '592,000'], ['Total TVA', '112,480'], ['Total TTC', '704,480']], end: 'Facture' });
  const row = page.getByRole('group', { name: 'Ligne 1' });
  await row.getByRole('button', { name: "Créer l'article" }).click();
  await page.getByRole('dialog').getByRole('button', { name: "Créer l'article" }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await row.getByRole('combobox', { name: 'Emplacement' }).fill('MAG');
  await row.getByRole('option', { name: 'MAGASIN' }).click();
  await page.getByRole('button', { name: 'Tout est arrivé' }).click();
  const confirm = page.getByRole('button', { name: "Valider l'entrée en stock" });
  assert.ok(await confirm.isDisabled());
  await page.getByLabel(/^Pourquoi accepter cet écart/).fill('Remise accordée');
  page.once('dialog', dialog => { assert.match(dialog.message(), /Écart accepté/); return dialog.accept(); });
  await confirm.click();
  await page.locator('.notice.good').getByText(/Entré en stock : BR-/).waitFor();
  await server.post('/login', account);
  assert.equal((await server.get('/suppliers') as { balance: number }[])[0]!.balance, 704_480);
  assert.deepEqual(errors, []);
});

test('when no table is recognised, the text that was read becomes lines with one tap', async t => {
  const { page, errors } = await shop(t, { width: 390, height: 844 });
  await page.getByRole('button', { name: 'Photographier un document' }).waitFor();
  await page.locator('input[type=file]').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: await photograph(browser, letter) });
  await page.getByText(/Texte lu, hors des lignes/).waitFor({ timeout: 90_000 });
  await page.getByRole('button', { name: /^Ajouter aux lignes : Un joint torique/ }).click();
  await page.getByRole('button', { name: /^Ajouter aux lignes : Collier/ }).click();
  const line = page.getByRole('group', { name: 'Ligne 1' });
  assert.match(await line.getByLabel('Nom sur le papier').inputValue(), /^Un joint torique/);
  assert.equal(await page.getByRole('button', { name: /^Ajouter aux lignes : Un joint/ }).count(), 0);
  await line.getByLabel('Quantité', { exact: true }).fill('5');
  await line.getByLabel(/^Prix net/).click();
  assert.equal(await line.getByLabel(/^Prix net/).inputValue(), '2,500');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/texte.png`, fullPage: true });
  assert.deepEqual(errors, []);
});

test('mobile handwritten mode keeps the crop, counts a box, opens the right shelf and prints its own code', async t => {
  const { page, server, errors } = await shop(t, { width: 375, height: 812 });
  await server.post('/racks', { siteId: 1, code: 'V1', name: 'Visserie', x: 10, y: 0, width: 120, height: 150, depth: 60, rotation: 0, bays: 2, levels: 3 });
  await page.getByRole('button', { name: 'Facture manuscrite' }).waitFor();
  // A legible synthetic line exercises real OCR. This is not a handwriting accuracy benchmark.
  const source = await browser.newPage({ viewport: { width: 1400, height: 1600 } });
  await source.setContent('<body style="margin:0;display:grid;align-items:center;font:36px sans-serif"><div style="display:flex;justify-content:space-around"><span>VIS BOIS</span><span>2</span><span>10,000</span><span>20,000</span></div></body>');
  const buffer = await source.screenshot({ type: 'jpeg', quality: 95 });
  await source.close();
  const pick = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Facture manuscrite' }).click();
  await (await pick).setFiles({ name: 'papier.jpg', mimeType: 'image/jpeg', buffer });
  await page.getByRole('heading', { name: 'Lignes (0)' }).waitFor();
  await page.getByLabel(/^Fournisseur/).selectOption('1');
  await page.getByLabel('Numéro du document').fill('M-001');
  await page.getByLabel(/^Total TTC/).fill('23,800');
  await page.getByRole('button', { name: 'Isoler une ligne' }).click();
  const modal = page.getByRole('dialog');
  const response = page.waitForResponse(r => r.url().endsWith('/strip'), { timeout: 50000 });
  await modal.getByRole('button', { name: 'Lire la zone' }).click();
  const result = await response;
  assert.equal(result.status(), 200);
  assert.match((await result.json()).text, /VIS|BOIS/i);
  await modal.getByRole('button', { name: 'Saisir cette ligne à la main' }).click();
  const row = page.getByRole('group', { name: 'Ligne 1' });
  await row.getByLabel('Nom sur le papier').fill('Vis à bois 4×40');
  await row.getByLabel('Quantité', { exact: true }).fill('2');
  await row.getByLabel(/^Prix net/).fill('10');
  await row.getByRole('button', { name: /Calculer le montant/ }).click();
  await row.getByLabel('TVA (%)').fill('19');
  await row.getByRole('button', { name: "Créer l'article" }).click();
  await modal.getByLabel('Le fournisseur compte en boîtes ou lots').check();
  await modal.getByLabel(/^Contenu en/).fill('50');
  await modal.getByLabel(/^Prix de vente/).fill('0,400');
  await modal.getByLabel(/^Code-barres/).fill('6190000000017');
  await modal.getByRole('button', { name: "Créer l'article" }).click();
  await row.getByRole('button', { name: 'Choisir V1-01-N1' }).click();
  await row.getByLabel('Quantité livrée').fill('2');
  await row.getByText(/100\s+pièces/).first().waitFor();
  await page.getByRole('link', { name: 'Tous les documents' }).click();
  await page.getByRole('link', { name: 'Facture M-001' }).click();
  await row.getByAltText('Ligne sur le papier').waitFor();
  assert.equal(await page.locator('.label-list').count(), 0);
  await server.post('/login', account);
  const qty = async () => (await server.get('/products') as { qty: number }[])[0]!.qty;
  assert.equal(await qty(), 0);
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: "Valider l'entrée en stock" }).click();
  await page.getByRole('heading', { name: 'Rangement et étiquettes' }).waitFor();
  assert.equal(await qty(), 100000);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.evaluate(() => { window.print = () => {}; });
  await page.getByLabel('Format des codes').selectOption('qr');
  await page.getByRole('button', { name: 'Imprimer (1)' }).click();
  const tag = page.locator('.paper .tag');
  await tag.locator('img').waitFor({ state: 'attached' });
  assert.match(await tag.textContent() ?? '', /boîte.*20,000.*6190000000017/);
  // Decode the label pixels with the same local reader used by a phone.
  await page.emulateMedia({ media: 'print' });
  await tag.locator('img').evaluate(img => (img as HTMLImageElement).decode());
  const png = await tag.screenshot();
  const wasmBinary = readFileSync(new URL(import.meta.resolve('zxing-wasm/reader/zxing_reader.wasm')));
  await prepareZXingModule({ overrides: { wasmBinary: Uint8Array.from(wasmBinary).buffer }, fireImmediately: true });
  assert.equal((await readBarcodes(png, { formats: ['QRCode'] }))[0]?.text, '6190000000017');
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.locator('.label-item a').click();
  await page.getByRole('heading', { name: /Rayon V1/ }).waitFor();
  assert.equal(await page.locator('.cell[aria-pressed=true]').getAttribute('aria-label'), 'V1-01-N1');
  assert.equal(await page.getByRole('button', { name: '3D' }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(errors, []);
});

test('desktop re-reading a line changes only the checked field, without doubling it', async t => {
  const { page, errors } = await shop(t, { width: 1280, height: 900 });
  const pick = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Facture manuscrite' }).click();
  await (await pick).setFiles({ name: 'exemple.jpg', mimeType: 'image/jpeg', buffer: await photograph(browser, supplierQuote) });
  const select = page.getByRole('button', { name: 'Isoler une ligne' });
  await select.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /Saisir cette ligne/ }).click();
  const line = page.getByRole('group', { name: 'Ligne 1' });
  await line.getByLabel('Nom sur le papier').fill('Vis 4×40');
  await line.getByLabel('Quantité', { exact: true }).fill('2');
  await line.getByLabel('Prix net HT').fill('1,250');
  // Deterministic proposal with two wrong suggestions and a correct quantity.
  await page.route('**/strip', route => route.fulfill({ json: { count: 1, text: '', line: {
    ref: '', label: 'Vis 4×70', qty: 3000, price: 5200, amount: null, vat: null,
  } } }));
  await select.click();
  await dialog.getByRole('button', { name: 'Lire la zone' }).click();
  await dialog.getByLabel(/Quantité/).check();
  await dialog.getByRole('button', { name: 'Appliquer la sélection' }).click();
  await page.getByRole('heading', { name: 'Lignes (1)' }).waitFor();
  assert.equal(await line.getByLabel('Nom sur le papier').inputValue(), 'Vis 4×40');
  assert.equal(await line.getByLabel('Quantité', { exact: true }).inputValue(), '3');
  assert.equal(await line.getByLabel('Prix net HT').inputValue(), '1,250');
  await line.getByRole('button', { name: 'Chiffres vérifiés' }).click();
  assert.deepEqual(errors, []);
});
