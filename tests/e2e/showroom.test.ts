/**
 * The whole way, with both real programs: a tile is created and photographed in HouijiStore, a customer tries it on a phone,
 * and a seller turns the project into a quote. Needs the tile-showroom repository, built, in ../tile-showroom or SHOWROOM_DIR.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, devices, type Page } from 'playwright';
import { folder, freePort, start } from '../server.ts';

const SITE = resolve(process.env.SHOWROOM_DIR ?? '../tile-showroom'), account = { username: 'patron', password: 'motdepasse' };
const shots = process.env.SHOTS;

/** A blue tile of 20 × 30 cm on white paper, seen a little from the side, in a light that falls off. */
const tilePhoto = (page: Page) => page.evaluate(() => {
  const c = document.createElement('canvas');
  c.width = 1600; c.height = 1200;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f2f1ee'; g.fillRect(0, 0, 1600, 1200);
  const corners = [[560, 200], [1010, 230], [1060, 950], [520, 920]] as const;
  g.beginPath(); corners.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath();
  g.fillStyle = '#2a5fa8'; g.fill(); g.clip();
  g.strokeStyle = '#dfe8f4'; g.lineWidth = 14;
  g.beginPath(); g.arc(790, 575, 150, 0, 7); g.stroke();
  g.beginPath(); g.arc(790, 575, 80, 0, 7); g.stroke();
  const shade = g.createLinearGradient(0, 0, 1600, 0);
  shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(1, 'rgba(0,0,0,.18)');
  g.resetTransform(); g.fillStyle = shade; g.fillRect(0, 0, 1600, 1200);
  return c.toDataURL('image/jpeg', 0.92).split(',')[1]!;
});

test('from a new tile in HouijiStore to the quote of a customer who tried it', { skip: existsSync(join(SITE, 'dist/index.html')) ? false : `no built showroom in ${SITE}` }, async t => {
  const dir = folder(t), port = await freePort(), sitePort = await freePort(), site = `http://localhost:${sitePort}/`;
  const server = await start(t, dir, port), browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const errors: string[] = [], pages: Record<string, Page> = {};
  const open = async (name: string, options: object) => {
    const p = (pages[name] = await (await browser.newContext({ locale: 'fr-FR', ...options })).newPage());
    p.setDefaultTimeout(10_000);
    p.on('pageerror', e => errors.push(`${name}: ${e.message}`));
    p.on('dialog', d => void d.accept());
    return p;
  };
  const shot = async (p: Page, name: string, fullPage = false) => { if (shots) { mkdirSync(shots, { recursive: true }); await p.screenshot({ path: `${shots}/${name}.png`, fullPage }); } };
  t.after(async () => {
    if (!t.passed) { mkdirSync('test-results', { recursive: true }); for (const [name, p] of Object.entries(pages)) await p.screenshot({ path: `test-results/showroom-${name}.png` }).catch(() => {}); }
    await browser.close();
  });
  await server.post('/setup', { name: 'Patron', shopName: 'Magasin Essai', ...account });
  const { manage: { key } } = await server.get('/showroom');

  // The site is set up once, with the key shown in HouijiStore.
  const wrangler = join(SITE, 'node_modules/wrangler/bin/wrangler.js'), env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, state = join(dir, 'site');
  execFileSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state], { cwd: SITE, env, stdio: 'pipe' });
  const run = async () => {
    const child = spawn(process.execPath, [wrangler, 'dev', '--port', String(sitePort), '--persist-to', state, '--var', `RACKWELL_KEY:${key}`], { cwd: SITE, env, stdio: 'ignore' });
    for (let i = 0; !(await fetch(`${site}api/catalogue`).catch(() => null)); i++) { assert.ok(i < 150, 'the showroom did not start'); await new Promise(r => setTimeout(r, 200)); }
    return async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'exit'); } };
  };
  const stopSite = await run();
  t.after(stopSite);

  const owner = await open('patron', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  await owner.goto(`http://localhost:${port}/`);
  await owner.getByLabel('Identifiant').fill(account.username);
  await owner.getByLabel('Mot de passe').fill(account.password);
  await owner.getByRole('button', { name: 'Se connecter' }).click();
  await owner.getByRole('heading', { name: 'Bonjour Patron' }).waitFor();
  await owner.goto(`http://localhost:${port}/showroom?onglet=reglages`);
  await owner.getByLabel('2. Adresse du showroom').fill(`localhost:${sitePort}`);
  await owner.getByRole('button', { name: 'Enregistrer' }).click();
  await owner.getByText('Réglages du showroom enregistrés').waitFor();

  // 1 to 3. The tile is created, photographed and shown, on one page.
  await owner.goto(`http://localhost:${port}/articles/nouveau`);
  await owner.getByLabel(/^Désignation/).fill('Faïence Marsa bleue');
  await owner.getByLabel('Unité de base').fill('m²');
  await owner.getByLabel('Prix TTC par m²').fill('32');
  await owner.locator('section', { hasText: 'Autres unités' }).getByRole('button', { name: 'Ajouter' }).click();
  await owner.getByLabel("Nom de l'unité").fill('boîte');
  await owner.getByLabel('Contenu en m²').fill('1,5');
  await owner.getByLabel('Afficher dans le showroom').check();
  await owner.getByLabel('Choisir une image du carreau').setInputFiles({ name: 'carreau.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await tilePhoto(owner), 'base64') });
  await owner.getByText('Vérifiez que les quatre points').waitFor();
  await owner.getByAltText('Le carreau redressé').waitFor();
  await owner.getByRole('button', { name: '20 × 30', exact: true }).click();
  await owner.getByRole('img', { name: 'Aperçu du carreau posé sur un mur' }).waitFor();
  await owner.waitForTimeout(400);
  await shot(owner, 'article', true);
  await owner.getByRole('button', { name: 'Enregistrer' }).first().click();
  await owner.waitForURL(/\/articles\/\d+$/);

  // 4. It reaches the site by itself.
  for (let i = 0; !(await server.get('/showroom')).manage.upToDate; i++) { assert.ok(i < 50, 'not published'); await new Promise(r => setTimeout(r, 200)); }
  const [sent] = (await server.get('/showroom')).manage.tiles;
  assert.deepEqual([sent.name, sent.width, sent.height, sent.shown], ['Faïence Marsa bleue', 200, 300, true]);

  // 5. The sign.
  await owner.goto(`http://localhost:${port}/showroom?onglet=affiches`);
  await owner.getByRole('button', { name: 'Nouvelle affiche' }).click();
  await owner.getByLabel('Où sera-t-elle ?').fill('Entrée');
  await owner.getByRole('button', { name: 'Créer', exact: true }).click();
  await owner.getByText('Affiche créée').waitFor();
  const [sign] = (await server.get('/showroom')).manage.signs;
  await shot(owner, 'affiches');
  await owner.evaluate(() => { window.print = () => {}; });
  await owner.getByRole('button', { name: 'Imprimer en A4' }).click();
  await owner.locator('.poster .code').waitFor({ state: 'attached' });
  const words = await owner.locator('.poster').evaluate(p => p.textContent);
  assert.match(words!, /Houiji Showroom[\s\S]*© Houiji$/);
  assert.equal(await owner.locator('.poster svg.logo').count(), 1, 'the logo is there without any setting');
  const paper = await owner.pdf({ preferCSSPageSize: true, printBackground: true, ...(shots ? { path: `${shots}/affiche.pdf` } : {}) });
  assert.equal(paper.toString('latin1').match(/\/Type \/Page\b/g)?.length, 1, 'the sign is one page');
  await owner.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  for (let i = 0; !(await server.get('/showroom')).manage.upToDate; i++) { assert.ok(i < 50); await new Promise(r => setTimeout(r, 200)); }

  // 6 to 9. The customer, on a phone, without an account.
  const customer = await open('client', { ...devices['iPhone 13'], deviceScaleFactor: shots ? 2 : 1 });
  const settled = () => customer.waitForFunction(() => !document.body.innerText.includes('Chargement'));
  await customer.goto(`${site}#q=${sign.code}`);
  await settled();
  await customer.click('.rooms >> text="Salle de bain"');
  await settled();
  await customer.click('.tile:has-text("Marsa")');
  await customer.waitForTimeout(800);
  await shot(customer, 'client-piece');
  assert.doesNotMatch(await customer.innerText('body'), /32|en stock/, 'no price and no stock unless the owner shows them');
  await customer.click('.bar .primary');
  await customer.waitForSelector('text=Votre choix');
  assert.equal(await customer.locator('text=Montrer au vendeur').count(), 0, 'projects are off until the owner turns them on');
  await owner.goto(`http://localhost:${port}/showroom`);
  await owner.getByRole('button', { name: 'Carreaux publiés' }).or(owner.getByRole('tab', { name: 'Carreaux publiés' })).waitFor();
  assert.equal(await owner.getByText('Projets des clients').count(), 0);
  await owner.goto(`http://localhost:${port}/showroom?onglet=reglages`);
  await owner.getByLabel('Recevoir les projets des clients').check();
  await shot(owner, 'reglages');
  await owner.getByRole('button', { name: 'Enregistrer' }).click();
  await owner.getByText('Projets des clients', { exact: true }).waitFor();
  for (let i = 0; !(await server.get('/showroom')).manage.upToDate; i++) { assert.ok(i < 50); await new Promise(r => setTimeout(r, 200)); }
  await customer.reload();
  await settled();
  await customer.click('.bar .primary');
  await customer.locator('.lines input').first().fill('10');
  await customer.click('text=Montrer au vendeur');
  const code = await customer.innerText('.project b');
  await customer.locator('.project').scrollIntoViewIfNeeded();
  await shot(customer, 'client-code');

  // 10 and 11. The code goes through the counter, like any barcode.
  await owner.goto(`http://localhost:${port}/vente`);
  await owner.locator('.pos input').first().waitFor();
  await owner.keyboard.type(code);
  await owner.keyboard.press('Enter');
  await owner.waitForURL(new RegExp(`/showroom/projets/${code}$`));
  // 10 m² with 10 % for cuts, in tiles of 0,06 m²: 184 tiles, sold in boxes of 25.
  await owner.getByText('184 pièces, dont 10 % pour les coupes').first().waitFor();
  assert.equal(await owner.getByLabel('Quantité de Faïence Marsa bleue').inputValue(), '8');
  await owner.getByText('Stock insuffisant').waitFor();
  await shot(owner, 'projet', true);

  // 12. The quote.
  await owner.evaluate(() => { window.print = () => window.dispatchEvent(new Event('afterprint')); });
  // The price changes on another device while the seller looks at 384 DT: nothing is saved until the new amount is accepted.
  const [tile] = await server.get('/products');
  const price = (p: number) => server.post('/products', { ...tile, price: p, showroom: undefined });
  await price(40_000);
  await owner.getByRole('button', { name: 'Créer le devis' }).click();
  const change = owner.getByRole('dialog');
  await change.getByText('+96,000').waitFor();
  await shot(owner, 'prix-change');
  assert.deepEqual(await server.get('/drafts'), []);
  await change.getByRole('button', { name: 'Annuler' }).click();
  assert.deepEqual(await server.get('/drafts'), []);
  await price(32_000);
  await owner.getByRole('button', { name: 'Créer le devis' }).click();
  await change.getByText('-96,000').waitFor();
  await change.getByRole('button', { name: 'Confirmer 384,000 DT' }).click();
  await owner.getByText(/^Devis .* enregistré\. Il se transforme/).waitFor();
  const quotes = (await server.get('/drafts')) as { kind: string; total: number }[];
  assert.deepEqual(quotes.map(q => [q.kind, q.total]), [['quote', 384_000]]);
  assert.equal(((await server.get('/sales')) as unknown[]).length, 0, 'nothing is sold');
  const [article] = (await server.get('/products')) as { qty: number }[];
  assert.equal(article!.qty, 0, 'the stock did not move');

  // With prices shown, the phone announces what the counter charged.
  await owner.goto(`http://localhost:${port}/showroom?onglet=reglages`);
  await owner.getByLabel('Afficher les prix au m²').check();
  await owner.getByRole('button', { name: 'Enregistrer' }).click();
  await owner.getByText('Réglages du showroom enregistrés').waitFor();
  for (let i = 0; !(await server.get('/showroom')).manage.upToDate; i++) { assert.ok(i < 50); await new Promise(r => setTimeout(r, 200)); }
  await customer.reload();
  await settled();
  await customer.click('.bar .primary');
  assert.equal(await customer.locator('.lines input').first().inputValue(), '10', 'the measure is still there');
  assert.match(await customer.innerText('.total'), /8 × boîte de 25, soit 200 pièces[\s\S]*384,000 DT/);
  await shot(customer, 'client-total');

  // The customer adds a second surface without its area: the quote stays with the first design, and the seller must agree to leave it out.
  await customer.click('[aria-label="Fermer"]');
  await customer.click('.zones >> text="Murs"');
  await customer.click('.tile:has-text("Marsa")');
  await customer.click('.bar .primary');
  await customer.click('text=Montrer au vendeur');
  assert.equal(await customer.innerText('.project b'), code);
  await owner.goto(`http://localhost:${port}/showroom/projets/${code}`);
  await owner.getByText('le client a changé son projet depuis').waitFor();
  const make = owner.getByRole('button', { name: 'Créer le devis' });
  assert.equal(await make.isDisabled(), true);
  await owner.getByText('Non compté (1) : Faïence Marsa bleue (surface manquante)').waitFor();
  await shot(owner, 'projet-partiel', true);
  await owner.getByLabel('Continuer sans').check();
  assert.equal(await make.isDisabled(), false);
  await owner.getByLabel(/^Murs \(m²\)/).fill('0');
  await owner.getByText('Non compté').waitFor({ state: 'detached' });
  await owner.getByText('Voir ce qui a été chiffré').click();
  await owner.getByText("tel qu'il était pour le devis").waitFor();
  assert.equal(await owner.getByText('Murs', { exact: true }).count(), 0, 'the quote shows the design it was made for');
  await owner.getByText('10 m²', { exact: true }).waitFor();
  await price(50_000);
  await owner.reload();
  await owner.locator('tr', { hasText: '48,000 DT' }).getByText('384,000 DT').waitFor();
  await shot(owner, 'devis-ancien', true);
  assert.equal(await make.count(), 0);

  // The label of the tile carries its article, so a new reference does not break it.
  await owner.goto(`http://localhost:${port}/showroom?onglet=carreaux`);
  await customer.goto('about:blank');
  await customer.goto(`${site}#q=${sign.code}&carreau=${sent.sku}&article=${sent.id + 1000}`);
  await settled();
  await customer.getByText('n’est plus disponible').waitFor();

  // The administrator joins their own phone, then sees the stock from anywhere.
  await owner.goto(`http://localhost:${port}/reglages?onglet=stock`);
  await owner.getByText('Aucun téléphone relié').waitFor();
  const [made] = await Promise.all([owner.waitForResponse(r => r.url().endsWith('/api/remote-stock/phones')), owner.getByRole('button', { name: 'Relier un téléphone' }).click()]);
  await owner.getByAltText(/Code à scanner/).waitFor();
  await shot(owner, 'stock-relier');
  const away = await open('stock', { ...devices['iPhone 13'], deviceScaleFactor: shots ? 2 : 1 });
  await away.goto((await made.json()).link);
  await away.getByRole('button', { name: 'Relier ce téléphone' }).click();
  await away.getByText('Magasin Essai').waitFor();
  await away.locator('li', { hasText: 'Marsa' }).waitFor();
  await shot(away, 'stock-telephone');
  await owner.getByText('Téléphone relié', { exact: true }).waitFor();
  await owner.getByText(/^Relié le/).waitFor();
  await shot(owner, 'stock-en-ligne');

  // The PC of the shop is off: customers keep the catalogue, and the administrator the last stock.
  await server.kill();
  await away.reload();
  await away.locator('li', { hasText: 'Marsa' }).waitFor();
  await customer.goto(`${site}#q=${sign.code}`);
  await customer.reload();
  await settled();
  await customer.locator('.tile:has-text("Marsa")').first().waitFor();
  assert.deepEqual(errors, []);
});
