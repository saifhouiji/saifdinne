/** From an invented paper, photographed at an angle, to stock: the real reader and the built application. Run `npm run build` first. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { after, before, test, type TestContext } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { folder, freePort, start } from '../server.ts';
import { delivery, ownQuote, photograph, supplierQuote, type Paper } from './papers.ts';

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
  const ht = page.getByLabel(/^Total HT/);
  await ht.fill('');
  await ht.blur();
  assert.ok(await confirm.isDisabled());
  await page.getByRole('button', { name: 'Vérifier les totaux' }).click();
  await ht.fill('1197,300');
  await ht.blur();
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
